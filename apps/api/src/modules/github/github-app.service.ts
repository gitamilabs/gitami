import { createPrivateKey } from "crypto";
import fs from "fs";
import path from "path";
import { and, eq } from "drizzle-orm";
import { importPKCS8, jwtVerify, SignJWT } from "jose";
import { env } from "@/configs/env";
import { db } from "@/db";
import {
  connectedRepositories,
  githubInstallations,
  indexJobs,
  pullRequests,
  type ConnectedRepository,
  type GitHubInstallation,
  type PullRequest,
} from "@/db/schema";
import { verifySessionToken } from "@/modules/auth/auth.service";
import defaultJobsService from "@/modules/jobs/jobs.service";
import type {
  FetchAIServiceFn,
  FetchFn,
  GetAIServiceUrlFn,
  GitHubApiInstallation,
  GitHubApiPullRequest,
  GitHubApiRepository,
  GitHubApiTreeItem,
  GitHubAppEnvConfig,
  GitHubAppServiceDeps,
  GitHubDatabase,
  GitHubFsOps,
  GitHubInstallCallbackInput,
  GitHubJobsQueue,
  GitHubUserContext,
  IndexedReposResult,
  RepositoryIngestResult,
  RepositoryUpdateInput,
  VerifySessionTokenFn,
} from "@/modules/github/github.types";
import { fetchAIService, getAIServiceUrl } from "@/utils/ai-client";
import { ExternalServiceError, NotFoundError } from "@/utils/app-error";
import { logger } from "@/utils/logger";

const IGNORED_DIRECTORY_NAMES = new Set([
  ".git",
  ".github",
  ".vscode",
  ".idea",
  "node_modules",
  "dist",
  "build",
  "venv",
  ".venv",
  "__pycache__",
]);

const GITHUB_API_HEADERS_BASE = {
  Accept: "application/vnd.github+json",
  "User-Agent": "Gitami-API",
} as const;

/**
 * Encapsulates GitHub App OAuth/installation lifecycle, repository syncing,
 * directory browsing, repository ingestion, and PR synchronization.
 */
export class GitHubAppService {
  private readonly db: GitHubDatabase;
  private readonly fetchFn: FetchFn;
  private readonly fetchAIServiceFn: FetchAIServiceFn;
  private readonly getAIServiceUrlFn: GetAIServiceUrlFn;
  private readonly verifySessionTokenFn: VerifySessionTokenFn;
  private readonly fsOps: GitHubFsOps;
  private readonly jobsService: GitHubJobsQueue;
  private readonly envConfig: GitHubAppEnvConfig;

  constructor(deps: GitHubAppServiceDeps = {}) {
    this.db = deps.db ?? db;
    this.fetchFn = deps.fetch ?? fetch;
    this.fetchAIServiceFn = deps.fetchAIService ?? fetchAIService;
    this.getAIServiceUrlFn = deps.getAIServiceUrl ?? getAIServiceUrl;
    this.verifySessionTokenFn = deps.verifySessionToken ?? verifySessionToken;
    this.fsOps = deps.fs ?? {
      existsSync: fs.existsSync,
      readdirSync: fs.readdirSync,
      readFileSync: fs.readFileSync,
    };
    this.jobsService = deps.jobsService ?? defaultJobsService;
    this.envConfig = {
      githubAppId: deps.env?.githubAppId ?? env.GITHUB_APP_ID,
      githubAppSlug: deps.env?.githubAppSlug ?? env.GITHUB_APP_SLUG,
      githubAppPrivateKey:
        deps.env?.githubAppPrivateKey ?? env.GITHUB_APP_PRIVATE_KEY,
      githubToken: deps.env?.githubToken ?? env.GITHUB_TOKEN,
      jwtSecret: deps.env?.jwtSecret ?? env.JWT_SECRET,
      frontendUrl: deps.env?.frontendUrl ?? env.FRONTEND_URL,
    };
  }

  private getJwtSecretBytes(): Uint8Array {
    return new TextEncoder().encode(this.envConfig.jwtSecret);
  }

  private getPrivateKey(): string {
    let raw = this.envConfig.githubAppPrivateKey || "";
    if (!raw) return "";

    if (!raw.includes("-----BEGIN")) {
      const resolvedPath = path.isAbsolute(raw)
        ? raw
        : path.resolve(process.cwd(), raw);
      if (this.fsOps.existsSync(resolvedPath)) {
        raw = this.fsOps.readFileSync(resolvedPath, "utf-8");
      }
    }

    let cleanKey = raw.replace(/\\n/g, "\n").trim();
    cleanKey = cleanKey
      .replace(/-----BEGIN ([A-Z ]+)-----/g, "-----BEGIN $1-----\n")
      .replace(/-----END ([A-Z ]+)-----/g, "\n-----END $1-----");

    try {
      const pk = createPrivateKey(cleanKey);
      return pk.export({ type: "pkcs8", format: "pem" }).toString();
    } catch (err) {
      logger.error("Error parsing GITHUB_APP_PRIVATE_KEY with createPrivateKey", {
        error: err instanceof Error ? err.message : String(err),
      });
      return cleanKey;
    }
  }

  private async getAppJwt(): Promise<string> {
    const formattedKey = this.getPrivateKey();
    const privateKey = await importPKCS8(formattedKey, "RS256");
    return new SignJWT({
      iss: this.envConfig.githubAppId,
    })
      .setProtectedHeader({ alg: "RS256" })
      .setIssuedAt(Math.floor(Date.now() / 1000) - 60)
      .setExpirationTime(Math.floor(Date.now() / 1000) + 9 * 60)
      .sign(privateKey);
  }

  private buildGitHubHeaders(token?: string | null): Record<string, string> {
    return token
      ? { ...GITHUB_API_HEADERS_BASE, Authorization: `Bearer ${token}` }
      : { ...GITHUB_API_HEADERS_BASE };
  }

  /**
   * Generates the URL for a user to install the Platform GitHub App.
   */
  getAppInstallationUrl(state?: string): string {
    const params = new URLSearchParams();
    if (state) params.append("state", state);

    const queryString = params.toString();
    return `https://github.com/apps/${this.envConfig.githubAppSlug}/installations/new${
      queryString ? `?${queryString}` : ""
    }`;
  }

  /**
   * Signs an installation state JWT and returns the GitHub App installation URL.
   */
  async createInstallUrl(
    userId: string,
    teamSlug?: string,
    projectSlug?: string,
  ): Promise<string> {
    const nonce = crypto.randomUUID();
    const state = await new SignJWT({
      sub: userId,
      teamSlug: teamSlug || undefined,
      projectSlug: projectSlug || undefined,
      nonce,
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime("2h")
      .sign(this.getJwtSecretBytes());

    return this.getAppInstallationUrl(state);
  }

  /**
   * Processes the GitHub App installation callback, syncs repositories if authenticated,
   * and returns the target frontend redirect URL.
   */
  async handleInstallCallback(input: GitHubInstallCallbackInput): Promise<string> {
    const baseUrl = (this.envConfig.frontendUrl || "http://localhost:3000").replace(
      /\/+$/,
      "",
    );
    const { installationId, state, authHeader } = input;

    if (!installationId) {
      return `${baseUrl}?error=missing_installation_id`;
    }

    let verifiedUserId: string | null = null;
    let teamSlug: string | undefined;
    let projectSlug: string | undefined;

    if (state) {
      try {
        const { payload } = await jwtVerify(state, this.getJwtSecretBytes());
        if (typeof payload.sub === "string") {
          verifiedUserId = payload.sub;
        }
        if (typeof payload.teamSlug === "string") {
          teamSlug = payload.teamSlug;
        }
        if (typeof payload.projectSlug === "string") {
          projectSlug = payload.projectSlug;
        }
      } catch (err) {
        logger.warn("Invalid GitHub installation callback state token", {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (!verifiedUserId && authHeader?.startsWith("Bearer ")) {
      const token = authHeader.substring(7).trim();
      if (token) {
        verifiedUserId = await this.verifySessionTokenFn(token);
      }
    }

    if (verifiedUserId) {
      try {
        await this.syncInstallationRepositories(installationId, verifiedUserId);
      } catch (err) {
        logger.error("Error syncing installation repositories during callback", {
          installationId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (teamSlug && projectSlug) {
      return `${baseUrl}/${teamSlug}/${projectSlug}/repositories?installed=true`;
    }

    return `${baseUrl}/github/callback?installation_id=${installationId}${
      state ? `&state=${encodeURIComponent(state)}` : ""
    }`;
  }

  /**
   * Lists GitHub App installations for the authenticated user, auto-syncing if empty.
   */
  async listInstallations(
    user: GitHubUserContext,
  ): Promise<GitHubInstallation[]> {
    let installations = await this.db
      .select()
      .from(githubInstallations)
      .where(eq(githubInstallations.userId, user.id));

    if (installations.length === 0) {
      await this.syncUserInstallations(user.id, user.githubId, user.username);
      installations = await this.db
        .select()
        .from(githubInstallations)
        .where(eq(githubInstallations.userId, user.id));
    }

    return installations;
  }

  /**
   * Lists active connected repositories for the authenticated user.
   */
  async listRepositories(
    user: GitHubUserContext,
    forceSync = false,
  ): Promise<ConnectedRepository[]> {
    let repositories = await this.db
      .select()
      .from(connectedRepositories)
      .where(
        and(
          eq(connectedRepositories.userId, user.id),
          eq(connectedRepositories.isActive, true),
        ),
      );

    if (forceSync || repositories.length === 0) {
      await this.syncUserInstallations(user.id, user.githubId, user.username);
      repositories = await this.db
        .select()
        .from(connectedRepositories)
        .where(
          and(
            eq(connectedRepositories.userId, user.id),
            eq(connectedRepositories.isActive, true),
          ),
        );
    }

    return repositories;
  }

  /**
   * Forces on-demand re-synchronization of installations and repositories for a user.
   */
  async syncRepositories(
    user: GitHubUserContext,
  ): Promise<ConnectedRepository[]> {
    await this.syncUserInstallations(user.id, user.githubId, user.username);
    return this.db
      .select()
      .from(connectedRepositories)
      .where(
        and(
          eq(connectedRepositories.userId, user.id),
          eq(connectedRepositories.isActive, true),
        ),
      );
  }

  /**
   * Gets a single repository owned by the authenticated user.
   */
  async getRepositoryById(
    userId: string,
    repoId: string,
  ): Promise<ConnectedRepository> {
    const [repo] = await this.db
      .select()
      .from(connectedRepositories)
      .where(
        and(
          eq(connectedRepositories.id, repoId),
          eq(connectedRepositories.userId, userId),
        ),
      )
      .limit(1);

    if (!repo) {
      throw new NotFoundError("Repository not found or access denied");
    }

    return repo;
  }

  /**
   * Lists directories inside a repository for root directory selection.
   */
  async getRepositoryDirectories(
    userId: string,
    repoId: string,
    branch?: string,
  ): Promise<string[]> {
    const repo = await this.getRepositoryById(userId, repoId);
    const targetBranch = branch || repo.defaultBranch || "main";

    if (repo.githubRepoId.startsWith("local:")) {
      return this.readLocalDirectories(repo.fullName);
    }

    try {
      const [owner, name] = repo.fullName.split("/");
      let token: string | undefined;

      if (owner && name) {
        token = (await this.getInstallationTokenForRepo(owner, name)) || undefined;
      }

      if (!token && repo.installationId) {
        const [inst] = await this.db
          .select()
          .from(githubInstallations)
          .where(eq(githubInstallations.id, repo.installationId))
          .limit(1);
        if (inst?.installationId) {
          token = await this.getInstallationAccessToken(inst.installationId);
        }
      }

      const res = await this.fetchFn(
        `https://api.github.com/repos/${repo.fullName}/git/trees/${encodeURIComponent(targetBranch)}?recursive=1`,
        { headers: this.buildGitHubHeaders(token) },
      );

      if (res.ok) {
        const data = (await res.json()) as { tree?: GitHubApiTreeItem[] };
        const tree = Array.isArray(data.tree) ? data.tree : [];
        return tree
          .filter((item) => item.type === "tree")
          .map((item) => item.path)
          .filter((dirPath) => {
            const segments = dirPath.split("/");
            return !segments.some(
              (seg) => IGNORED_DIRECTORY_NAMES.has(seg) || seg.startsWith("."),
            );
          })
          .slice(0, 100);
      }
    } catch (err) {
      logger.warn(`Failed to fetch directories for ${repo.fullName}`, {
        error: err instanceof Error ? err.message : String(err),
      });
    }

    return [];
  }

  private readLocalDirectories(localDir: string): string[] {
    try {
      if (!this.fsOps.existsSync(localDir)) {
        return [];
      }

      const collectDirs = (
        dir: string,
        baseDir: string,
        depth = 0,
      ): string[] => {
        if (depth > 4) return [];
        const entries = this.fsOps.readdirSync(dir, { withFileTypes: true });
        const dirs: string[] = [];
        for (const entry of entries) {
          if (!entry.isDirectory()) continue;
          if (
            entry.name.startsWith(".") ||
            IGNORED_DIRECTORY_NAMES.has(entry.name)
          ) {
            continue;
          }
          const fullPath = path.join(dir, entry.name);
          const relPath = path.relative(baseDir, fullPath).replace(/\\/g, "/");
          dirs.push(relPath);
          dirs.push(...collectDirs(fullPath, baseDir, depth + 1));
        }
        return dirs;
      };

      return collectDirs(localDir, localDir).sort();
    } catch (err) {
      logger.warn("Could not read local directories", {
        error: err instanceof Error ? err.message : String(err),
      });
      return [];
    }
  }

  /**
   * Updates settings for a connected repository owned by the user.
   */
  async updateRepository(
    userId: string,
    repoId: string,
    updates: RepositoryUpdateInput,
  ): Promise<ConnectedRepository> {
    const repo = await this.getRepositoryById(userId, repoId);

    const setValues: Partial<typeof connectedRepositories.$inferInsert> = {};
    if (updates.defaultBranch !== undefined) {
      setValues.defaultBranch = updates.defaultBranch.trim();
    }
    if (updates.isActive !== undefined) {
      setValues.isActive = updates.isActive;
    }
    if (updates.name !== undefined) {
      setValues.name = updates.name.trim();
    }
    if ("rootDirectory" in updates) {
      setValues.rootDirectory =
        typeof updates.rootDirectory === "string" &&
        updates.rootDirectory.trim()
          ? updates.rootDirectory.trim()
          : null;
    }

    if (Object.keys(setValues).length === 0) {
      return repo;
    }

    const [updated] = await this.db
      .update(connectedRepositories)
      .set(setValues)
      .where(eq(connectedRepositories.id, repoId))
      .returning();

    return updated ?? repo;
  }

  /**
   * Triggers repository ingestion into the Intelligence Worker (Neo4j + ChromaDB).
   */
  async ingestRepository(
    userId: string,
    repoId: string,
    targetBranch?: string,
  ): Promise<RepositoryIngestResult> {
    const [repo] = await this.db
      .select()
      .from(connectedRepositories)
      .where(
        and(
          eq(connectedRepositories.id, repoId),
          eq(connectedRepositories.userId, userId),
          eq(connectedRepositories.isActive, true),
        ),
      )
      .limit(1);

    if (!repo) {
      throw new NotFoundError("Repository not found or access denied");
    }

    const [inst] = await this.db
      .select()
      .from(githubInstallations)
      .where(eq(githubInstallations.id, repo.installationId))
      .limit(1);

    let token: string | undefined;
    if (inst?.installationId) {
      try {
        token = await this.getInstallationAccessToken(inst.installationId);
      } catch (err) {
        logger.warn("Could not obtain GitHub installation access token", {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const branch = targetBranch || repo.defaultBranch || "main";
    const payload = {
      repo_id: repo.fullName,
      full_name: repo.fullName,
      access_token: token,
      branch,
      project_id: repo.projectId || "default",
      team_id: repo.userId,
      root_directory: repo.rootDirectory?.trim() || undefined,
    };

    try {
      const res = await this.fetchAIServiceFn(
        "/api/ingest",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
        { useCircuitBreaker: false },
      );

      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as {
          detail?: string;
          error?: string;
        };
        throw new ExternalServiceError(
          errData.detail ||
            errData.error ||
            `AI Service (${this.getAIServiceUrlFn()}) returned status ${res.status}`,
        );
      }

      const ingestResult = await res.json();

      await this.jobsService.enqueue("PR_SYNC", {
        repoId: repo.id,
        repoFullName: repo.fullName,
      });

      return { repository: repo, ingestResult };
    } catch (err) {
      if (err instanceof ExternalServiceError) {
        throw err;
      }
      throw new ExternalServiceError(
        err instanceof Error
          ? err.message
          : "Failed to complete repository ingestion",
      );
    }
  }

  /**
   * Soft-disconnects a repository, deletes its Index Jobs, and purges its KB data.
   */
  async disconnectRepository(userId: string, repoId: string): Promise<void> {
    const repo = await this.getRepositoryById(userId, repoId);

    await this.db.delete(indexJobs).where(eq(indexJobs.repositoryId, repoId));

    await this.db
      .update(connectedRepositories)
      .set({ isActive: false, projectId: null })
      .where(eq(connectedRepositories.id, repoId));

    try {
      const purgeRes = await this.fetchAIServiceFn(
        `/api/repos/${encodeURIComponent(repo.fullName)}`,
        { method: "DELETE" },
      );
      if (!purgeRes.ok) {
        logger.warn(`AI Service purge warning for ${repo.fullName}`, {
          body: await purgeRes.text().catch(() => ""),
        });
      }
    } catch (purgeErr) {
      logger.warn(
        `Could not reach AI Service to purge repository ${repo.fullName}`,
        {
          error: purgeErr instanceof Error ? purgeErr.message : String(purgeErr),
        },
      );
    }
  }

  /**
   * Lists Knowledge Base repository names strictly scoped to active repositories
   * owned by the current user. Returns an empty list when the user owns zero repositories.
   */
  async listIndexedRepositories(
    user: Pick<GitHubUserContext, "id" | "username">,
  ): Promise<IndexedReposResult> {
    const repos = await this.db
      .select()
      .from(connectedRepositories)
      .where(
        and(
          eq(connectedRepositories.userId, user.id),
          eq(connectedRepositories.isActive, true),
        ),
      );

    if (repos.length === 0) {
      return { repos: [], vector_count: 0 };
    }

    const ownedFullNames = new Set(repos.map((r) => r.fullName.toLowerCase()));
    const ownedShortNames = new Set(repos.map((r) => r.name.toLowerCase()));

    let globalRepos: string[] = [];
    let vectorCount = 0;

    try {
      const res = await this.fetchAIServiceFn("/api/repos");
      if (res.ok) {
        const data = (await res.json()) as {
          repos?: unknown;
          vector_count?: number;
        };
        globalRepos = Array.isArray(data.repos)
          ? data.repos.filter((item): item is string => typeof item === "string")
          : [];
        vectorCount = typeof data.vector_count === "number" ? data.vector_count : 0;
      }
    } catch (err) {
      logger.warn("Could not reach AI service for indexed repos", {
        error: err instanceof Error ? err.message : String(err),
      });
    }

    const scoped = globalRepos.filter((name) => {
      const normalized = name.trim().toLowerCase();
      if (normalized.includes("/")) {
        return ownedFullNames.has(normalized);
      }
      return ownedShortNames.has(normalized);
    });

    return { repos: scoped, vector_count: vectorCount };
  }

  /**
   * Creates an Installation Access Token for a given GitHub App Installation ID.
   */
  async getInstallationAccessToken(installationId: string): Promise<string> {
    const appJwt = await this.getAppJwt();
    const tokenRes = await this.fetchFn(
      `https://api.github.com/app/installations/${installationId}/access_tokens`,
      {
        method: "POST",
        headers: this.buildGitHubHeaders(appJwt),
      },
    );
    if (!tokenRes.ok) {
      throw new ExternalServiceError(
        `Failed to create installation access token: ${tokenRes.statusText}`,
      );
    }
    const tokenData = (await tokenRes.json()) as { token: string };
    return tokenData.token;
  }

  /**
   * Dynamically resolves a GitHub App Installation Access Token for a given owner/repo.
   */
  async getInstallationTokenForRepo(
    owner: string,
    repo: string,
  ): Promise<string | null> {
    const fullName = `${owner}/${repo}`;

    try {
      const [repoRecord] = await this.db
        .select()
        .from(connectedRepositories)
        .where(eq(connectedRepositories.fullName, fullName))
        .limit(1);

      if (repoRecord) {
        const [instRecord] = await this.db
          .select()
          .from(githubInstallations)
          .where(eq(githubInstallations.id, repoRecord.installationId))
          .limit(1);

        if (instRecord?.installationId) {
          return await this.getInstallationAccessToken(instRecord.installationId);
        }
      }
    } catch (err) {
      logger.warn("DB lookup notice in getInstallationTokenForRepo", {
        error: err instanceof Error ? err.message : String(err),
      });
    }

    try {
      const appJwt = await this.getAppJwt();
      const instRes = await this.fetchFn(
        `https://api.github.com/repos/${owner}/${repo}/installation`,
        { headers: this.buildGitHubHeaders(appJwt) },
      );

      if (instRes.ok) {
        const instData = (await instRes.json()) as { id?: number };
        if (instData?.id) {
          return await this.getInstallationAccessToken(String(instData.id));
        }
      }
    } catch (err) {
      logger.warn(`Could not resolve GitHub App installation for ${fullName}`, {
        error: err instanceof Error ? err.message : String(err),
      });
    }

    return null;
  }

  /**
   * Gets or creates a per-user pseudo GitHub App installation for local repositories.
   */
  async getOrCreateLocalInstallation(
    userId: string,
    username: string,
  ): Promise<{ id: string }> {
    const pseudoInstallationId = `local:${userId}`;

    const [existing] = await this.db
      .select()
      .from(githubInstallations)
      .where(eq(githubInstallations.installationId, pseudoInstallationId))
      .limit(1);

    if (existing) return existing;

    const [created] = await this.db
      .insert(githubInstallations)
      .values({
        userId,
        installationId: pseudoInstallationId,
        accountLogin: username,
        accountId: "local",
        targetType: "Local",
      })
      .onConflictDoUpdate({
        target: githubInstallations.installationId,
        set: { accountLogin: username },
      })
      .returning();

    return created!;
  }

  /**
   * Auto-discovers and syncs installations belonging to a user from GitHub App API and DB.
   */
  async syncUserInstallations(
    userId: string,
    userGithubId?: string,
    username?: string,
  ): Promise<ConnectedRepository[]> {
    try {
      const allSynced: ConnectedRepository[] = [];
      const syncedInstallationIds = new Set<string>();

      const existingInsts = await this.db
        .select()
        .from(githubInstallations)
        .where(eq(githubInstallations.userId, userId));

      for (const inst of existingInsts) {
        if (inst.installationId) {
          try {
            syncedInstallationIds.add(inst.installationId);
            const repos = await this.syncInstallationRepositories(
              inst.installationId,
              userId,
            );
            allSynced.push(...repos);
          } catch (instErr) {
            logger.warn(
              `Sync failed for known installation ${inst.installationId}`,
              {
                error:
                  instErr instanceof Error ? instErr.message : String(instErr),
              },
            );
          }
        }
      }

      const appJwt = await this.getAppJwt();
      const res = await this.fetchFn(
        "https://api.github.com/app/installations?per_page=100",
        { headers: this.buildGitHubHeaders(appJwt) },
      );

      if (res.ok) {
        const installations = (await res.json()) as GitHubApiInstallation[];
        if (Array.isArray(installations)) {
          for (const inst of installations) {
            const instIdStr = String(inst.id);
            if (syncedInstallationIds.has(instIdStr)) continue;

            const account = inst.account;
            const matchesGithubId =
              Boolean(userGithubId) &&
              String(account?.id) === String(userGithubId);
            const matchesUsername =
              Boolean(username) &&
              account?.login?.toLowerCase() === username?.toLowerCase();

            if (matchesGithubId || matchesUsername || installations.length === 1) {
              try {
                syncedInstallationIds.add(instIdStr);
                const repos = await this.syncInstallationRepositories(
                  instIdStr,
                  userId,
                );
                allSynced.push(...repos);
              } catch (err) {
                logger.warn(
                  `Failed syncing discovered installation ${instIdStr}`,
                  {
                    error: err instanceof Error ? err.message : String(err),
                  },
                );
              }
            }
          }
        }
      }

      return allSynced;
    } catch (err) {
      logger.error("Auto-sync user installations error", {
        error: err instanceof Error ? err.message : String(err),
      });
      return [];
    }
  }

  /**
   * Fetches repositories from a GitHub App installation and syncs them to the database.
   */
  async syncInstallationRepositories(
    installationId: string,
    userId: string,
  ): Promise<ConnectedRepository[]> {
    const appJwt = await this.getAppJwt();

    const instRes = await this.fetchFn(
      `https://api.github.com/app/installations/${installationId}`,
      { headers: this.buildGitHubHeaders(appJwt) },
    );
    if (!instRes.ok) {
      throw new ExternalServiceError(
        `Failed to fetch installation metadata: ${instRes.statusText}`,
      );
    }
    const installationData = (await instRes.json()) as GitHubApiInstallation;
    const account = installationData.account;

    const [savedInst] = await this.db
      .insert(githubInstallations)
      .values({
        userId,
        installationId: String(installationData.id),
        accountLogin: account?.login ?? "unknown",
        accountId: account?.id !== undefined ? String(account.id) : "0",
        targetType: installationData.target_type ?? "User",
      })
      .onConflictDoUpdate({
        target: githubInstallations.installationId,
        set: {
          accountLogin: account?.login ?? "unknown",
          accountId: account?.id !== undefined ? String(account.id) : "0",
          targetType: installationData.target_type ?? "User",
        },
      })
      .returning();

    const installationToken =
      await this.getInstallationAccessToken(installationId);

    const reposRes = await this.fetchFn(
      "https://api.github.com/installation/repositories?per_page=100",
      { headers: this.buildGitHubHeaders(installationToken) },
    );
    if (!reposRes.ok) {
      throw new ExternalServiceError(
        `Failed to fetch accessible repositories: ${reposRes.statusText}`,
      );
    }
    const reposData = (await reposRes.json()) as {
      repositories?: GitHubApiRepository[];
    };
    const reposList = Array.isArray(reposData.repositories)
      ? reposData.repositories
      : [];

    const syncedRepos: ConnectedRepository[] = [];
    const currentGithubIds = new Set<string>();

    for (const repo of reposList) {
      const githubRepoIdStr = String(repo.id);
      currentGithubIds.add(githubRepoIdStr);

      const [savedRepo] = await this.db
        .insert(connectedRepositories)
        .values({
          installationId: savedInst!.id,
          userId,
          githubRepoId: githubRepoIdStr,
          name: repo.name,
          fullName: repo.full_name,
          isPrivate: repo.private,
          htmlUrl: repo.html_url,
          defaultBranch: repo.default_branch ?? "main",
          isActive: true,
        })
        .onConflictDoUpdate({
          target: connectedRepositories.githubRepoId,
          set: {
            name: repo.name,
            fullName: repo.full_name,
            isPrivate: repo.private,
            htmlUrl: repo.html_url,
            defaultBranch: repo.default_branch ?? "main",
            isActive: true,
          },
        })
        .returning();

      if (savedRepo) {
        syncedRepos.push(savedRepo);
      }
    }

    if (savedInst) {
      const existingRepos = await this.db
        .select()
        .from(connectedRepositories)
        .where(eq(connectedRepositories.installationId, savedInst.id));

      for (const ex of existingRepos) {
        if (!currentGithubIds.has(ex.githubRepoId) && ex.isActive) {
          await this.db
            .update(connectedRepositories)
            .set({ isActive: false })
            .where(eq(connectedRepositories.id, ex.id));
        }
      }
    }

    return syncedRepos;
  }

  /**
   * Fetches pull requests from GitHub REST API for a repository and syncs them to database.
   */
  async syncPullRequestsForRepo(
    repoFullName: string,
    repositoryId?: string,
  ): Promise<PullRequest[]> {
    if (!repoFullName) return [];

    let targetFullName = repoFullName.trim();
    let targetRepoId = repositoryId;

    if (!targetFullName.includes("/")) {
      const [found] = await this.db
        .select()
        .from(connectedRepositories)
        .where(eq(connectedRepositories.name, targetFullName))
        .limit(1);

      if (found) {
        targetFullName = found.fullName;
        targetRepoId = targetRepoId || found.id;
      } else {
        const [inst] = await this.db.select().from(githubInstallations).limit(1);
        if (inst?.accountLogin) {
          targetFullName = `${inst.accountLogin}/${targetFullName}`;
        }
      }
    }

    const [owner, repo] = targetFullName.split("/");
    if (!owner || !repo) {
      logger.warn(`Could not resolve owner/repo for PR sync: '${repoFullName}'`);
      return [];
    }

    let token: string | null = null;
    try {
      token = await this.getInstallationTokenForRepo(owner, repo);
    } catch (err) {
      logger.warn(`Could not get installation token for ${targetFullName}`, {
        error: err instanceof Error ? err.message : String(err),
      });
    }

    if (!token) {
      token =
        (
          process.env.GITHUB_TOKEN ||
          process.env.GITHUB_PAT ||
          this.envConfig.githubToken ||
          ""
        ).trim() || null;
    }

    try {
      const res = await this.fetchFn(
        `https://api.github.com/repos/${owner}/${repo}/pulls?state=all&per_page=30&sort=updated&direction=desc`,
        { headers: this.buildGitHubHeaders(token) },
      );

      if (!res.ok) {
        logger.warn(
          `GitHub PR fetch returned status ${res.status} for ${targetFullName}`,
        );
        return [];
      }

      const prs = (await res.json()) as GitHubApiPullRequest[];
      if (!Array.isArray(prs)) return [];

      const syncedPRs: PullRequest[] = [];

      for (const pr of prs) {
        const headBranch = pr.head?.ref || "unknown";
        const baseBranch = pr.base?.ref || "main";
        const title = pr.title || `PR #${pr.number}`;
        const isAiFix =
          headBranch.startsWith("ai-fix/") ||
          title.toLowerCase().startsWith("[ai fix]");

        const [existing] = await this.db
          .select()
          .from(pullRequests)
          .where(
            and(
              eq(pullRequests.prNumber, pr.number),
              eq(pullRequests.repoFullName, targetFullName),
            ),
          )
          .limit(1);

        let savedPR: PullRequest | undefined;
        if (existing) {
          [savedPR] = await this.db
            .update(pullRequests)
            .set({
              title,
              body: pr.body || "",
              state: pr.state || "open",
              baseBranch,
              headBranch,
              baseSha: pr.base?.sha || "",
              headSha: pr.head?.sha || "",
              authorLogin: pr.user?.login || "user",
              htmlUrl:
                pr.html_url ||
                `https://github.com/${targetFullName}/pull/${pr.number}`,
            })
            .where(eq(pullRequests.id, existing.id))
            .returning();
        } else {
          [savedPR] = await this.db
            .insert(pullRequests)
            .values({
              repositoryId: targetRepoId || null,
              repoFullName: targetFullName,
              prNumber: pr.number,
              title,
              body: pr.body || "",
              state: pr.state || "open",
              status: isAiFix ? "skipped_ai_fix" : "pending",
              baseBranch,
              headBranch,
              baseSha: pr.base?.sha || "",
              headSha: pr.head?.sha || "",
              authorLogin: pr.user?.login || "user",
              htmlUrl:
                pr.html_url ||
                `https://github.com/${targetFullName}/pull/${pr.number}`,
            })
            .returning();
        }

        if (savedPR) syncedPRs.push(savedPR);
      }

      logger.info(
        `Synced ${syncedPRs.length} pull requests from GitHub for ${targetFullName}`,
      );
      return syncedPRs;
    } catch (err) {
      logger.error(`Error syncing PRs for ${targetFullName}`, {
        error: err instanceof Error ? err.message : String(err),
      });
      return [];
    }
  }

  /**
   * Fetches the set of ingested repository names from the AI Service.
   */
  async getIngestedRepoNames(): Promise<Set<string>> {
    try {
      const res = await this.fetchAIServiceFn("/api/repos");
      if (res.ok) {
        const data = (await res.json()) as { repos?: unknown };
        const list = Array.isArray(data.repos) ? data.repos : [];
        return new Set(
          list.map((r) => (typeof r === "string" ? r.trim() : String(r))),
        );
      }
    } catch (err) {
      logger.warn("Could not reach AI service for indexed repos", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return new Set<string>();
  }

  /**
   * Checks if a repository name or fullName is in the set of ingested repositories.
   */
  isRepoIngested(
    repoFullNameOrName: string,
    ingestedNames: Set<string>,
  ): boolean {
    if (!repoFullNameOrName || ingestedNames.size === 0) return false;
    const target = repoFullNameOrName.toLowerCase().trim();
    const shortName = target.includes("/") ? target.split("/")[1]! : target;

    for (const name of ingestedNames) {
      const n = name.toLowerCase().trim();
      const s = n.includes("/") ? n.split("/")[1]! : n;
      if (target === n || target === s || shortName === n || shortName === s) {
        return true;
      }
    }
    return false;
  }

  /**
   * Syncs pull requests for only ingested repositories for a user or system-wide.
   */
  async syncAllConnectedPullRequests(userId?: string): Promise<void> {
    try {
      const ingestedNames = await this.getIngestedRepoNames();
      if (ingestedNames.size === 0) {
        return;
      }

      let repos = userId
        ? await this.db
            .select()
            .from(connectedRepositories)
            .where(
              and(
                eq(connectedRepositories.userId, userId),
                eq(connectedRepositories.isActive, true),
              ),
            )
        : await this.db
            .select()
            .from(connectedRepositories)
            .where(eq(connectedRepositories.isActive, true));

      if (repos.length === 0 && userId) {
        repos = await this.db
          .select()
          .from(connectedRepositories)
          .where(eq(connectedRepositories.isActive, true));
      }

      const ingestedRepos = repos.filter(
        (r) =>
          this.isRepoIngested(r.fullName, ingestedNames) ||
          this.isRepoIngested(r.name, ingestedNames),
      );

      if (ingestedRepos.length === 0) {
        return;
      }

      const batchSize = 6;
      for (let i = 0; i < ingestedRepos.length; i += batchSize) {
        const batch = ingestedRepos.slice(i, i + batchSize);
        await Promise.allSettled(
          batch.map((repo) => this.syncPullRequestsForRepo(repo.fullName, repo.id)),
        );
      }
    } catch (err) {
      logger.error("Error in syncAllConnectedPullRequests", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

const defaultGitHubAppService = new GitHubAppService();

export default defaultGitHubAppService;

export const getInstallationAccessToken = (installationId: string) =>
  defaultGitHubAppService.getInstallationAccessToken(installationId);

export const getInstallationTokenForRepo = (owner: string, repo: string) =>
  defaultGitHubAppService.getInstallationTokenForRepo(owner, repo);

export const getOrCreateLocalInstallation = (userId: string, username: string) =>
  defaultGitHubAppService.getOrCreateLocalInstallation(userId, username);

export const getAppInstallationUrl = (state?: string) =>
  defaultGitHubAppService.getAppInstallationUrl(state);

export const syncUserInstallations = (
  userId: string,
  userGithubId?: string,
  username?: string,
) => defaultGitHubAppService.syncUserInstallations(userId, userGithubId, username);

export const syncInstallationRepositories = (
  installationId: string,
  userId: string,
) => defaultGitHubAppService.syncInstallationRepositories(installationId, userId);

export const syncPullRequestsForRepo = (
  repoFullName: string,
  repositoryId?: string,
) => defaultGitHubAppService.syncPullRequestsForRepo(repoFullName, repositoryId);

export const getIngestedRepoNames = () =>
  defaultGitHubAppService.getIngestedRepoNames();

export const isRepoIngested = (
  repoFullNameOrName: string,
  ingestedNames: Set<string>,
) => defaultGitHubAppService.isRepoIngested(repoFullNameOrName, ingestedNames);

export const syncAllConnectedPullRequests = (userId?: string) =>
  defaultGitHubAppService.syncAllConnectedPullRequests(userId);
