import { describe, expect, it } from "bun:test";
import { Hono } from "hono";
import type { MiddlewareHandler } from "hono";
import { StatusCodes } from "http-status-codes";
import type {
  ConnectedRepository,
  IndexJob,
  Organization,
  Project,
  User,
} from "@/db/schema";
import type { AuthContextVariables } from "@/middlewares/auth.middleware";
import { createErrorHandler } from "@/middlewares/error.middleware";
import { createProjectsRouter } from "@/modules/projects/projects.routes";
import {
  FULL_PIPELINE_STAGES,
  INCREMENTAL_PIPELINE_STAGES,
  ProjectsService,
  formatBuildWithStages,
} from "@/modules/projects/projects.service";
import { CircuitBreakerOpenError } from "@/utils/circuit-breaker";
import type {
  FetchAIServiceFn,
  ListPullRequestsForProjectFn,
  ProjectsDatabase,
} from "@/modules/projects/projects.types";

function makeUser(overrides: Partial<User> = {}): User {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    id: "user-1",
    githubId: "1001",
    username: "alice",
    email: "alice@example.com",
    avatarUrl: "https://avatars.githubusercontent.com/u/1001",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeOrganization(overrides: Partial<Organization> = {}): Organization {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    id: "org-1",
    name: "Acme Corp",
    slug: "acme-corp",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeProject(overrides: Partial<Project> = {}): Project {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    id: "proj-1",
    organizationId: "org-1",
    name: "Core Platform",
    slug: "core-platform",
    description: "Main platform repository",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeRepository(
  overrides: Partial<ConnectedRepository> = {},
): ConnectedRepository {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    id: "repo-1",
    userId: "user-1",
    projectId: "proj-1",
    installationId: "inst-1",
    githubRepoId: "99901",
    fullName: "acme/core-platform",
    name: "core-platform",
    defaultBranch: "main",
    htmlUrl: "https://github.com/acme/core-platform",
    isPrivate: true,
    isActive: true,
    rootDirectory: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeIndexJob(overrides: Partial<IndexJob> = {}): IndexJob {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    id: "build-1",
    projectId: "proj-1",
    repositoryId: "acme/core-platform",
    type: "INITIAL",
    baseCommitSha: null,
    targetCommitSha: "HEAD",
    branch: "main",
    status: "COMPLETED",
    progress: 100,
    stage: "VALIDATION",
    stats: { symbols_parsed: 42 },
    error: null,
    createdAt: now,
    startedAt: now,
    completedAt: now,
    ...overrides,
  };
}

interface MockProjectsDbState {
  selectQueue: unknown[][];
  insertedRows: Array<{ table: unknown; values: unknown }>;
  updatedRows: Array<{ table: unknown; values: unknown }>;
  deletedTables: unknown[];
  returningQueue: unknown[][];
}

function createMockProjectsDb(initial: Partial<MockProjectsDbState> = {}): {
  db: ProjectsDatabase;
  state: MockProjectsDbState;
} {
  const state: MockProjectsDbState = {
    selectQueue: [...(initial.selectQueue ?? [])],
    insertedRows: [...(initial.insertedRows ?? [])],
    updatedRows: [...(initial.updatedRows ?? [])],
    deletedTables: [...(initial.deletedTables ?? [])],
    returningQueue: [...(initial.returningQueue ?? [])],
  };

  const nextSelect = () => state.selectQueue.shift() ?? [];
  const nextReturning = () => state.returningQueue.shift() ?? [];

  const makeSelectChain = () => {
    const promise = Promise.resolve().then(() => nextSelect());
    const chain = {
      from: () => chain,
      innerJoin: () => chain,
      where: () => chain,
      orderBy: () => chain,
      limit: () => promise,
      then: promise.then.bind(promise),
      catch: promise.catch.bind(promise),
    };
    return chain;
  };

  const mockDb = {
    select: () => makeSelectChain(),
    insert: (table: unknown) => ({
      values: (values: unknown) => {
        state.insertedRows.push({ table, values });
        const promise = Promise.resolve().then(() => nextReturning());
        return {
          returning: () => promise,
          then: promise.then.bind(promise),
          catch: promise.catch.bind(promise),
        };
      },
    }),
    update: (table: unknown) => ({
      set: (values: unknown) => {
        state.updatedRows.push({ table, values });
        return {
          where: () => {
            const promise = Promise.resolve().then(() => nextReturning());
            return {
              returning: () => promise,
              then: promise.then.bind(promise),
              catch: promise.catch.bind(promise),
            };
          },
        };
      },
    }),
    delete: (table: unknown) => {
      state.deletedTables.push(table);
      return {
        where: () => Promise.resolve(),
      };
    },
  };

  return { db: mockDb as unknown as ProjectsDatabase, state };
}

function createTestApp(
  service: ProjectsService,
  user: User = makeUser(),
) {
  const app = new Hono();
  app.onError(createErrorHandler({ nodeEnv: "test" }));

  const fakeAuth: MiddlewareHandler<{ Variables: AuthContextVariables }> = async (
    c,
    next,
  ) => {
    c.set("user", user);
    await next();
  };

  app.route("/projects", createProjectsRouter(service, { authMiddleware: fakeAuth }));
  return app;
}

describe("Projects Module", () => {
  describe("Slice 1: Project Details, Update & Delete", () => {
    it("GET /projects/:projectIdOrSlug returns project details with formatted builds and 404 when inaccessible", async () => {
      const project = makeProject();
      const organization = makeOrganization();
      const repo = makeRepository();
      const job = makeIndexJob({ status: "RUNNING", stage: "AST_ANALYSIS" });

      const { db } = createMockProjectsDb({
        selectQueue: [
          [{ project, organization }],
          [repo],
          [job],
          [],
        ],
      });

      const app = createTestApp(new ProjectsService({ db }));

      const okRes = await app.request("/projects/core-platform");
      expect(okRes.status).toBe(StatusCodes.OK);
      const okBody = (await okRes.json()) as {
        success: boolean;
        data: {
          project: Project;
          organization: Organization;
          repositories: ConnectedRepository[];
          builds: Array<{ currentStage: string; stages: Array<{ key: string; status: string }> }>;
        };
      };
      expect(okBody.success).toBe(true);
      expect(okBody.data.project.slug).toBe("core-platform");
      expect(okBody.data.repositories).toHaveLength(1);
      expect(okBody.data.builds[0]?.currentStage).toBe("AST_ANALYSIS");
      expect(okBody.data.builds[0]?.stages.find((s) => s.key === "AST_ANALYSIS")?.status).toBe("RUNNING");

      const missingRes = await app.request("/projects/missing-project");
      expect(missingRes.status).toBe(StatusCodes.NOT_FOUND);
      const missingBody = (await missingRes.json()) as {
        success: boolean;
        error: { code: string };
      };
      expect(missingBody.success).toBe(false);
      expect(missingBody.error.code).toBe("NOT_FOUND");
    });

    it("PATCH /projects/:projectIdOrSlug updates project, enforces 409 on slug conflict and 422 on invalid payload", async () => {
      const project = makeProject();
      const organization = makeOrganization();
      const updated = makeProject({ name: "Core v2", slug: "core-v2" });

      const { db } = createMockProjectsDb({
        selectQueue: [
          [{ project, organization }],
          [],
          [{ project, organization }],
          [makeProject({ id: "proj-2", slug: "taken-slug" })],
        ],
        returningQueue: [[updated]],
      });

      const app = createTestApp(new ProjectsService({ db }));

      const okRes = await app.request("/projects/core-platform", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Core v2", slug: "Core v2" }),
      });
      expect(okRes.status).toBe(StatusCodes.OK);
      const okBody = (await okRes.json()) as {
        success: boolean;
        data: { project: Project };
      };
      expect(okBody.success).toBe(true);
      expect(okBody.data.project.slug).toBe("core-v2");

      const conflictRes = await app.request("/projects/core-platform", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug: "taken-slug" }),
      });
      expect(conflictRes.status).toBe(StatusCodes.CONFLICT);
      const conflictBody = (await conflictRes.json()) as {
        success: boolean;
        error: { code: string };
      };
      expect(conflictBody.error.code).toBe("CONFLICT");

      const invalidRes = await app.request("/projects/core-platform", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(invalidRes.status).toBe(StatusCodes.UNPROCESSABLE_ENTITY);
    });

    it("DELETE /projects/:projectIdOrSlug detaches repositories, deletes index jobs, and deletes project", async () => {
      const project = makeProject();
      const organization = makeOrganization();

      const { db, state } = createMockProjectsDb({
        selectQueue: [[{ project, organization }], []],
      });

      const app = createTestApp(new ProjectsService({ db }));

      const res = await app.request("/projects/core-platform", {
        method: "DELETE",
      });
      expect(res.status).toBe(StatusCodes.OK);
      const body = (await res.json()) as {
        success: boolean;
        message: string;
      };
      expect(body.success).toBe(true);
      expect(body.message).toBe("Project deleted successfully");
      expect(state.updatedRows).toHaveLength(1);
      expect(state.deletedTables).toHaveLength(2);

      const missingRes = await app.request("/projects/unknown", {
        method: "DELETE",
      });
      expect(missingRes.status).toBe(StatusCodes.NOT_FOUND);
    });
  });

  describe("Slice 2: Repository Attachment & Detachment", () => {
    it("POST /projects/:projectIdOrSlug/repositories attaches repo and enforces 422/404", async () => {
      const project = makeProject();
      const organization = makeOrganization();
      const repo = makeRepository({ rootDirectory: "packages/api" });

      const { db } = createMockProjectsDb({
        selectQueue: [
          [{ project, organization }],
          [repo],
          [{ project, organization }],
          [],
        ],
        returningQueue: [[repo]],
      });

      const app = createTestApp(new ProjectsService({ db }));

      const invalidRes = await app.request("/projects/core-platform/repositories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(invalidRes.status).toBe(StatusCodes.UNPROCESSABLE_ENTITY);

      const okRes = await app.request("/projects/core-platform/repositories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          repositoryId: "repo-1",
          rootDirectory: "packages/api",
        }),
      });
      expect(okRes.status).toBe(StatusCodes.OK);
      const okBody = (await okRes.json()) as {
        success: boolean;
        data: { repository: ConnectedRepository };
      };
      expect(okBody.success).toBe(true);
      expect(okBody.data.repository.id).toBe("repo-1");

      const notFoundRes = await app.request("/projects/core-platform/repositories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ repositoryId: "missing-repo" }),
      });
      expect(notFoundRes.status).toBe(StatusCodes.NOT_FOUND);
    });

    it("DELETE /projects/:projectIdOrSlug/repositories/:repoId detaches repo and returns 404 when missing", async () => {
      const project = makeProject();
      const organization = makeOrganization();
      const detached = makeRepository({ projectId: null });

      const { db, state } = createMockProjectsDb({
        selectQueue: [
          [{ project, organization }],
          [{ project, organization }],
        ],
        returningQueue: [[detached], []],
      });

      const app = createTestApp(new ProjectsService({ db }));

      const okRes = await app.request(
        "/projects/core-platform/repositories/repo-1",
        { method: "DELETE" },
      );
      expect(okRes.status).toBe(StatusCodes.OK);
      expect(state.deletedTables).toHaveLength(1);

      const missingRes = await app.request(
        "/projects/core-platform/repositories/missing",
        { method: "DELETE" },
      );
      expect(missingRes.status).toBe(StatusCodes.NOT_FOUND);
    });
  });

  describe("Slice 3: Project Builds & Start Build", () => {
    it("GET /projects/:projectIdOrSlug/builds returns formatted Index Jobs", async () => {
      const project = makeProject();
      const organization = makeOrganization();
      const job = makeIndexJob();

      const { db } = createMockProjectsDb({
        selectQueue: [[{ project, organization }], [job]],
      });

      const app = createTestApp(new ProjectsService({ db }));

      const res = await app.request("/projects/core-platform/builds");
      expect(res.status).toBe(StatusCodes.OK);
      const body = (await res.json()) as {
        success: boolean;
        data: { builds: Array<{ id: string; stages: unknown[] }> };
      };
      expect(body.success).toBe(true);
      expect(body.data.builds).toHaveLength(1);
      expect(body.data.builds[0]?.stages).toHaveLength(6);
    });

    it("formatBuildWithStages selects full vs incremental pipeline stages and handles degraded completion", () => {
      const fullFormatted = formatBuildWithStages(
        makeIndexJob({ type: "INITIAL", status: "RUNNING", stage: "GRAPH_INDEXING" }),
      );
      expect(fullFormatted.stages.map((s) => s.key)).toEqual(
        FULL_PIPELINE_STAGES.map((s) => s.key),
      );
      expect(fullFormatted.stages.find((s) => s.key === "AST_ANALYSIS")?.status).toBe("COMPLETED");
      expect(fullFormatted.stages.find((s) => s.key === "GRAPH_INDEXING")?.status).toBe("RUNNING");
      expect(fullFormatted.stages.find((s) => s.key === "VALIDATION")?.status).toBe("QUEUED");

      const incRunning = formatBuildWithStages(
        makeIndexJob({ type: "INCREMENTAL", status: "RUNNING", stage: "RECONCILIATION" }),
      );
      expect(incRunning.stages.map((s) => s.key)).toEqual(
        INCREMENTAL_PIPELINE_STAGES.map((s) => s.key),
      );
      expect(incRunning.currentStage).toBe("RECONCILIATION");
      expect(incRunning.stages.find((s) => s.key === "DIFF")?.status).toBe("COMPLETED");
      expect(incRunning.stages.find((s) => s.key === "AFFECTED_DISCOVERY")?.status).toBe("COMPLETED");
      expect(incRunning.stages.find((s) => s.key === "RECONCILIATION")?.status).toBe("RUNNING");
      expect(incRunning.stages.find((s) => s.key === "REWIRING")?.status).toBe("QUEUED");

      const incDegraded = formatBuildWithStages(
        makeIndexJob({ type: "INCREMENTAL", status: "COMPLETED", stage: "DEGRADED_VECTOR" }),
      );
      expect(incDegraded.currentStage).toBe("DEGRADED_VECTOR");
      expect(incDegraded.stages.every((s) => s.status === "COMPLETED")).toBe(true);
    });

    it("POST /projects/:projectIdOrSlug/builds validates input, returns 202, and triggers AI ingest", async () => {
      const project = makeProject();
      const organization = makeOrganization();
      const repo = makeRepository({ githubRepoId: "local:repo-1" });
      const createdJob = makeIndexJob({
        status: "RUNNING",
        stage: "SNAPSHOT",
        progress: 0,
      });

      const enqueuedJobs: Array<{ type: string; payload: unknown }> = [];
      const mockJobsService = {
        enqueue: async (type: string, payload: unknown) => {
          enqueuedJobs.push({ type, payload });
          return { id: "bg-job-1" } as never;
        },
      };

      const { db } = createMockProjectsDb({
        selectQueue: [
          [{ project, organization }],
          [repo],
          [{ project, organization }],
          [],
        ],
        returningQueue: [[createdJob]],
      });

      const app = createTestApp(
        new ProjectsService({ db, jobsService: mockJobsService }),
      );

      const invalidRes = await app.request("/projects/core-platform/builds", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(invalidRes.status).toBe(StatusCodes.UNPROCESSABLE_ENTITY);

      const okRes = await app.request("/projects/core-platform/builds", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ repositoryId: "repo-1", branch: "develop" }),
      });
      expect(okRes.status).toBe(StatusCodes.ACCEPTED);
      const okBody = (await okRes.json()) as {
        success: boolean;
        data: { build: { id: string; status: string; currentStage: string } };
      };
      expect(okBody.success).toBe(true);
      expect(okBody.data.build.status).toBe("RUNNING");
      expect(okBody.data.build.currentStage).toBe("SNAPSHOT");

      expect(enqueuedJobs).toEqual([
        {
          type: "INDEX_FULL",
          payload: {
            indexJobId: createdJob.id,
            connectedRepoId: repo.id,
            branch: "develop",
          },
        },
      ]);

      const missingRepoRes = await app.request("/projects/core-platform/builds", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ repositoryId: "missing-repo" }),
      });
      expect(missingRepoRes.status).toBe(StatusCodes.NOT_FOUND);
    });

    it("runIndexFullJob streams NDJSON stages into index_jobs and renews the job lease", async () => {
      const repo = makeRepository({ githubRepoId: "local:repo-1" });
      const { db, state } = createMockProjectsDb({
        selectQueue: [[repo]],
      });

      const ndjsonChunks = [
        JSON.stringify({ stage: "DISCOVERY", status: "RUNNING", stats: { files: 5 } }) + "\n",
        JSON.stringify({ stage: "AST_ANALYSIS", status: "RUNNING", stats: { symbols: 20 } }) + "\n",
        JSON.stringify({ stage: "COMPLETED", status: "COMPLETED", stats: { symbols: 20 } }) + "\n",
      ];

      const stream = new ReadableStream({
        start(controller) {
          for (const chunk of ndjsonChunks) {
            controller.enqueue(new TextEncoder().encode(chunk));
          }
          controller.close();
        },
      });

      const mockFetchAI: FetchAIServiceFn = async () =>
        new Response(stream, {
          status: 200,
          headers: { "Content-Type": "application/x-ndjson" },
        });

      let renewCalls = 0;
      const service = new ProjectsService({ db, fetchAIService: mockFetchAI });
      await service.runIndexFullJob(
        {
          indexJobId: "index-job-1",
          connectedRepoId: repo.id,
          branch: "main",
        },
        {
          renewLease: async () => {
            renewCalls += 1;
            return true;
          },
          signal: new AbortController().signal,
        },
      );

      expect(renewCalls).toBe(3);
      expect(state.updatedRows).toHaveLength(3);
      const lastUpdate = state.updatedRows[state.updatedRows.length - 1]!.values as Record<string, unknown>;
      expect(lastUpdate.stage).toBe("COMPLETED");
      expect(lastUpdate.status).toBe("COMPLETED");
    });

    it("runIndexFullJob throws when AI service returns an error so JobsWorker can retry", async () => {
      const repo = makeRepository({ githubRepoId: "local:repo-1" });
      const { db } = createMockProjectsDb({
        selectQueue: [[repo]],
      });

      const mockFetchAI: FetchAIServiceFn = async () =>
        new Response(JSON.stringify({ detail: "AI service overloaded" }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        });

      const service = new ProjectsService({ db, fetchAIService: mockFetchAI });

      await expect(
        service.runIndexFullJob(
          {
            indexJobId: "index-job-1",
            connectedRepoId: repo.id,
            branch: "main",
          },
          {
            renewLease: async () => true,
            signal: new AbortController().signal,
          },
        ),
      ).rejects.toThrow("AI service overloaded");
    });

    it("runIndexFullJob throws on NDJSON stream disconnect or FAILED event so JobsWorker can retry", async () => {
      const repo = makeRepository({ githubRepoId: "local:repo-1" });
      const { db, state } = createMockProjectsDb({
        selectQueue: [[repo], [repo]],
      });

      const disconnectStream = new ReadableStream({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              JSON.stringify({ stage: "DISCOVERY", status: "RUNNING" }) + "\n",
            ),
          );
          controller.close();
        },
      });

      const failedEventStream = new ReadableStream({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              JSON.stringify({
                stage: "AST_ANALYSIS",
                status: "FAILED",
                error: "Parser crashed",
              }) + "\n",
            ),
          );
          controller.close();
        },
      });

      let call = 0;
      const service = new ProjectsService({
        db,
        fetchAIService: async () => {
          call += 1;
          return new Response(call === 1 ? disconnectStream : failedEventStream, {
            status: 200,
            headers: { "Content-Type": "application/x-ndjson" },
          });
        },
      });

      const ctx = {
        renewLease: async () => true,
        signal: new AbortController().signal,
      };

      await expect(
        service.runIndexFullJob(
          { indexJobId: "index-job-2", connectedRepoId: repo.id, branch: "main" },
          ctx,
        ),
      ).rejects.toThrow("Indexing stream disconnected unexpectedly");

      await expect(
        service.runIndexFullJob(
          { indexJobId: "index-job-3", connectedRepoId: repo.id, branch: "main" },
          ctx,
        ),
      ).rejects.toThrow("Parser crashed");

      // Should NOT have marked index_jobs FAILED prematurely during retryable handler throws
      const failedUpdates = state.updatedRows.filter(
        (u) => (u.values as Record<string, unknown>).status === "FAILED",
      );
      expect(failedUpdates).toHaveLength(0);
    });
  });

  describe("Slice 4: Knowledge Map Graph States", () => {
    it("GET /projects/:projectIdOrSlug/graph returns NO_REPOSITORY when no repo is attached", async () => {
      const project = makeProject();
      const organization = makeOrganization();

      const { db } = createMockProjectsDb({
        selectQueue: [[{ project, organization }], []],
      });

      const app = createTestApp(new ProjectsService({ db }));
      const res = await app.request("/projects/core-platform/graph");

      expect(res.status).toBe(StatusCodes.OK);
      const body = (await res.json()) as {
        success: boolean;
        data: { status: string; nodes: unknown[]; edges: unknown[] };
      };
      expect(body.success).toBe(true);
      expect(body.data.status).toBe("NO_REPOSITORY");
      expect(body.data.nodes).toEqual([]);
      expect(body.data.edges).toEqual([]);
    });

    it("GET /projects/:projectIdOrSlug/graph returns NOT_INDEXED when no Index Job exists", async () => {
      const project = makeProject();
      const organization = makeOrganization();
      const repo = makeRepository();

      const { db } = createMockProjectsDb({
        selectQueue: [[{ project, organization }], [repo], []],
      });

      const app = createTestApp(new ProjectsService({ db }));
      const res = await app.request("/projects/core-platform/graph");

      expect(res.status).toBe(StatusCodes.OK);
      const body = (await res.json()) as {
        success: boolean;
        data: { status: string; repository: ConnectedRepository };
      };
      expect(body.data.status).toBe("NOT_INDEXED");
      expect(body.data.repository.id).toBe("repo-1");
    });

    it("GET /projects/:projectIdOrSlug/graph returns BUILDING when latest Index Job is RUNNING or QUEUED", async () => {
      const project = makeProject();
      const organization = makeOrganization();
      const repo = makeRepository();
      const runningJob = makeIndexJob({
        status: "RUNNING",
        stage: "GRAPH_INDEXING",
      });

      const { db } = createMockProjectsDb({
        selectQueue: [[{ project, organization }], [repo], [runningJob]],
      });

      const app = createTestApp(new ProjectsService({ db }));
      const res = await app.request("/projects/core-platform/graph");

      expect(res.status).toBe(StatusCodes.OK);
      const body = (await res.json()) as {
        success: boolean;
        data: { status: string; build: { currentStage: string } };
      };
      expect(body.data.status).toBe("BUILDING");
      expect(body.data.build.currentStage).toBe("GRAPH_INDEXING");
    });

    it("GET /projects/:projectIdOrSlug/graph returns FAILED when latest Index Job failed", async () => {
      const project = makeProject();
      const organization = makeOrganization();
      const repo = makeRepository();
      const failedJob = makeIndexJob({
        status: "FAILED",
        stage: "AST_ANALYSIS",
        error: "Syntax parse failure",
      });

      const { db } = createMockProjectsDb({
        selectQueue: [[{ project, organization }], [repo], [failedJob]],
      });

      const app = createTestApp(new ProjectsService({ db }));
      const res = await app.request("/projects/core-platform/graph");

      expect(res.status).toBe(StatusCodes.OK);
      const body = (await res.json()) as {
        success: boolean;
        data: { status: string; message: string };
      };
      expect(body.data.status).toBe("FAILED");
      expect(body.data.message).toContain("Syntax parse failure");
    });

    it("GET /projects/:projectIdOrSlug/graph returns READY with Knowledge Map nodes, edges, and stats", async () => {
      const project = makeProject();
      const organization = makeOrganization();
      const repo = makeRepository({ rootDirectory: "apps/api" });
      const completedJob = makeIndexJob({ status: "COMPLETED" });

      let capturedPath = "";
      const mockFetchAI: FetchAIServiceFn = async (path) => {
        capturedPath = path;
        return new Response(
          JSON.stringify({
            nodes: [{ id: "n1", name: "ProjectsService" }],
            edges: [{ source: "n1", target: "n2" }],
            communities: [{ id: "c1" }],
            total_nodes: 10,
            total_edges: 20,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      };

      const { db } = createMockProjectsDb({
        selectQueue: [[{ project, organization }], [repo], [completedJob]],
      });

      const app = createTestApp(
        new ProjectsService({ db, fetchAIService: mockFetchAI }),
      );
      const res = await app.request(
        "/projects/core-platform/graph?maxNodes=250&branch=main",
      );

      expect(res.status).toBe(StatusCodes.OK);
      expect(capturedPath).toContain("/api/graph/acme%2Fcore-platform");
      expect(capturedPath).toContain("max_nodes=250");
      expect(capturedPath).toContain("root_directory=apps%2Fapi");

      const body = (await res.json()) as {
        success: boolean;
        data: {
          status: string;
          nodes: unknown[];
          edges: unknown[];
          stats: { nodeCount: number; edgeCount: number; communityCount: number };
          totalNodes: number;
          totalEdges: number;
        };
      };
      expect(body.data.status).toBe("READY");
      expect(body.data.nodes).toHaveLength(1);
      expect(body.data.edges).toHaveLength(1);
      expect(body.data.stats).toEqual({
        nodeCount: 10,
        edgeCount: 20,
        communityCount: 1,
      });
      expect(body.data.totalNodes).toBe(10);
      expect(body.data.totalEdges).toBe(20);
    });

    it("GET /projects/:projectIdOrSlug/graph validates maxNodes query parameter", async () => {
      const { db } = createMockProjectsDb();
      const app = createTestApp(new ProjectsService({ db }));

      const res = await app.request("/projects/core-platform/graph?maxNodes=abc");
      expect(res.status).toBe(StatusCodes.UNPROCESSABLE_ENTITY);
    });

    it("GET /projects/:projectIdOrSlug/graph returns NOT_INDEXED only on 404 or empty graph", async () => {
      const project = makeProject();
      const organization = makeOrganization();
      const repo = makeRepository();
      const completedJob = makeIndexJob({ status: "COMPLETED" });

      const { db } = createMockProjectsDb({
        selectQueue: [
          [{ project, organization }],
          [repo],
          [completedJob],
          [{ project, organization }],
          [repo],
          [completedJob],
        ],
      });

      let call = 0;
      const mockFetchAI: FetchAIServiceFn = async () => {
        call += 1;
        if (call === 1) {
          return new Response(JSON.stringify({ detail: "Not found" }), {
            status: 404,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(
          JSON.stringify({ nodes: [], edges: [], communities: [] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      };

      const app = createTestApp(
        new ProjectsService({ db, fetchAIService: mockFetchAI }),
      );

      const res404 = await app.request("/projects/core-platform/graph");
      expect(res404.status).toBe(StatusCodes.OK);
      const body404 = (await res404.json()) as { data: { status: string } };
      expect(body404.data.status).toBe("NOT_INDEXED");

      const resEmpty = await app.request("/projects/core-platform/graph");
      expect(resEmpty.status).toBe(StatusCodes.OK);
      const bodyEmpty = (await resEmpty.json()) as { data: { status: string } };
      expect(bodyEmpty.data.status).toBe("NOT_INDEXED");
    });

    it("GET /projects/:projectIdOrSlug/graph surfaces 401, 403, 5xx, circuit breaker, and network errors instead of NOT_INDEXED", async () => {
      const project = makeProject();
      const organization = makeOrganization();
      const repo = makeRepository();
      const completedJob = makeIndexJob({ status: "COMPLETED" });

      const cases: Array<{
        name: string;
        impl: FetchAIServiceFn;
        expectedStatus: number;
      }> = [
        {
          name: "401",
          impl: async () =>
            new Response(JSON.stringify({ detail: "Invalid signature" }), {
              status: 401,
              headers: { "Content-Type": "application/json" },
            }),
          expectedStatus: StatusCodes.BAD_GATEWAY,
        },
        {
          name: "403",
          impl: async () =>
            new Response(JSON.stringify({ detail: "Forbidden" }), {
              status: 403,
              headers: { "Content-Type": "application/json" },
            }),
          expectedStatus: StatusCodes.BAD_GATEWAY,
        },
        {
          name: "500",
          impl: async () =>
            new Response(JSON.stringify({ detail: "Neo4j crashed" }), {
              status: 500,
              headers: { "Content-Type": "application/json" },
            }),
          expectedStatus: StatusCodes.BAD_GATEWAY,
        },
        {
          name: "503",
          impl: async () =>
            new Response(JSON.stringify({ detail: "Overloaded" }), {
              status: 503,
              headers: { "Content-Type": "application/json" },
            }),
          expectedStatus: StatusCodes.SERVICE_UNAVAILABLE,
        },
        {
          name: "circuit-breaker",
          impl: async () => {
            throw new CircuitBreakerOpenError("AI circuit breaker open");
          },
          expectedStatus: StatusCodes.SERVICE_UNAVAILABLE,
        },
        {
          name: "network-error",
          impl: async () => {
            throw new TypeError("fetch failed");
          },
          expectedStatus: StatusCodes.BAD_GATEWAY,
        },
      ];

      for (const testCase of cases) {
        const { db } = createMockProjectsDb({
          selectQueue: [[{ project, organization }], [repo], [completedJob]],
        });
        const app = createTestApp(
          new ProjectsService({ db, fetchAIService: testCase.impl }),
        );
        const res = await app.request("/projects/core-platform/graph");
        expect(res.status).toBe(testCase.expectedStatus);
        const body = (await res.json()) as {
          success: boolean;
          error: { message: string };
        };
        expect(body.success).toBe(false);
        expect(body.error.message).not.toContain("No graph records found in Neo4j");
        expect(body.error.message).not.toContain("Invalid signature");
        expect(body.error.message).not.toContain("Neo4j crashed");
        expect(body.error.message).not.toContain("fetch failed");
      }
    });
  });

  describe("Slice 5: Project Pull Requests", () => {
    it("GET /projects/:projectIdOrSlug/prs returns scoped pull requests", async () => {
      const { db } = createMockProjectsDb();
      const mockListPRs: ListPullRequestsForProjectFn = async () => [
        { id: "pr-1", title: "Harden projects module" } as never,
      ];

      const app = createTestApp(
        new ProjectsService({ db, listPullRequestsForProject: mockListPRs }),
      );
      const res = await app.request("/projects/core-platform/prs");

      expect(res.status).toBe(StatusCodes.OK);
      const body = (await res.json()) as {
        success: boolean;
        data: { pullRequests: Array<{ id: string }> };
      };
      expect(body.success).toBe(true);
      expect(body.data.pullRequests).toHaveLength(1);
      expect(body.data.pullRequests[0]?.id).toBe("pr-1");
    });
  });
});
