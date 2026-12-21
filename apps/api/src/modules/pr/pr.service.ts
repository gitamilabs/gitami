import { and, desc, eq, inArray } from "drizzle-orm";
import { StatusCodes } from "http-status-codes";
import { env } from "@/configs/env";
import { db } from "@/db";
import {
  connectedRepositories,
  prIssues,
  prReviews,
  pullRequests,
  type PRIssue,
  type PullRequest,
  type User,
} from "@/db/schema";
import {
  getIngestedRepoNames,
  getInstallationTokenForRepo,
  isRepoIngested,
  syncAllConnectedPullRequests,
  syncPullRequestsForRepo,
} from "@/modules/github/github-app.service";
import defaultJobsService from "@/modules/jobs/jobs.service";
import type {
  CreatePullRequestPayload,
  IngestLinkPayload,
  UpdatePRIssuePayload,
  UpdatePullRequestPayload,
} from "@/modules/pr/pr.schema";
import type {
  AIFixResponsePayload,
  AIReviewResponsePayload,
  EnrichedPullRequest,
  EvaluatePRResult,
  FetchAIServiceFn,
  FetchFn,
  FixPRIssuesResult,
  GetIngestedRepoNamesFn,
  GetInstallationTokenForRepoFn,
  GetProjectForUserFn,
  GitHubFileContentResponse,
  GitHubPullRequestResponse,
  GitHubRefResponse,
  IsRepoIngestedFn,
  PRDatabase,
  PRJobsQueue,
  PRServiceDeps,
  SyncAllConnectedPullRequestsFn,
  SyncPullRequestsForRepoFn,
} from "@/modules/pr/pr.types";
import { getProjectForUser } from "@/modules/projects/projects.service";
import { fetchAIService } from "@/utils/ai-client";
import {
  AppError,
  BadRequestError,
  ExternalServiceError,
  ForbiddenError,
  NotFoundError,
} from "@/utils/app-error";
import { logger } from "@/utils/logger";

const PR_ISSUE_TITLE_MAX_LENGTH = 512;

function encodeGitHubPath(path: string): string {
  return normalizeFilePath(path)
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function normalizeFilePath(path: string): string {
  return path.trim().replace(/^\.\//, "").replace(/^\/+/, "");
}

export class PRService {
  private readonly database: PRDatabase;
  private readonly fetchImpl: FetchFn;
  private readonly fetchAIServiceImpl: FetchAIServiceFn;
  private readonly getInstallationTokenForRepoImpl: GetInstallationTokenForRepoFn;
  private readonly syncPullRequestsForRepoImpl: SyncPullRequestsForRepoFn;
  private readonly syncAllConnectedPullRequestsImpl: SyncAllConnectedPullRequestsFn;
  private readonly getIngestedRepoNamesImpl: GetIngestedRepoNamesFn;
  private readonly isRepoIngestedImpl: IsRepoIngestedFn;
  private readonly getProjectForUserImpl: GetProjectForUserFn;
  private readonly jobsService: PRJobsQueue;
  private readonly githubTokenOverride?: string;

  constructor(deps: PRServiceDeps = {}) {
    this.database = deps.db ?? db;
    this.fetchImpl = deps.fetch ?? fetch;
    this.fetchAIServiceImpl = deps.fetchAIService ?? fetchAIService;
    this.getInstallationTokenForRepoImpl =
      deps.getInstallationTokenForRepo ?? getInstallationTokenForRepo;
    this.syncPullRequestsForRepoImpl =
      deps.syncPullRequestsForRepo ?? syncPullRequestsForRepo;
    this.syncAllConnectedPullRequestsImpl =
      deps.syncAllConnectedPullRequests ?? syncAllConnectedPullRequests;
    this.getIngestedRepoNamesImpl =
      deps.getIngestedRepoNames ?? getIngestedRepoNames;
    this.isRepoIngestedImpl = deps.isRepoIngested ?? isRepoIngested;
    this.getProjectForUserImpl = deps.getProjectForUser ?? getProjectForUser;
    this.jobsService = deps.jobsService ?? defaultJobsService;
    this.githubTokenOverride = deps.githubToken;
  }

  private resolveConfiguredGitHubToken(): string {
    if (this.githubTokenOverride !== undefined) {
      return this.githubTokenOverride.trim();
    }
    return (
      process.env.GITHUB_TOKEN ||
      process.env.GITHUB_PAT ||
      env.GITHUB_TOKEN ||
      ""
    ).trim();
  }

  private async enrichSinglePR(pr: PullRequest): Promise<EnrichedPullRequest> {
    const [review] = await this.database
      .select()
      .from(prReviews)
      .where(eq(prReviews.pullRequestId, pr.id))
      .limit(1);

    let issues: PRIssue[] = [];
    if (review) {
      issues = await this.database
        .select()
        .from(prIssues)
        .where(eq(prIssues.reviewId, review.id));
    }

    return {
      ...pr,
      review: review ?? null,
      issues,
    };
  }

  private async enrichPRsWithReviewData(
    prs: PullRequest[],
  ): Promise<EnrichedPullRequest[]> {
    const result: EnrichedPullRequest[] = [];
    for (const pr of prs) {
      result.push(await this.enrichSinglePR(pr));
    }
    return result;
  }

  async listPullRequests(
    repoFullName?: string,
    userId?: string,
  ): Promise<EnrichedPullRequest[]> {
    if (!userId) return [];

    const ownedRepos = await this.database
      .select()
      .from(connectedRepositories)
      .where(eq(connectedRepositories.userId, userId));
    const ownedFullNames = new Set(ownedRepos.map((r) => r.fullName));
    const ownedShortNames = new Map(ownedRepos.map((r) => [r.name, r.fullName]));

    let targetFullName = repoFullName?.trim();
    if (targetFullName && !ownedFullNames.has(targetFullName)) {
      targetFullName = ownedShortNames.get(targetFullName);
    }

    if (repoFullName && !targetFullName) {
      return [];
    }

    const ingestedNames = await this.getIngestedRepoNamesImpl();

    if (targetFullName) {
      if (this.isRepoIngestedImpl(targetFullName, ingestedNames)) {
        try {
          await this.syncPullRequestsForRepoImpl(targetFullName);
        } catch (err) {
          logger.warn("Background PR sync from GitHub encountered an issue", {
            repoFullName: targetFullName,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      const prs = await this.database
        .select()
        .from(pullRequests)
        .where(eq(pullRequests.repoFullName, targetFullName))
        .orderBy(desc(pullRequests.createdAt));
      return this.enrichPRsWithReviewData(prs);
    }

    const ingestedOwnedRepos = ownedRepos.filter((r) =>
      this.isRepoIngestedImpl(r.fullName, ingestedNames),
    );

    if (ingestedOwnedRepos.length > 0) {
      try {
        await this.syncAllConnectedPullRequestsImpl(userId);
      } catch (err) {
        logger.warn("Background PR sync from GitHub encountered an issue", {
          userId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const allOwnedFullNames = Array.from(
      new Set(ownedRepos.map((r) => r.fullName)),
    );
    if (allOwnedFullNames.length === 0) return [];

    const prs = await this.database
      .select()
      .from(pullRequests)
      .where(inArray(pullRequests.repoFullName, allOwnedFullNames))
      .orderBy(desc(pullRequests.createdAt));
    return this.enrichPRsWithReviewData(prs);
  }

  /**
   * Lists PRs strictly scoped to repositories attached to a specific project.
   */
  async listPullRequestsForProject(
    user: User,
    projectIdOrSlug: string,
    repoFullName?: string,
  ): Promise<EnrichedPullRequest[]> {
    const projectDetails = await this.getProjectForUserImpl(
      user,
      projectIdOrSlug,
    );
    if (!projectDetails) return [];

    const { project } = projectDetails;

    const connected = await this.database
      .select()
      .from(connectedRepositories)
      .where(
        and(
          eq(connectedRepositories.projectId, project.id),
          eq(connectedRepositories.isActive, true),
        ),
      );

    if (connected.length === 0) return [];

    const projectRepoFullNames = new Set(connected.map((r) => r.fullName));
    const projectShortNames = new Map(connected.map((r) => [r.name, r.fullName]));

    let targetFullName = repoFullName?.trim();
    if (targetFullName && !projectRepoFullNames.has(targetFullName)) {
      targetFullName = projectShortNames.get(targetFullName);
    }

    if (repoFullName && !targetFullName) {
      return [];
    }

    const ingestedNames = await this.getIngestedRepoNamesImpl();

    if (targetFullName) {
      if (this.isRepoIngestedImpl(targetFullName, ingestedNames)) {
        try {
          await this.syncPullRequestsForRepoImpl(targetFullName);
        } catch (err) {
          logger.warn("Background PR sync from GitHub encountered an issue", {
            repoFullName: targetFullName,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      const prs = await this.database
        .select()
        .from(pullRequests)
        .where(eq(pullRequests.repoFullName, targetFullName))
        .orderBy(desc(pullRequests.createdAt));
      return this.enrichPRsWithReviewData(prs);
    }

    const ingestedProjectRepos = connected.filter((r) =>
      this.isRepoIngestedImpl(r.fullName, ingestedNames),
    );

    for (const repo of ingestedProjectRepos) {
      try {
        await this.syncPullRequestsForRepoImpl(repo.fullName);
      } catch (err) {
        logger.warn(`PR sync error for ${repo.fullName}`, {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const allProjectFullNames = Array.from(
      new Set(connected.map((r) => r.fullName)),
    );

    const prs = await this.database
      .select()
      .from(pullRequests)
      .where(inArray(pullRequests.repoFullName, allProjectFullNames))
      .orderBy(desc(pullRequests.createdAt));
    return this.enrichPRsWithReviewData(prs);
  }

  async syncPullRequests(
    repoFullName?: string,
    userId?: string,
  ): Promise<EnrichedPullRequest[]> {
    const ingestedNames = await this.getIngestedRepoNamesImpl();

    if (repoFullName) {
      if (userId && !(await this.userOwnsRepo(userId, repoFullName))) {
        throw new ForbiddenError("Access denied to this repository");
      }
      if (this.isRepoIngestedImpl(repoFullName, ingestedNames)) {
        await this.syncPullRequestsForRepoImpl(repoFullName);
      }
    } else {
      await this.syncAllConnectedPullRequestsImpl(userId);
    }
    return this.listPullRequests(repoFullName, userId);
  }

  /**
   * Verifies the given user actually owns (has connected) the repository a
   * PR belongs to.
   */
  async userOwnsRepo(userId: string, repoFullName: string): Promise<boolean> {
    const rows = await this.database
      .select()
      .from(connectedRepositories)
      .where(eq(connectedRepositories.userId, userId));
    return rows.some(
      (r) => r.fullName.toLowerCase() === repoFullName.toLowerCase(),
    );
  }

  async getPullRequestDetails(
    prId: string,
  ): Promise<EnrichedPullRequest | null> {
    const [pr] = await this.database
      .select()
      .from(pullRequests)
      .where(eq(pullRequests.id, prId))
      .limit(1);

    if (!pr) return null;

    return this.enrichSinglePR(pr);
  }

  async getPullRequestForUser(
    userId: string,
    prId: string,
  ): Promise<EnrichedPullRequest> {
    const pr = await this.getPullRequestDetails(prId);
    if (!pr || !(await this.userOwnsRepo(userId, pr.repoFullName))) {
      throw new NotFoundError("PR not found");
    }
    return pr;
  }

  /**
   * Fetches PR diff text using authenticated GitHub App installation access.
   * Handles private repositories and falls back to public diff URL if necessary.
   */
  async fetchAuthenticatedPRDiff(
    repoFullName: string,
    prNumber: number,
  ): Promise<string> {
    const [owner, repo] = repoFullName.split("/");
    if (owner && repo) {
      try {
        const token = await this.getInstallationTokenForRepoImpl(owner, repo);
        const headers: Record<string, string> = {
          "User-Agent": "Gitami-API",
          Accept: "application/vnd.github.v3.diff",
        };
        if (token) {
          headers.Authorization = `Bearer ${token}`;
        }
        const diffRes = await this.fetchImpl(
          `https://api.github.com/repos/${repoFullName}/pulls/${prNumber}`,
          { headers },
        );
        if (diffRes.ok) {
          return await diffRes.text();
        }
      } catch (err) {
        logger.warn(
          `Authenticated diff fetch failed for ${repoFullName}#${prNumber}`,
          { error: err instanceof Error ? err.message : String(err) },
        );
      }
    }

    try {
      const diffRes = await this.fetchImpl(
        `https://github.com/${repoFullName}/pull/${prNumber}.diff`,
        { headers: { "User-Agent": "Gitami-API" } },
      );
      if (diffRes.ok) {
        return await diffRes.text();
      }
    } catch (err) {
      logger.warn(
        `Public fallback diff fetch failed for ${repoFullName}#${prNumber}`,
        { error: err instanceof Error ? err.message : String(err) },
      );
    }

    return "";
  }

  async evaluatePRForUser(
    userId: string,
    prId: string,
  ): Promise<EvaluatePRResult> {
    await this.getPullRequestForUser(userId, prId);
    return this.evaluatePRWithAIService(prId);
  }

  async evaluatePRWithAIService(prId: string): Promise<EvaluatePRResult> {
    const pr = await this.getPullRequestDetails(prId);
    if (!pr) {
      throw new NotFoundError("PR not found");
    }

    const ingestedNames = await this.getIngestedRepoNamesImpl();
    if (!this.isRepoIngestedImpl(pr.repoFullName, ingestedNames)) {
      throw new BadRequestError(
        `Repository "${pr.repoFullName}" has not been ingested into the Knowledge Base yet. Please ingest the repository from the Dashboard first.`,
      );
    }

    if (
      pr.headBranch.startsWith("ai-fix/") ||
      pr.title.toLowerCase().startsWith("[ai fix]")
    ) {
      await this.database
        .update(pullRequests)
        .set({ status: "skipped_ai_fix" })
        .where(eq(pullRequests.id, prId));

      return {
        status: "skipped_ai_fix",
        reason:
          "PR was generated by AI Agent fix workflow (ai-fix/* branch). Review skipped to prevent feedback loops.",
      };
    }

    const diffText = await this.fetchAuthenticatedPRDiff(
      pr.repoFullName,
      pr.prNumber,
    );

    const [repoRow] = await this.database
      .select({ rootDirectory: connectedRepositories.rootDirectory })
      .from(connectedRepositories)
      .where(eq(connectedRepositories.fullName, pr.repoFullName))
      .limit(1);

    const rootDirectory = repoRow?.rootDirectory?.trim() || undefined;

    const response = await this.fetchAIServiceImpl("/api/pr/review", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        repo_id: pr.repoFullName,
        pr_number: pr.prNumber,
        base_branch: pr.baseBranch,
        head_branch: pr.headBranch,
        title: pr.title,
        body: pr.body || "",
        diff_text: diffText,
        root_directory: rootDirectory,
      }),
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new ExternalServiceError(`AI Service review failed: ${errText}`);
    }

    const data = (await response.json()) as AIReviewResponsePayload;

    const runInTx = <T>(fn: (tx: PRDatabase) => Promise<T>): Promise<T> => {
      if (typeof this.database.transaction === "function") {
        return this.database.transaction((tx) =>
          fn(tx as unknown as PRDatabase),
        );
      }
      return fn(this.database);
    };

    await runInTx(async (tx) => {
      const [existingReview] = await tx
        .select({ id: prReviews.id })
        .from(prReviews)
        .where(eq(prReviews.pullRequestId, pr.id))
        .limit(1);
      let reviewId: string;

      if (existingReview) {
        reviewId = existingReview.id;
        await tx
          .update(prReviews)
          .set({
            verdict: data.verdict || "SUGGEST",
            riskScore: data.risk_score || 0.0,
            summary: data.summary || "Agentic PR review completed.",
            agentRationale: data.agent_rationale || "",
            rawReviewJson: data,
          })
          .where(eq(prReviews.id, reviewId));

        await tx
          .delete(prIssues)
          .where(eq(prIssues.reviewId, reviewId));
      } else {
        const [newReview] = await tx
          .insert(prReviews)
          .values({
            pullRequestId: pr.id,
            verdict: data.verdict || "SUGGEST",
            riskScore: data.risk_score || 0.0,
            summary: data.summary || "Agentic PR review completed.",
            agentRationale: data.agent_rationale || "",
            rawReviewJson: data,
          })
          .returning();
        if (!newReview) {
          throw new AppError("Failed to persist PR review");
        }
        reviewId = newReview.id;
      }

      const issuesList = data.issues || [];
      for (const item of issuesList) {
        const rawTitle =
          item.title || item.description || "PR Code Improvement";
        await tx.insert(prIssues).values({
          reviewId,
          title: rawTitle.slice(0, PR_ISSUE_TITLE_MAX_LENGTH),
          description: item.description || item.title || "",
          category: item.category || "bug",
          severity: item.severity || "warning",
          filePath: item.file_path || "codebase",
          line: item.line || 1,
          suggestedFix: item.suggested_fix || item.fix_patch || "",
          isFixed: false,
        });
      }

      await tx
        .update(pullRequests)
        .set({ status: "reviewed" })
        .where(eq(pullRequests.id, pr.id));
    });

    const updated = await this.getPullRequestDetails(pr.id);
    if (!updated) {
      throw new NotFoundError("PR not found after review");
    }
    return updated;
  }

  async fixSelectedPRIssuesForUser(
    userId: string,
    prId: string,
    issueIds: string[],
  ): Promise<FixPRIssuesResult> {
    await this.getPullRequestForUser(userId, prId);
    return this.fixSelectedPRIssues(prId, issueIds);
  }

  async fixSelectedPRIssues(
    prId: string,
    issueIds: string[],
  ): Promise<FixPRIssuesResult> {
    const pr = await this.getPullRequestDetails(prId);
    if (!pr) {
      throw new NotFoundError("PR not found");
    }

    if (!issueIds || issueIds.length === 0) {
      throw new BadRequestError("No issues selected for AI fixing");
    }

    if (!pr.review) {
      throw new NotFoundError("Selected issues not found");
    }

    const selectedIssues = await this.database
      .select()
      .from(prIssues)
      .where(
        and(
          eq(prIssues.reviewId, pr.review.id),
          inArray(prIssues.id, issueIds),
        ),
      );

    if (selectedIssues.length === 0) {
      throw new NotFoundError("Selected issues not found");
    }

    const [owner, repoName] = (pr.repoFullName || "").split("/");
    let token = "";
    if (owner && repoName) {
      try {
        const appToken = await this.getInstallationTokenForRepoImpl(
          owner,
          repoName,
        );
        if (appToken) {
          token = appToken;
        }
      } catch (err) {
        logger.warn(
          `GitHub App token lookup failed for ${pr.repoFullName}, falling back to configured token`,
          { error: err instanceof Error ? err.message : String(err) },
        );
      }
    }
    if (!token) {
      token = this.resolveConfiguredGitHubToken();
    }

    const uniqueFilePaths = [...new Set(selectedIssues.map((i) => i.filePath))];
    const existingFileContents: Record<string, string> = {};

    for (const filePath of uniqueFilePaths) {
      try {
        const headers: Record<string, string> = {
          Accept: "application/vnd.github.v3.raw",
          "User-Agent": "Gitami-AI-Agent",
        };
        if (token) {
          headers.Authorization = `Bearer ${token}`;
        }
        const fileUrl = `https://api.github.com/repos/${pr.repoFullName}/contents/${encodeGitHubPath(filePath)}?ref=${encodeURIComponent(pr.headBranch)}`;
        const fileResp = await this.fetchImpl(fileUrl, { headers });
        if (fileResp.ok) {
          existingFileContents[filePath] = await fileResp.text();
        }
      } catch (err) {
        logger.warn(`Could not fetch ${filePath} from GitHub`, {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const diffText = await this.fetchAuthenticatedPRDiff(
      pr.repoFullName,
      pr.prNumber,
    );

    const aiResponse = await this.fetchAIServiceImpl("/api/pr/fix", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        repo_id: pr.repoFullName,
        pr_number: pr.prNumber,
        base_branch: pr.headBranch,
        diff_text: diffText.slice(0, 5000),
        existing_file_contents: existingFileContents,
        issues: selectedIssues.map((i) => ({
          id: i.id,
          title: i.title,
          description: i.description,
          file_path: i.filePath,
          line: i.line,
          category: i.category,
          suggested_fix: i.suggestedFix,
        })),
      }),
    });

    if (!aiResponse.ok) {
      const errText = await aiResponse.text();
      throw new ExternalServiceError(
        `AI Service fix patch generation failed: ${errText}`,
      );
    }

    const fixResult = (await aiResponse.json()) as AIFixResponsePayload;
    const fileFixes = fixResult.file_fixes || [];

    if (fileFixes.length === 0) {
      throw new BadRequestError(
        "AI Agent did not return any modified file contents",
      );
    }

    if (!owner || !repoName) {
      throw new BadRequestError(`Invalid repository name: ${pr.repoFullName}`);
    }
    const newBranchName = `ai-fix/pr-${pr.prNumber}-${Date.now()}`;
    let fixPrUrl = "";

    if (!token) {
      throw new ForbiddenError(
        `GitHub Authentication Error: No GITHUB_TOKEN or GitHub App installation found for '${pr.repoFullName}'. Please configure your GitHub OAuth token or install the GitHub App.`,
      );
    }

    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "Gitami-AI-Fix-Agent",
      "Content-Type": "application/json",
    };

    const committedFilePaths = new Set<string>();

    try {
      const refRes = await this.fetchImpl(
        `https://api.github.com/repos/${pr.repoFullName}/git/ref/heads/${encodeGitHubPath(pr.headBranch)}`,
        { headers },
      );
      if (!refRes.ok) {
        const refErr = await refRes.text();
        if (
          refRes.status === StatusCodes.FORBIDDEN ||
          refRes.status === StatusCodes.NOT_FOUND
        ) {
          throw new ForbiddenError(
            `GitHub Permission Denied: Token lacks read/write permissions for '${pr.repoFullName}'.`,
          );
        }
        throw new ExternalServiceError(
          `Failed to fetch ref for branch '${pr.headBranch}': ${refErr}`,
        );
      }
      const refData = (await refRes.json()) as GitHubRefResponse;
      const baseSha = refData.object.sha;

      const createBranchRes = await this.fetchImpl(
        `https://api.github.com/repos/${pr.repoFullName}/git/refs`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            ref: `refs/heads/${newBranchName}`,
            sha: baseSha,
          }),
        },
      );
      if (!createBranchRes.ok) {
        const branchErr = await createBranchRes.text();
        if (
          createBranchRes.status === StatusCodes.FORBIDDEN ||
          createBranchRes.status === StatusCodes.NOT_FOUND
        ) {
          throw new ForbiddenError(
            `GitHub Write Permission Denied: Token does not have permission to push branches to '${pr.repoFullName}'.`,
          );
        }
        throw new ExternalServiceError(
          `Failed to create branch '${newBranchName}': ${branchErr}`,
        );
      }

      for (const fileFix of fileFixes) {
        const encodedFixPath = encodeGitHubPath(fileFix.file_path);
        let currentSha: string | undefined;
        try {
          const fileRes = await this.fetchImpl(
            `https://api.github.com/repos/${pr.repoFullName}/contents/${encodedFixPath}?ref=${encodeURIComponent(newBranchName)}`,
            { headers },
          );
          if (fileRes.ok) {
            const fileData = (await fileRes.json()) as GitHubFileContentResponse;
            currentSha = fileData.sha;
          }
        } catch {
          // File might be new
        }

        const putRes = await this.fetchImpl(
          `https://api.github.com/repos/${pr.repoFullName}/contents/${encodedFixPath}`,
          {
            method: "PUT",
            headers,
            body: JSON.stringify({
              message: `fix(ai): resolve automated PR issue in ${fileFix.file_path}`,
              content: Buffer.from(fileFix.content).toString("base64"),
              branch: newBranchName,
              sha: currentSha,
            }),
          },
        );

        if (!putRes.ok) {
          throw new ExternalServiceError(
            `Failed to commit file '${fileFix.file_path}': ${await putRes.text()}`,
          );
        }
        committedFilePaths.add(normalizeFilePath(fileFix.file_path));
      }

      const fixedIssues = selectedIssues.filter((i) =>
        committedFilePaths.has(normalizeFilePath(i.filePath)),
      );

      if (fixedIssues.length === 0) {
        throw new BadRequestError(
          "No selected issues matched any committed AI fix file.",
        );
      }

      const prRes = await this.fetchImpl(
        `https://api.github.com/repos/${pr.repoFullName}/pulls`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            title: `[AI Fix] Resolve ${fixedIssues.length} issue(s) for PR #${pr.prNumber}`,
            head: newBranchName,
            base: pr.headBranch,
            body:
              `🤖 **AI Automated PR Fix**\n\nThis PR was automatically raised by the Gitami AI Agent to resolve the following selected issues from PR #${pr.prNumber}:\n\n` +
              fixedIssues
                .map((i) => `- **${i.title}** (\`${i.filePath}:${i.line}\`)`)
                .join("\n") +
              (fixResult.plan_rationale
                ? `\n\n### 📋 Fix Rationale\n${fixResult.plan_rationale}\n`
                : ""),
          }),
        },
      );

      if (!prRes.ok) {
        throw new ExternalServiceError(
          `Failed to create GitHub Pull Request: ${await prRes.text()}`,
        );
      }

      const prData = (await prRes.json()) as GitHubPullRequestResponse;
      fixPrUrl = prData.html_url;
    } catch (err) {
      if (
        err instanceof BadRequestError ||
        err instanceof ForbiddenError ||
        err instanceof ExternalServiceError
      ) {
        throw err;
      }
      logger.error("GitHub Token REST API Error", {
        error: err instanceof Error ? err.message : String(err),
      });
      throw new ExternalServiceError(
        `GitHub PR Creation failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const fixedIssueIds = selectedIssues
      .filter((i) => committedFilePaths.has(normalizeFilePath(i.filePath)))
      .map((i) => i.id);

    if (fixedIssueIds.length > 0) {
      await this.database
        .update(prIssues)
        .set({
          isFixed: true,
          fixPrUrl,
        })
        .where(
          and(
            eq(prIssues.reviewId, pr.review.id),
            inArray(prIssues.id, fixedIssueIds),
          ),
        );
    }

    return {
      success: true,
      branch: newBranchName,
      fixPrUrl,
      fixedIssuesCount: fixedIssueIds.length,
    };
  }

  /**
   * Manually registers a new Pull Request for testing or custom tracking.
   */
  async createPullRequestManual(
    userId: string,
    data: CreatePullRequestPayload,
  ): Promise<PullRequest> {
    const prNumber =
      data.prNumber ?? (Math.floor(Date.now() / 1000) % 100000 || 1);

    const [repo] = await this.database
      .select()
      .from(connectedRepositories)
      .where(
        and(
          eq(connectedRepositories.userId, userId),
          eq(connectedRepositories.fullName, data.repoFullName),
        ),
      )
      .limit(1);

    const [newPr] = await this.database
      .insert(pullRequests)
      .values({
        repositoryId: repo?.id || null,
        repoFullName: data.repoFullName,
        prNumber,
        title: data.title,
        body: data.body || "",
        baseBranch: data.baseBranch || "main",
        headBranch: data.headBranch,
        state: "open",
        status: "pending",
        htmlUrl:
          data.htmlUrl ||
          `https://github.com/${data.repoFullName}/pull/${prNumber}`,
      })
      .returning();

    if (!newPr) {
      throw new AppError("Failed to create pull request");
    }

    return newPr;
  }

  /**
   * Updates a Pull Request's title, body, state (open/closed/merged), or status.
   */
  async updatePullRequest(
    id: string,
    updates: UpdatePullRequestPayload,
  ): Promise<PullRequest | null> {
    const setValues: Partial<typeof pullRequests.$inferInsert> = {};
    if (updates.title) setValues.title = updates.title.trim();
    if (updates.body !== undefined) setValues.body = updates.body;
    if (updates.state) setValues.state = updates.state;
    if (updates.status) setValues.status = updates.status;

    if (Object.keys(setValues).length === 0) {
      const [existing] = await this.database
        .select()
        .from(pullRequests)
        .where(eq(pullRequests.id, id))
        .limit(1);
      return existing || null;
    }

    const [updated] = await this.database
      .update(pullRequests)
      .set(setValues)
      .where(eq(pullRequests.id, id))
      .returning();

    return updated || null;
  }

  async updatePullRequestForUser(
    userId: string,
    prId: string,
    updates: UpdatePullRequestPayload,
  ): Promise<PullRequest> {
    await this.getPullRequestForUser(userId, prId);
    const updated = await this.updatePullRequest(prId, updates);
    if (!updated) {
      throw new NotFoundError("PR not found");
    }
    return updated;
  }

  /**
   * Deletes a Pull Request record and cascaded reviews/issues.
   */
  async deletePullRequest(id: string): Promise<boolean> {
    const [deleted] = await this.database
      .delete(pullRequests)
      .where(eq(pullRequests.id, id))
      .returning();

    return !!deleted;
  }

  async deletePullRequestForUser(userId: string, prId: string): Promise<void> {
    await this.getPullRequestForUser(userId, prId);
    await this.deletePullRequest(prId);
  }

  /**
   * Updates an issue in a PR review (e.g. toggle isFixed or update metadata).
   */
  async updatePRIssue(
    issueId: string,
    updates: UpdatePRIssuePayload,
  ): Promise<PRIssue | null> {
    const setValues: Partial<typeof prIssues.$inferInsert> = {};
    if (typeof updates.isFixed === "boolean") setValues.isFixed = updates.isFixed;
    if (updates.title) setValues.title = updates.title.trim();
    if (updates.severity) setValues.severity = updates.severity;

    const [updated] = await this.database
      .update(prIssues)
      .set(setValues)
      .where(eq(prIssues.id, issueId))
      .returning();

    return updated || null;
  }

  /**
   * Verifies the caller owns the repository associated with the PR issue before mutating it.
   */
  async updatePRIssueForUser(
    userId: string,
    issueId: string,
    updates: UpdatePRIssuePayload,
  ): Promise<PRIssue> {
    const [issue] = await this.database
      .select()
      .from(prIssues)
      .where(eq(prIssues.id, issueId))
      .limit(1);

    if (!issue) {
      throw new NotFoundError("Issue not found");
    }

    const [review] = await this.database
      .select()
      .from(prReviews)
      .where(eq(prReviews.id, issue.reviewId))
      .limit(1);

    if (!review) {
      throw new NotFoundError("Issue not found");
    }

    const [pr] = await this.database
      .select()
      .from(pullRequests)
      .where(eq(pullRequests.id, review.pullRequestId))
      .limit(1);

    if (!pr) {
      throw new NotFoundError("Issue not found");
    }

    if (!(await this.userOwnsRepo(userId, pr.repoFullName))) {
      throw new ForbiddenError("Access denied to this issue");
    }

    const updated = await this.updatePRIssue(issueId, updates);
    if (!updated) {
      throw new NotFoundError("Issue not found");
    }
    return updated;
  }

  /**
   * Triggers repository ingestion in the AI Service via GitHub URL or repoFullName,
   * after verifying the authenticated caller owns the target repository.
   */
  async ingestRepoLink(
    userId: string,
    input: IngestLinkPayload,
  ): Promise<unknown> {
    const repoId = (
      input.repoFullName ||
      (input.repoUrl
        ? input.repoUrl
            .replace(/^https?:\/\/github\.com\//i, "")
            .replace(/\.git$/i, "")
            .replace(/\/+$/, "")
        : "")
    ).trim();

    if (!repoId || !(await this.userOwnsRepo(userId, repoId))) {
      throw new ForbiddenError("Access denied to this repository");
    }

    const repoUrl = input.repoUrl || `https://github.com/${repoId}`;

    const res = await this.fetchAIServiceImpl(
      "/api/ingest-url",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          repo_url: repoUrl,
          repo_id: repoId,
          branch: input.branch || "main",
        }),
      },
      { useCircuitBreaker: false },
    );

    if (!res.ok) {
      const errText = await res.text();
      throw new ExternalServiceError(`AI Ingest failed: ${errText}`);
    }

    const data: unknown = await res.json();

    await this.jobsService.enqueue("PR_SYNC", {
      repoId,
    });

    return data;
  }
}

const prService = new PRService();

export default prService;

export function listPullRequestsForProject(
  user: User,
  projectIdOrSlug: string,
  repoFullName?: string,
) {
  return prService.listPullRequestsForProject(
    user,
    projectIdOrSlug,
    repoFullName,
  );
}

export function evaluatePRWithAIService(prId: string) {
  return prService.evaluatePRWithAIService(prId);
}
