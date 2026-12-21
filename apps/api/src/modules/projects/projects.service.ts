import { and, desc, eq, or, sql } from "drizzle-orm";
import { StatusCodes } from "http-status-codes";
import { db } from "@/db";
import {
  connectedRepositories,
  githubInstallations,
  indexJobs,
  organizationMembers,
  organizations,
  projects,
  type ConnectedRepository,
  type IndexJob,
  type Project,
  type User,
} from "@/db/schema";
import {
  getInstallationAccessToken,
  getInstallationTokenForRepo,
} from "@/modules/github/github-app.service";
import {
  createLinkedAbortController,
  streamIndexJobNdjson,
} from "@/modules/jobs/index-stream";
import defaultJobsService from "@/modules/jobs/jobs.service";
import type {
  IndexFullPayload,
  JobHandlerContext,
} from "@/modules/jobs/jobs.types";
import { listPullRequestsForProject } from "@/modules/pr/pr.service";
import type {
  GraphQuery,
  UpdateProjectPayload,
} from "@/modules/projects/projects.schema";
import type {
  AIGraphPayload,
  AIIngestResultPayload,
  BuildStage,
  FetchAIServiceFn,
  FormattedBuild,
  GetInstallationAccessTokenFn,
  GetInstallationTokenForRepoFn,
  KnowledgeMapGraphResponse,
  ListPullRequestsForProjectFn,
  PipelineStageKey,
  PipelineStageStatus,
  ProjectAccessContext,
  ProjectDetails,
  ProjectsDatabase,
  ProjectsJobsQueue,
  ProjectsServiceDeps,
} from "@/modules/projects/projects.types";
import { generateSlug } from "@/modules/teams/teams.service";
import { fetchAIService } from "@/utils/ai-client";
import {
  AppError,
  ConflictError,
  ExternalServiceError,
  NotFoundError,
  ServiceUnavailableError,
} from "@/utils/app-error";
import { CircuitBreakerOpenError } from "@/utils/circuit-breaker";
import { logger } from "@/utils/logger";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Full Index Job pipeline stages in canonical order.
 */
export const FULL_PIPELINE_STAGES: ReadonlyArray<{
  key: PipelineStageKey;
  name: string;
}> = [
  { key: "SNAPSHOT", name: "Repository snapshot" },
  { key: "DISCOVERY", name: "File discovery" },
  { key: "AST_ANALYSIS", name: "Code analysis" },
  { key: "GRAPH_INDEXING", name: "Graph indexing" },
  { key: "SEMANTIC_INDEXING", name: "Semantic indexing" },
  { key: "VALIDATION", name: "Validation" },
];

/**
 * Incremental Index Job pipeline stages in canonical order.
 */
export const INCREMENTAL_PIPELINE_STAGES: ReadonlyArray<{
  key: PipelineStageKey;
  name: string;
}> = [
  { key: "DIFF", name: "Diff analysis" },
  { key: "AFFECTED_DISCOVERY", name: "Affected file discovery" },
  { key: "DELETIONS", name: "Deletions cleanup" },
  { key: "AST_ANALYSIS", name: "Code analysis" },
  { key: "RECONCILIATION", name: "Graph reconciliation" },
  { key: "RELATIONSHIPS", name: "Relationship resolution" },
  { key: "REWIRING", name: "Graph rewiring" },
  { key: "SEMANTIC_INDEXING", name: "Semantic indexing" },
  { key: "VALIDATION", name: "Validation" },
];

/**
 * Standard Index Job pipeline stages in canonical order.
 */
export const PIPELINE_STAGES: ReadonlyArray<{
  key: PipelineStageKey;
  name: string;
}> = FULL_PIPELINE_STAGES;

/**
 * Formats an Index Job with structured pipeline stages and honest metrics.
 */
export function formatBuildWithStages(job: IndexJob): FormattedBuild {
  const isIncremental = job.type === "INCREMENTAL";
  const pipelineStages = isIncremental
    ? INCREMENTAL_PIPELINE_STAGES
    : FULL_PIPELINE_STAGES;
  const fallbackStage: PipelineStageKey = isIncremental ? "DIFF" : "SNAPSHOT";
  const currentStage = job.stage || fallbackStage;
  const status = job.status;

  const currentIndex = pipelineStages.findIndex((s) => s.key === currentStage);

  const stages: BuildStage[] = pipelineStages.map((stageDef, idx) => {
    let stageStatus: PipelineStageStatus = "QUEUED";

    if (status === "COMPLETED") {
      stageStatus = "COMPLETED";
    } else if (status === "FAILED") {
      if (idx < currentIndex) stageStatus = "COMPLETED";
      else if (idx === currentIndex) stageStatus = "FAILED";
      else stageStatus = "QUEUED";
    } else if (status === "RUNNING") {
      if (idx < currentIndex) stageStatus = "COMPLETED";
      else if (idx === currentIndex) stageStatus = "RUNNING";
      else stageStatus = "QUEUED";
    }

    return {
      key: stageDef.key,
      name: stageDef.name,
      status: stageStatus,
    };
  });

  return {
    ...job,
    currentStage,
    stages,
  };
}

/**
 * Service encapsulating project CRUD, repository attachment, Index Job orchestration,
 * and Knowledge Map graph retrieval.
 */
export class ProjectsService {
  private readonly db: ProjectsDatabase;
  private readonly fetchAI: FetchAIServiceFn;
  private readonly resolveInstallationToken: GetInstallationAccessTokenFn;
  private readonly resolveRepoToken: GetInstallationTokenForRepoFn;
  private readonly listPRsForProject: ListPullRequestsForProjectFn;
  private readonly jobsService: ProjectsJobsQueue;

  constructor(deps: ProjectsServiceDeps = {}) {
    this.db = deps.db ?? db;
    this.fetchAI = deps.fetchAIService ?? fetchAIService;
    this.resolveInstallationToken =
      deps.getInstallationAccessToken ?? getInstallationAccessToken;
    this.resolveRepoToken =
      deps.getInstallationTokenForRepo ?? getInstallationTokenForRepo;
    this.listPRsForProject =
      deps.listPullRequestsForProject ?? listPullRequestsForProject;
    this.jobsService = deps.jobsService ?? defaultJobsService;
  }

  /**
   * Verifies that the user has membership in the project's organization.
   */
  async getProjectForUser(
    user: User,
    projectIdOrSlug: string,
  ): Promise<ProjectAccessContext | null> {
    const isUuid = UUID_REGEX.test(projectIdOrSlug);
    const projectCondition = isUuid
      ? or(eq(projects.id, projectIdOrSlug), eq(projects.slug, projectIdOrSlug))
      : eq(projects.slug, projectIdOrSlug);

    const [row] = await this.db
      .select({
        project: projects,
        organization: organizations,
      })
      .from(projects)
      .innerJoin(
        organizations,
        sql`${projects.organizationId}::text = ${organizations.id}::text`,
      )
      .innerJoin(
        organizationMembers,
        and(
          eq(organizationMembers.organizationId, organizations.id),
          eq(organizationMembers.userId, user.id),
        ),
      )
      .where(projectCondition)
      .limit(1);

    return row ?? null;
  }

  private async requireProjectForUser(
    user: User,
    projectIdOrSlug: string,
  ): Promise<ProjectAccessContext> {
    const result = await this.getProjectForUser(user, projectIdOrSlug);
    if (!result) {
      throw new NotFoundError("Project not found or access denied");
    }
    return result;
  }

  /**
   * Fetches project details including connected repositories and recent Index Jobs.
   */
  async getProjectDetails(
    user: User,
    projectIdOrSlug: string,
  ): Promise<ProjectDetails> {
    const { project, organization } = await this.requireProjectForUser(
      user,
      projectIdOrSlug,
    );

    const repositories = await this.db
      .select()
      .from(connectedRepositories)
      .where(
        and(
          eq(connectedRepositories.projectId, project.id),
          eq(connectedRepositories.isActive, true),
        ),
      )
      .orderBy(desc(connectedRepositories.createdAt));

    const builds = await this.db
      .select()
      .from(indexJobs)
      .where(eq(indexJobs.projectId, project.id))
      .orderBy(desc(indexJobs.createdAt))
      .limit(20);

    return {
      project,
      organization,
      repositories,
      builds: builds.map(formatBuildWithStages),
    };
  }

  /**
   * Updates a project's name, description, and/or slug.
   */
  async updateProject(
    user: User,
    projectIdOrSlug: string,
    updates: UpdateProjectPayload,
  ): Promise<Project> {
    const { project } = await this.requireProjectForUser(user, projectIdOrSlug);

    const setValues: Partial<typeof projects.$inferInsert> = {};

    if (updates.name !== undefined && updates.name.trim()) {
      setValues.name = updates.name.trim();
    }

    if (updates.description !== undefined) {
      setValues.description = updates.description.trim();
    }

    if (updates.slug !== undefined && updates.slug.trim()) {
      const nextSlug = generateSlug(updates.slug);
      if (nextSlug !== project.slug) {
        const [existing] = await this.db
          .select()
          .from(projects)
          .where(eq(projects.slug, nextSlug))
          .limit(1);

        if (existing) {
          throw new ConflictError(`Project slug "${nextSlug}" is already taken`);
        }
        setValues.slug = nextSlug;
      }
    }

    if (Object.keys(setValues).length === 0) {
      return project;
    }

    const [updated] = await this.db
      .update(projects)
      .set(setValues)
      .where(eq(projects.id, project.id))
      .returning();

    if (!updated) {
      throw new AppError("Failed to update project", {
        statusCode: StatusCodes.INTERNAL_SERVER_ERROR,
        code: "PROJECT_UPDATE_FAILED",
        isOperational: false,
      });
    }

    return updated;
  }

  /**
   * Deletes a project, disassociating repositories and deleting Index Jobs.
   */
  async deleteProject(user: User, projectIdOrSlug: string): Promise<void> {
    const { project } = await this.requireProjectForUser(user, projectIdOrSlug);

    await this.db
      .update(connectedRepositories)
      .set({ projectId: null })
      .where(eq(connectedRepositories.projectId, project.id));

    await this.db.delete(indexJobs).where(eq(indexJobs.projectId, project.id));
    await this.db.delete(projects).where(eq(projects.id, project.id));
  }

  /**
   * Attaches an existing connected repository to a project.
   */
  async attachRepositoryToProject(
    user: User,
    projectIdOrSlug: string,
    repositoryId: string,
    rootDirectory?: string | null,
  ): Promise<ConnectedRepository> {
    const { project } = await this.requireProjectForUser(user, projectIdOrSlug);

    const [repo] = await this.db
      .select()
      .from(connectedRepositories)
      .where(
        and(
          eq(connectedRepositories.id, repositoryId),
          eq(connectedRepositories.userId, user.id),
        ),
      )
      .limit(1);

    if (!repo) {
      throw new NotFoundError("Repository not found or access denied");
    }

    const [updated] = await this.db
      .update(connectedRepositories)
      .set({
        projectId: project.id,
        isActive: true,
        rootDirectory: rootDirectory?.trim() || null,
      })
      .where(eq(connectedRepositories.id, repositoryId))
      .returning();

    if (!updated) {
      throw new NotFoundError("Repository not found or access denied");
    }

    return updated;
  }

  /**
   * Detaches a repository from a project and removes its associated Index Jobs.
   */
  async detachRepositoryFromProject(
    user: User,
    projectIdOrSlug: string,
    repositoryId: string,
  ): Promise<void> {
    const { project } = await this.requireProjectForUser(user, projectIdOrSlug);

    const [updated] = await this.db
      .update(connectedRepositories)
      .set({ projectId: null })
      .where(
        and(
          eq(connectedRepositories.id, repositoryId),
          eq(connectedRepositories.projectId, project.id),
          eq(connectedRepositories.userId, user.id),
        ),
      )
      .returning();

    if (!updated) {
      throw new NotFoundError("Repository not found or access denied");
    }

    await this.db
      .delete(indexJobs)
      .where(
        and(
          eq(indexJobs.projectId, project.id),
          or(
            eq(indexJobs.repositoryId, updated.fullName),
            eq(indexJobs.repositoryId, repositoryId),
          ),
        ),
      );
  }

  /**
   * Returns all Index Jobs for a project.
   */
  async listProjectBuilds(
    user: User,
    projectIdOrSlug: string,
  ): Promise<FormattedBuild[]> {
    const { project } = await this.requireProjectForUser(user, projectIdOrSlug);

    const builds = await this.db
      .select()
      .from(indexJobs)
      .where(eq(indexJobs.projectId, project.id))
      .orderBy(desc(indexJobs.createdAt));

    return builds.map(formatBuildWithStages);
  }

  /**
   * Triggers a durable background Indexing job for a project repository.
   * Returns the created Index Job immediately without blocking.
   */
  async startProjectBuild(
    user: User,
    projectIdOrSlug: string,
    repositoryId: string,
    branch?: string,
  ): Promise<FormattedBuild> {
    const { project } = await this.requireProjectForUser(user, projectIdOrSlug);

    const isUuid = UUID_REGEX.test(repositoryId);
    const repoCondition = isUuid
      ? and(
          eq(connectedRepositories.id, repositoryId),
          eq(connectedRepositories.projectId, project.id),
          eq(connectedRepositories.userId, user.id),
        )
      : and(
          or(
            eq(connectedRepositories.fullName, repositoryId),
            eq(connectedRepositories.name, repositoryId),
          ),
          eq(connectedRepositories.projectId, project.id),
          eq(connectedRepositories.userId, user.id),
        );

    const [repo] = await this.db
      .select()
      .from(connectedRepositories)
      .where(repoCondition)
      .limit(1);

    if (!repo) {
      throw new NotFoundError("Repository not found in project or access denied");
    }

    const targetBranch = branch || repo.defaultBranch || "main";

    const [job] = await this.db
      .insert(indexJobs)
      .values({
        projectId: project.id,
        repositoryId: repo.fullName,
        targetCommitSha: "HEAD",
        branch: targetBranch,
        status: "RUNNING",
        stage: "SNAPSHOT",
        progress: 0,
        startedAt: new Date(),
      })
      .returning();

    if (!job) {
      throw new AppError("Failed to create index job", {
        statusCode: StatusCodes.INTERNAL_SERVER_ERROR,
        code: "INDEX_JOB_CREATE_FAILED",
        isOperational: false,
      });
    }

    await this.jobsService.enqueue("INDEX_FULL", {
      indexJobId: job.id,
      connectedRepoId: repo.id,
      branch: targetBranch,
    });

    return formatBuildWithStages(job);
  }

  /**
   * Retrieves the Knowledge Map graph state and Neo4j nodes/edges for a project's repository.
   */
  async getProjectGraph(
    user: User,
    projectIdOrSlug: string,
    query: Partial<GraphQuery> = {},
  ): Promise<KnowledgeMapGraphResponse> {
    const { project } = await this.requireProjectForUser(user, projectIdOrSlug);

    const maxNodes = query.maxNodes ?? 400;
    const repoCondition = query.repoId
      ? and(
          eq(connectedRepositories.id, query.repoId),
          eq(connectedRepositories.projectId, project.id),
        )
      : and(
          eq(connectedRepositories.projectId, project.id),
          eq(connectedRepositories.isActive, true),
        );

    const [targetRepo] = await this.db
      .select()
      .from(connectedRepositories)
      .where(repoCondition)
      .limit(1);

    if (!targetRepo) {
      return {
        status: "NO_REPOSITORY",
        message: "No connected repositories in this project yet.",
        nodes: [],
        edges: [],
      };
    }

    const branch = query.branch || targetRepo.defaultBranch || "main";

    const [latestBuild] = await this.db
      .select()
      .from(indexJobs)
      .where(
        and(
          eq(indexJobs.projectId, project.id),
          eq(indexJobs.repositoryId, targetRepo.fullName),
        ),
      )
      .orderBy(desc(indexJobs.createdAt))
      .limit(1);

    if (!latestBuild) {
      return this.notIndexedGraphResponse(
        targetRepo,
        "Your project isn't indexed yet.",
      );
    }

    if (latestBuild.status === "RUNNING" || latestBuild.status === "QUEUED") {
      return {
        status: "BUILDING",
        build: formatBuildWithStages(latestBuild),
        repository: targetRepo,
        message: "Your project intelligence is being prepared.",
        nodes: [],
        edges: [],
      };
    }

    if (latestBuild.status === "FAILED") {
      return {
        status: "FAILED",
        build: formatBuildWithStages(latestBuild),
        repository: targetRepo,
        message: `Intelligence couldn't be built: ${latestBuild.error || "Build failed"}`,
        nodes: [],
        edges: [],
      };
    }

    const repoKey = encodeURIComponent(targetRepo.fullName);
    const effectiveProjectId = targetRepo.projectId || project.id;
    let graphQueryPath = `/api/graph/${repoKey}?branch=${encodeURIComponent(branch)}&max_nodes=${maxNodes}&project_id=${encodeURIComponent(effectiveProjectId)}`;
    if (targetRepo.rootDirectory && targetRepo.rootDirectory.trim()) {
      graphQueryPath += `&root_directory=${encodeURIComponent(targetRepo.rootDirectory.trim())}`;
    }

    try {
      const res = await this.fetchAI(graphQueryPath);

      if (res.status === StatusCodes.NOT_FOUND) {
        return this.notIndexedGraphResponse(
          targetRepo,
          "No graph records found in Neo4j for this repository.",
          latestBuild,
        );
      }

      if (!res.ok) {
        const errorBody = (await res.json().catch(() => null)) as
          | Record<string, unknown>
          | null;
        const upstreamDetail =
          (typeof errorBody?.detail === "string" && errorBody.detail.trim()) ||
          (typeof errorBody?.error === "string" && errorBody.error.trim()) ||
          (typeof errorBody?.message === "string" && errorBody.message.trim()) ||
          "";
        const message =
          res.status === StatusCodes.SERVICE_UNAVAILABLE
            ? "Intelligence service is temporarily unavailable."
            : "Failed to retrieve knowledge graph from intelligence service.";

        logger.error("AI Service graph endpoint returned non-OK status", {
          status: res.status,
          repository: targetRepo.fullName,
          detail: upstreamDetail || undefined,
        });

        const details = { upstreamStatus: res.status };
        if (res.status === StatusCodes.SERVICE_UNAVAILABLE) {
          throw new ServiceUnavailableError(message, details);
        }
        throw new ExternalServiceError(message, details);
      }

      const data = (await res.json()) as AIGraphPayload;
      const nodes = data.nodes ?? [];
      const edges = data.edges ?? [];
      const communities = data.communities ?? [];

      if (nodes.length === 0 && edges.length === 0) {
        return this.notIndexedGraphResponse(
          targetRepo,
          "No graph records found in Neo4j for this repository.",
          latestBuild,
        );
      }

      return {
        status: "READY",
        repository: targetRepo,
        build: formatBuildWithStages(latestBuild),
        nodes,
        edges,
        communities,
        stats: {
          nodeCount: data.stats?.nodeCount ?? data.total_nodes ?? nodes.length,
          edgeCount: data.stats?.edgeCount ?? data.total_edges ?? edges.length,
          communityCount: data.stats?.communityCount ?? communities.length,
        },
        totalNodes: data.total_nodes ?? nodes.length,
        totalEdges: data.total_edges ?? edges.length,
      };
    } catch (err) {
      if (err instanceof AppError) {
        throw err;
      }
      if (err instanceof CircuitBreakerOpenError) {
        logger.warn("AI Service circuit breaker open for graph endpoint", {
          repository: targetRepo.fullName,
          error: err.message,
        });
        throw new ServiceUnavailableError(err.message);
      }
      const errMessage = err instanceof Error ? err.message : String(err);
      logger.error("Could not reach AI Service graph endpoint", {
        repository: targetRepo.fullName,
        error: errMessage,
      });
      throw new ExternalServiceError(
        "Could not retrieve knowledge graph from intelligence service.",
      );
    }
  }

  private notIndexedGraphResponse(
    repository: ConnectedRepository,
    message: string,
    latestBuild?: IndexJob,
  ): KnowledgeMapGraphResponse {
    return {
      status: "NOT_INDEXED",
      repository,
      ...(latestBuild ? { build: formatBuildWithStages(latestBuild) } : {}),
      message,
      nodes: [],
      edges: [],
    };
  }

  /**
   * Lists pull requests scoped to repositories attached to this project.
   */
  async listProjectPullRequests(
    user: User,
    projectIdOrSlug: string,
    repoFullName?: string,
  ) {
    return this.listPRsForProject(user, projectIdOrSlug, repoFullName);
  }

  private async resolveGitHubToken(
    repo: ConnectedRepository,
  ): Promise<string | undefined> {
    let token: string | undefined;
    const isLocal = repo.githubRepoId.startsWith("local:");

    if (repo.installationId && !isLocal) {
      try {
        const [inst] = await this.db
          .select()
          .from(githubInstallations)
          .where(eq(githubInstallations.id, repo.installationId))
          .limit(1);

        if (inst?.installationId) {
          token = await this.resolveInstallationToken(inst.installationId);
        }
      } catch (err) {
        logger.warn("Could not get installation access token for build", {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (!token && repo.fullName.includes("/") && !isLocal) {
      const [owner, name] = repo.fullName.split("/");
      if (owner && name) {
        try {
          const resolved = await this.resolveRepoToken(owner, name);
          if (resolved) token = resolved;
        } catch (err) {
          logger.warn("Fallback getInstallationTokenForRepo failed for build", {
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    return token;
  }

  /**
   * Durable job handler for `INDEX_FULL`: resolves the connected repository
   * and executes full Knowledge Map indexing with lease renewal.
   */
  async runIndexFullJob(
    payload: IndexFullPayload,
    ctx: JobHandlerContext,
  ): Promise<void> {
    const [repo] = await this.db
      .select()
      .from(connectedRepositories)
      .where(eq(connectedRepositories.id, payload.connectedRepoId))
      .limit(1);

    if (!repo) {
      throw new Error(
        `Connected repository ${payload.connectedRepoId} not found`,
      );
    }

    await this.executeBackgroundBuild(
      payload.indexJobId,
      repo,
      payload.branch,
      ctx,
    );
  }

  private async executeBackgroundBuild(
    jobId: string,
    repo: ConnectedRepository,
    branch: string,
    ctx?: JobHandlerContext,
  ): Promise<void> {
    const token = await this.resolveGitHubToken(repo);
    const cleanRootDir = repo.rootDirectory?.trim() || undefined;
    const isLocal = repo.githubRepoId.startsWith("local:");

    const payload = isLocal
      ? {
          repo_id: repo.name,
          repo_dir: repo.fullName,
          branch,
          project_id: repo.projectId || "default",
          team_id: repo.userId,
          root_directory: cleanRootDir,
        }
      : {
          repo_id: repo.fullName,
          full_name: repo.fullName,
          access_token: token,
          branch,
          project_id: repo.projectId || "default",
          team_id: repo.userId,
          root_directory: cleanRootDir,
        };

    const { controller, cleanup } = createLinkedAbortController(
      10 * 60 * 1000,
      ctx?.signal,
    );

    try {
      const res = await this.fetchAI(
        "/api/ingest",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: controller.signal,
        },
        { useCircuitBreaker: false },
      );

      if (!res.ok) {
        const errData = (await res
          .json()
          .catch(() => ({}))) as AIIngestResultPayload;
        const errorMsg =
          errData.detail ||
          errData.error ||
          `AI service returned status ${res.status}`;
        if (ctx) {
          throw new Error(errorMsg);
        }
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
        await streamIndexJobNdjson({
          db: this.db,
          indexJobId: jobId,
          body: res.body,
          disconnectMessage:
            "Indexing stream disconnected unexpectedly before completion",
          ctx,
          repository: {
            repositoryId: repo.fullName,
            branch,
            commitSha: "HEAD",
            projectId: repo.projectId || "default",
          },
        });
      } else {
        const data = (await res.json()) as AIIngestResultPayload;
        await this.db
          .update(indexJobs)
          .set({
            status: "COMPLETED",
            stage: "COMPLETED",
            progress: 100,
            stats: {
              symbols_parsed: data.symbols_parsed,
              files_parsed: data.files_parsed,
              packages: data.packages,
              edges_count: data.edges_count,
              duration_seconds: data.duration_seconds,
            },
            completedAt: new Date(),
          })
          .where(eq(indexJobs.id, jobId));
      }
    } catch (err) {
      logger.error(`Build execution error for job ${jobId}`, {
        error: err instanceof Error ? err.message : String(err),
      });
      const isAbort = err instanceof Error && err.name === "AbortError";
      const errorMsg = isAbort
        ? "Indexing build timed out after 10 minutes"
        : err instanceof Error
          ? err.message
          : "Failed to complete indexing build";

      if (ctx) {
        throw err instanceof Error ? err : new Error(errorMsg);
      }

      await this.db
        .update(indexJobs)
        .set({
          status: "FAILED",
          error: errorMsg,
          completedAt: new Date(),
        })
        .where(eq(indexJobs.id, jobId));
    } finally {
      cleanup();
    }
  }
}

const projectsService = new ProjectsService();

export function getProjectForUser(
  user: User,
  projectIdOrSlug: string,
): Promise<ProjectAccessContext | null> {
  return projectsService.getProjectForUser(user, projectIdOrSlug);
}

export default projectsService;
