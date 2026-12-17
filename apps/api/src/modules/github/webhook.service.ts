import { and, eq } from "drizzle-orm";
import { env } from "@/configs/env";
import { db } from "@/db";
import {
  connectedRepositories,
  githubInstallations,
  indexJobs,
  pullRequests,
} from "@/db/schema";
import { getUserByGithubId } from "@/modules/auth/auth.service";
import defaultGitHubAppService from "@/modules/github/github-app.service";
import type {
  EvaluatePRWithAIServiceFn,
  FetchAIServiceFn,
  GetUserByGithubIdFn,
  GitHubDatabase,
  IncrementalReindexParams,
  WebhookDispatchResult,
  WebhookServiceDeps,
} from "@/modules/github/github.types";
import { evaluatePRWithAIService } from "@/modules/pr/pr.service";
import { fetchAIService } from "@/utils/ai-client";
import { logger } from "@/utils/logger";

interface WebhookInstallationPayload {
  action?: string;
  installation?: {
    id: number;
    account?: { login: string; id: number };
    target_type?: string;
  };
  sender?: { id: number };
  repositories?: Array<{
    id: number;
    name: string;
    full_name: string;
    private: boolean;
  }>;
}

interface WebhookInstallationReposPayload {
  action?: string;
  installation?: { id: number };
  repositories_added?: Array<{
    id: number;
    name: string;
    full_name: string;
    private: boolean;
  }>;
  repositories_removed?: Array<{ id: number }>;
}

interface WebhookIssuesPayload {
  action?: string;
  issue?: {
    number?: number;
    title?: string;
    body?: string;
    user?: { login?: string };
    html_url?: string;
    labels?: Array<{ name: string }>;
  };
  repository?: { full_name?: string };
}

interface WebhookPullRequestPayload {
  action?: string;
  pull_request?: {
    number?: number;
    title?: string;
    body?: string;
    state?: string;
    html_url?: string;
    base?: { ref?: string; sha?: string };
    head?: { ref?: string; sha?: string };
    user?: { login?: string };
    merged?: boolean;
  };
  repository?: { id?: number; full_name?: string };
}

interface ReindexStreamEvent {
  status?: string;
  stage?: string;
  stats?: Record<string, unknown>;
  error?: string | null;
}

/**
 * Handles GitHub webhook signature verification, event dispatch, and tracked incremental reindexing.
 */
export class WebhookService {
  private readonly db: GitHubDatabase;
  private readonly fetchAIServiceFn: FetchAIServiceFn;
  private readonly getUserByGithubIdFn: GetUserByGithubIdFn;
  private readonly evaluatePRWithAIServiceFn: EvaluatePRWithAIServiceFn;
  private readonly getIngestedRepoNamesFn: () => Promise<Set<string>>;
  private readonly isRepoIngestedFn: (
    repoFullNameOrName: string,
    ingestedNames: Set<string>,
  ) => boolean;
  private readonly getInstallationTokenForRepoFn: (
    owner: string,
    repo: string,
  ) => Promise<string | null>;
  private readonly webhookSecret: string;

  constructor(deps: WebhookServiceDeps = {}) {
    this.db = deps.db ?? db;
    this.fetchAIServiceFn = deps.fetchAIService ?? fetchAIService;
    this.getUserByGithubIdFn = deps.getUserByGithubId ?? getUserByGithubId;
    this.evaluatePRWithAIServiceFn =
      deps.evaluatePRWithAIService ?? evaluatePRWithAIService;
    this.getIngestedRepoNamesFn =
      deps.getIngestedRepoNames ??
      (() => defaultGitHubAppService.getIngestedRepoNames());
    this.isRepoIngestedFn =
      deps.isRepoIngested ??
      ((repoFullNameOrName, ingestedNames) =>
        defaultGitHubAppService.isRepoIngested(
          repoFullNameOrName,
          ingestedNames,
        ));
    this.getInstallationTokenForRepoFn =
      deps.getInstallationTokenForRepo ??
      ((owner, repo) =>
        defaultGitHubAppService.getInstallationTokenForRepo(owner, repo));
    this.webhookSecret = deps.webhookSecret ?? env.GITHUB_WEBHOOK_SECRET;
  }

  /**
   * Verifies GitHub HMAC-SHA256 webhook signature against the raw request body.
   */
  async verifySignature(rawBody: string, signature: string): Promise<boolean> {
    if (!signature || !signature.startsWith("sha256=")) return false;
    try {
      const expectedSig = signature.substring(7);
      const encoder = new TextEncoder();
      const key = await crypto.subtle.importKey(
        "raw",
        encoder.encode(this.webhookSecret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      );
      const signatureBuffer = await crypto.subtle.sign(
        "HMAC",
        key,
        encoder.encode(rawBody),
      );
      const hashArray = Array.from(new Uint8Array(signatureBuffer));
      const calculatedSig = hashArray
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");

      return calculatedSig === expectedSig;
    } catch {
      return false;
    }
  }

  /**
   * Dispatches a webhook event to the appropriate handler.
   */
  async handleEvent(
    eventName: string,
    payload: Record<string, unknown>,
  ): Promise<WebhookDispatchResult> {
    logger.info(
      `Webhook event: ${eventName} (action: ${String((payload as { action?: unknown }).action ?? "")})`,
    );

    switch (eventName) {
      case "installation":
        return this.handleInstallationEvent(
          payload as unknown as WebhookInstallationPayload,
        );
      case "installation_repositories":
        return this.handleInstallationRepositoriesEvent(
          payload as unknown as WebhookInstallationReposPayload,
        );
      case "issues":
        return this.handleIssuesEvent(
          payload as unknown as WebhookIssuesPayload,
        );
      case "pull_request":
        return this.handlePullRequestEvent(
          payload as unknown as WebhookPullRequestPayload,
        );
      default:
        return { handled: true, action: "ignored_event_type" };
    }
  }

  private async handleInstallationEvent(
    payload: WebhookInstallationPayload,
  ): Promise<WebhookDispatchResult> {
    const action = payload.action ?? "unknown";
    const installation = payload.installation;
    if (!installation) {
      return { handled: false, action: "installation_missing_data" };
    }
    const installationId = String(installation.id);

    if (action === "deleted") {
      await this.db
        .delete(githubInstallations)
        .where(eq(githubInstallations.installationId, installationId));

      logger.info(`Deleted GitHub Installation: ${installationId}`);
      return { handled: true, action: "installation_deleted" };
    }

    if (action === "created") {
      const senderGithubId = payload.sender
        ? String(payload.sender.id)
        : undefined;
      const user = senderGithubId
        ? await this.getUserByGithubIdFn(senderGithubId)
        : undefined;

      const [savedInst] = await this.db
        .insert(githubInstallations)
        .values({
          userId: user?.id ?? "00000000-0000-0000-0000-000000000000",
          installationId,
          accountLogin: installation.account?.login ?? "unknown",
          accountId: installation.account
            ? String(installation.account.id)
            : "0",
          targetType: installation.target_type ?? "User",
        })
        .onConflictDoUpdate({
          target: githubInstallations.installationId,
          set: {
            accountLogin: installation.account?.login ?? "unknown",
            accountId: installation.account
              ? String(installation.account.id)
              : "0",
            targetType: installation.target_type ?? "User",
          },
        })
        .returning();

      if (payload.repositories && savedInst) {
        await this.upsertConnectedRepositories(
          savedInst.id,
          user?.id ?? "00000000-0000-0000-0000-000000000000",
          payload.repositories,
        );
      }

      logger.info(`Created GitHub Installation: ${installationId}`);
      return { handled: true, action: "installation_created" };
    }

    return { handled: true, action: `installation_${action}` };
  }

  private async handleInstallationRepositoriesEvent(
    payload: WebhookInstallationReposPayload,
  ): Promise<WebhookDispatchResult> {
    const action = payload.action ?? "unknown";
    const installation = payload.installation;
    if (!installation) {
      return { handled: false, action: "installation_missing_data" };
    }
    const installationId = String(installation.id);

    const [inst] = await this.db
      .select()
      .from(githubInstallations)
      .where(eq(githubInstallations.installationId, installationId))
      .limit(1);

    if (!inst) {
      return { handled: false, action: "installation_not_found" };
    }

    if (action === "added" && payload.repositories_added) {
      await this.upsertConnectedRepositories(
        inst.id,
        inst.userId,
        payload.repositories_added,
      );
      logger.info(
        `Added ${payload.repositories_added.length} repos to installation ${installationId}`,
      );
    }

    if (action === "removed" && payload.repositories_removed) {
      for (const repo of payload.repositories_removed) {
        await this.db
          .update(connectedRepositories)
          .set({ isActive: false })
          .where(
            and(
              eq(connectedRepositories.githubRepoId, String(repo.id)),
              eq(connectedRepositories.userId, inst.userId),
            ),
          );
      }
      logger.info(
        `Removed ${payload.repositories_removed.length} repos from installation ${installationId}`,
      );
    }

    return { handled: true, action: `repositories_${action}` };
  }

  private async handleIssuesEvent(
    payload: WebhookIssuesPayload,
  ): Promise<WebhookDispatchResult> {
    const action = payload.action ?? "unknown";
    const issue = payload.issue;
    const repo = payload.repository;

    logger.info(
      `Issue ${action} in ${repo?.full_name ?? "unknown"}: #${issue?.number ?? 0}`,
    );

    if (["opened", "edited"].includes(action) && repo?.full_name && issue?.number) {
      this.fetchAIServiceFn("/api/issue/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          repo_id: repo.full_name,
          issue_number: issue.number,
          title: issue.title || "",
          body: issue.body || "",
          author: issue.user?.login || "unknown",
          html_url: issue.html_url || "",
          labels: (issue.labels || []).map((l) => l.name),
        }),
      }).catch((err) => {
        logger.warn(`Issue analysis trigger notice for #${issue.number}`, {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }

    return { handled: true, action: `issue_${action}` };
  }

  private async handlePullRequestEvent(
    payload: WebhookPullRequestPayload,
  ): Promise<WebhookDispatchResult> {
    const action = payload.action ?? "unknown";
    const pr = payload.pull_request;
    const repo = payload.repository;

    if (!pr || !pr.number || !repo || !repo.full_name) {
      return { handled: false, action: "pr_missing_data" };
    }

    logger.info(
      `PR ${action} in ${repo.full_name}: #${pr.number} — "${pr.title ?? ""}"`,
    );

    const ingestedNames = await this.getIngestedRepoNamesFn();

    if (action === "closed") {
      const isMerged = Boolean(pr.merged);
      const headSha = pr.head?.sha || "";
      const baseSha = pr.base?.sha || "";

      await this.db
        .update(pullRequests)
        .set({
          state: "closed",
          status: isMerged ? "merged" : "closed",
        })
        .where(
          and(
            eq(pullRequests.repoFullName, repo.full_name),
            eq(pullRequests.prNumber, pr.number),
          ),
        );

      if (isMerged && this.isRepoIngestedFn(repo.full_name, ingestedNames)) {
        logger.info(
          `PR #${pr.number} merged into ${repo.full_name}. Triggering tracked incremental reindexing...`,
        );
        const [owner = "", repoName = ""] = repo.full_name.split("/");

        const [connRepo] = await this.db
          .select()
          .from(connectedRepositories)
          .where(eq(connectedRepositories.fullName, repo.full_name))
          .limit(1);

        const projectId = connRepo?.projectId || "default";
        const rootDirectory = connRepo?.rootDirectory || undefined;
        const accessToken =
          (owner && repoName
            ? await this.getInstallationTokenForRepoFn(owner, repoName)
            : undefined) || undefined;

        const [jobRecord] = await this.db
          .insert(indexJobs)
          .values({
            projectId,
            repositoryId: repo.full_name,
            type: "INCREMENTAL",
            baseCommitSha: baseSha,
            targetCommitSha: headSha,
            branch: pr.base?.ref || "main",
            status: "QUEUED",
            stage: "PENDING",
          })
          .returning();

        if (jobRecord) {
          this.triggerTrackedIncrementalReindex({
            jobId: jobRecord.id,
            repoId: repo.full_name,
            baseSha,
            headSha,
            branch: pr.base?.ref || "main",
            projectId,
            accessToken,
            rootDirectory,
          }).catch((err) => {
            logger.error(
              `Error in tracked incremental reindex for ${repo.full_name}`,
              { error: err instanceof Error ? err.message : String(err) },
            );
          });
        }
      }

      return {
        handled: true,
        action: isMerged ? "pr_closed_merged" : "pr_closed",
      };
    }

    if (!["opened", "synchronize", "reopened"].includes(action)) {
      return { handled: true, action: `pr_${action}_ignored` };
    }

    if (!this.isRepoIngestedFn(repo.full_name, ingestedNames)) {
      logger.info(
        `Skipping PR webhook review for non-ingested repo: ${repo.full_name}`,
      );
      return { handled: true, action: "pr_repo_not_ingested" };
    }

    const headBranch = pr.head?.ref || "unknown";
    const title = pr.title || `PR #${pr.number}`;

    const isAiFixBranch = headBranch.startsWith("ai-fix/");
    const isAiFixTitle = title.toLowerCase().startsWith("[ai fix]");

    if (isAiFixBranch || isAiFixTitle) {
      logger.info(
        `Skipping review for AI Agent Fix PR: #${pr.number} (${headBranch})`,
      );
      await this.upsertPullRequest(repo.full_name, pr, "skipped_ai_fix", "bot");

      return { handled: true, action: "pr_skipped_ai_fix" };
    }

    const prRecord = await this.upsertPullRequest(
      repo.full_name,
      pr,
      "pending",
      "user",
    );

    if (prRecord) {
      this.evaluatePRWithAIServiceFn(prRecord.id).catch((err) => {
        logger.error(
          `Background PR evaluation error for PR #${pr.number}`,
          { error: err instanceof Error ? err.message : String(err) },
        );
      });
    }

    return { handled: true, action: `pr_${action}_evaluating` };
  }

  private async upsertConnectedRepositories(
    installationDbId: string,
    userId: string,
    repositories: Array<{
      id: number;
      name: string;
      full_name: string;
      private: boolean;
    }>,
  ): Promise<void> {
    for (const repo of repositories) {
      await this.db
        .insert(connectedRepositories)
        .values({
          installationId: installationDbId,
          userId,
          githubRepoId: String(repo.id),
          name: repo.name,
          fullName: repo.full_name,
          isPrivate: repo.private,
          htmlUrl: `https://github.com/${repo.full_name}`,
          defaultBranch: "main",
          isActive: true,
        })
        .onConflictDoUpdate({
          target: connectedRepositories.githubRepoId,
          set: {
            name: repo.name,
            fullName: repo.full_name,
            isPrivate: repo.private,
            isActive: true,
          },
        });
    }
  }

  private async upsertPullRequest(
    repoFullName: string,
    pr: NonNullable<WebhookPullRequestPayload["pull_request"]>,
    status: string,
    defaultAuthor: string,
  ) {
    const prNumber = pr.number!;
    const headBranch = pr.head?.ref || "unknown";
    const baseBranch = pr.base?.ref || "main";
    const title = pr.title || `PR #${prNumber}`;

    const [prRecord] = await this.db
      .insert(pullRequests)
      .values({
        repoFullName,
        prNumber,
        title,
        body: pr.body || "",
        state: pr.state || "open",
        status,
        baseBranch,
        headBranch,
        baseSha: pr.base?.sha || "",
        headSha: pr.head?.sha || "",
        authorLogin: pr.user?.login || defaultAuthor,
        htmlUrl:
          pr.html_url || `https://github.com/${repoFullName}/pull/${prNumber}`,
      })
      .onConflictDoUpdate({
        target: [pullRequests.repoFullName, pullRequests.prNumber],
        set: {
          title,
          body: pr.body || "",
          state: pr.state || "open",
          status,
          headBranch,
          headSha: pr.head?.sha || "",
        },
      })
      .returning();

    return prRecord;
  }

  /**
   * Streams incremental reindexing progress from the Intelligence Worker into `indexJobs`.
   */
  async triggerTrackedIncrementalReindex(
    params: IncrementalReindexParams,
  ): Promise<void> {
    const {
      jobId,
      repoId,
      baseSha,
      headSha,
      branch,
      projectId,
      accessToken,
      rootDirectory,
    } = params;

    await this.db
      .update(indexJobs)
      .set({
        status: "RUNNING",
        startedAt: new Date(),
        stage: "DIFF",
      })
      .where(eq(indexJobs.id, jobId));

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10 * 60 * 1000);

    try {
      const res = await this.fetchAIServiceFn(
        "/api/reindex",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            repo_id: repoId,
            full_name: repoId,
            base_commit_sha: baseSha,
            target_commit_sha: headSha,
            branch,
            project_id: projectId,
            access_token: accessToken,
            root_directory: rootDirectory,
          }),
          signal: controller.signal,
        },
        { useCircuitBreaker: false },
      );

      clearTimeout(timeoutId);

      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as {
          detail?: string;
          error?: string;
        };
        const errorMsg =
          errData.detail ||
          errData.error ||
          `AI service returned status ${res.status}`;
        await this.db
          .update(indexJobs)
          .set({
            status: "FAILED",
            error: errorMsg,
            completedAt: new Date(),
          })
          .where(eq(indexJobs.id, jobId));
        return;
      }

      const contentType = res.headers.get("content-type") || "";
      if (contentType.includes("ndjson") && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let lastStatus = "RUNNING";

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";

          for (const line of lines) {
            if (!line.trim()) continue;
            try {
              const event = JSON.parse(line) as ReindexStreamEvent;
              if (event.status) {
                lastStatus = event.status;
              }
              if (event.stage) {
                const isTerminal =
                  event.status === "COMPLETED" || event.status === "FAILED";
                await this.db
                  .update(indexJobs)
                  .set({
                    stage: event.stage,
                    stats: event.stats || {},
                    error: event.error || null,
                    status: event.status || "RUNNING",
                    completedAt: isTerminal ? new Date() : undefined,
                  })
                  .where(eq(indexJobs.id, jobId));
              }
            } catch {
              // ignore malformed line
            }
          }
        }

        if (lastStatus !== "COMPLETED" && lastStatus !== "FAILED") {
          logger.warn(
            `Incremental reindex stream ended unexpectedly for job ${jobId}`,
          );
          await this.db
            .update(indexJobs)
            .set({
              status: "FAILED",
              error: "Reindex stream disconnected unexpectedly before completion",
              completedAt: new Date(),
            })
            .where(eq(indexJobs.id, jobId));
        }
      } else {
        await this.db
          .update(indexJobs)
          .set({
            status: "COMPLETED",
            stage: "COMPLETED",
            completedAt: new Date(),
          })
          .where(eq(indexJobs.id, jobId));
      }
    } catch (err) {
      clearTimeout(timeoutId);
      logger.error(`Incremental reindex execution error for job ${jobId}`, {
        error: err instanceof Error ? err.message : String(err),
      });
      const isAbort = err instanceof Error && err.name === "AbortError";
      const errorMsg = isAbort
        ? "Incremental reindexing timed out after 10 minutes"
        : err instanceof Error
          ? err.message
          : "Failed to complete incremental reindexing";
      await this.db
        .update(indexJobs)
        .set({
          status: "FAILED",
          error: errorMsg,
          completedAt: new Date(),
        })
        .where(eq(indexJobs.id, jobId));
    }
  }
}

const defaultWebhookService = new WebhookService();

export default defaultWebhookService;

export const verifySignature = (rawBody: string, signature: string) =>
  defaultWebhookService.verifySignature(rawBody, signature);

export const handleEvent = (
  eventName: string,
  payload: Record<string, unknown>,
) => defaultWebhookService.handleEvent(eventName, payload);

export const triggerTrackedIncrementalReindex = (
  params: IncrementalReindexParams,
) => defaultWebhookService.triggerTrackedIncrementalReindex(params);
