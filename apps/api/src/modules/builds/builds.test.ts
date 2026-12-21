import { describe, expect, it } from "bun:test";
import { Hono } from "hono";
import type { MiddlewareHandler } from "hono";
import { StatusCodes } from "http-status-codes";
import type { IndexJob, Project, User } from "@/db/schema";
import type { AuthContextVariables } from "@/middlewares/auth.middleware";
import { createErrorHandler } from "@/middlewares/error.middleware";
import { createBuildsRouter } from "@/modules/builds/builds.routes";
import { BuildsService } from "@/modules/builds/builds.service";
import type { BuildsDatabase } from "@/modules/builds/builds.types";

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

function makeProject(overrides: Partial<Project> = {}): Project {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    id: "proj-1",
    organizationId: "org-1",
    name: "Core Platform",
    slug: "core-platform",
    description: "Main repo",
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
    repositoryId: "repo-1",
    type: "INITIAL",
    baseCommitSha: null,
    targetCommitSha: "abc123def456",
    branch: "main",
    status: "RUNNING",
    progress: 40,
    stage: "AST_ANALYSIS",
    stats: { filesProcessed: 12 },
    error: null,
    createdAt: now,
    startedAt: now,
    completedAt: null,
    ...overrides,
  };
}

interface MockBuildsDbState {
  selectQueue: unknown[][];
  updatedRows: Array<{ table: unknown; values: unknown }>;
  deletedTables: unknown[];
  returningQueue: unknown[][];
}

function createMockBuildsDb(
  initial: Partial<MockBuildsDbState> = {},
): { db: BuildsDatabase; state: MockBuildsDbState } {
  const state: MockBuildsDbState = {
    selectQueue: [...(initial.selectQueue ?? [])],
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
      limit: () => promise,
      then: promise.then.bind(promise),
      catch: promise.catch.bind(promise),
    };
    return chain;
  };

  const mockDb = {
    select: () => makeSelectChain(),
    update: (table: unknown) => ({
      set: (values: unknown) => {
        state.updatedRows.push({ table, values });
        return {
          where: () => {
            const result = Promise.resolve(undefined);
            return {
              returning: async () => nextReturning(),
              then: result.then.bind(result),
              catch: result.catch.bind(result),
            };
          },
        };
      },
    }),
    delete: (table: unknown) => ({
      where: async () => {
        state.deletedTables.push(table);
      },
    }),
  };

  return {
    db: mockDb as unknown as BuildsDatabase,
    state,
  };
}

function createTestApp(
  db: BuildsDatabase,
  user: User = makeUser(),
  extraDeps: { abortIndexJob?: (indexJobId: string, reason?: unknown) => boolean } = {},
) {
  const service = new BuildsService({ db, ...extraDeps });
  const fakeAuth: MiddlewareHandler<{ Variables: AuthContextVariables }> = async (
    c,
    next,
  ) => {
    c.set("user", user);
    await next();
  };

  const app = new Hono();
  app.onError(createErrorHandler({ nodeEnv: "test" }));
  app.route("/builds", createBuildsRouter(service, { authMiddleware: fakeAuth }));
  return app;
}

describe("Builds Module", () => {
  describe("Slice 1: Get Build & RBAC", () => {
    it("GET /builds/:buildId returns formatted build when user is in project organization", async () => {
      const job = makeIndexJob();
      const proj = makeProject();
      const { db } = createMockBuildsDb({
        selectQueue: [[job], [{ projects: proj }]],
      });
      const app = createTestApp(db);

      const res = await app.request("/builds/build-1");
      expect(res.status).toBe(StatusCodes.OK);

      const body = (await res.json()) as {
        success: boolean;
        data: {
          build: {
            id: string;
            currentStage: string;
            stages: Array<{ key: string; status: string }>;
          };
        };
      };

      expect(body.success).toBe(true);
      expect(body.data.build.id).toBe("build-1");
      expect(body.data.build.currentStage).toBe("AST_ANALYSIS");
      expect(body.data.build.stages).toHaveLength(6);
      expect(
        body.data.build.stages.find((s) => s.key === "AST_ANALYSIS")?.status,
      ).toBe("RUNNING");
    });

    it("GET /builds/:buildId returns 404 NotFoundError when build does not exist", async () => {
      const { db } = createMockBuildsDb({
        selectQueue: [[]],
      });
      const app = createTestApp(db);

      const res = await app.request("/builds/missing-build");
      expect(res.status).toBe(StatusCodes.NOT_FOUND);

      const body = (await res.json()) as {
        success: boolean;
        error: { code: string; message: string };
      };

      expect(body.success).toBe(false);
      expect(body.error.code).toBe("NOT_FOUND");
    });

    it("GET /builds/:buildId returns 403 ForbiddenError when caller is not a member of project organization", async () => {
      const job = makeIndexJob();
      const { db } = createMockBuildsDb({
        selectQueue: [[job], []],
      });
      const app = createTestApp(db);

      const res = await app.request("/builds/build-1");
      expect(res.status).toBe(StatusCodes.FORBIDDEN);

      const body = (await res.json()) as {
        success: boolean;
        error: { code: string; message: string };
      };

      expect(body.success).toBe(false);
      expect(body.error.code).toBe("FORBIDDEN");
    });
  });

  describe("Slice 2: Cancel Build", () => {
    it("POST /builds/:buildId/cancel marks build as FAILED with cancellation error and returns formatted build", async () => {
      const job = makeIndexJob({ status: "RUNNING" });
      const proj = makeProject();
      const cancelledJob = makeIndexJob({
        status: "FAILED",
        error: "Build cancelled by user",
        completedAt: new Date("2026-01-01T00:05:00.000Z"),
      });

      const { db, state } = createMockBuildsDb({
        selectQueue: [[job], [{ projects: proj }]],
        returningQueue: [[cancelledJob]],
      });
      const app = createTestApp(db);

      const res = await app.request("/builds/build-1/cancel", {
        method: "POST",
      });
      expect(res.status).toBe(StatusCodes.OK);

      const body = (await res.json()) as {
        success: boolean;
        data: {
          build: { id: string; status: string; error: string | null };
        };
      };

      expect(body.success).toBe(true);
      expect(body.data.build.id).toBe("build-1");
      expect(body.data.build.status).toBe("FAILED");
      expect(body.data.build.error).toBe("Build cancelled by user");

      expect(state.updatedRows).toHaveLength(2);
      const updateValues = state.updatedRows[0]?.values as {
        status: string;
        error: string;
        completedAt: Date;
      };
      expect(updateValues.status).toBe("FAILED");
      expect(updateValues.error).toBe("Build cancelled by user");
      expect(updateValues.completedAt).toBeInstanceOf(Date);
      const bgUpdateValues = state.updatedRows[1]?.values as {
        status: string;
        lastError: string;
        lockedBy: null;
        leaseExpiresAt: null;
      };
      expect(bgUpdateValues.status).toBe("FAILED");
      expect(bgUpdateValues.lastError).toBe("Build cancelled by user");
      expect(bgUpdateValues.lockedBy).toBeNull();
      expect(bgUpdateValues.leaseExpiresAt).toBeNull();
    });

    it("POST /builds/:buildId/cancel returns 403 ForbiddenError when caller is unauthorized", async () => {
      const job = makeIndexJob();
      const { db } = createMockBuildsDb({
        selectQueue: [[job], []],
      });
      const app = createTestApp(db);

      const res = await app.request("/builds/build-1/cancel", {
        method: "POST",
      });
      expect(res.status).toBe(StatusCodes.FORBIDDEN);
    });

    it("POST /builds/:buildId/cancel returns 404 NotFoundError when build is missing", async () => {
      const { db } = createMockBuildsDb({
        selectQueue: [[]],
      });
      const app = createTestApp(db);

      const res = await app.request("/builds/missing/cancel", {
        method: "POST",
      });
      expect(res.status).toBe(StatusCodes.NOT_FOUND);
    });

    it("POST /builds/:buildId/cancel triggers cooperative abort for the build's indexJobId", async () => {
      const job = makeIndexJob({ id: "build-abort-1", status: "RUNNING" });
      const proj = makeProject();
      const cancelledJob = makeIndexJob({
        id: "build-abort-1",
        status: "FAILED",
        error: "Build cancelled by user",
        completedAt: new Date("2026-01-01T00:05:00.000Z"),
      });

      const abortedCalls: Array<{ indexJobId: string; reason: unknown }> = [];
      const { db } = createMockBuildsDb({
        selectQueue: [[job], [{ projects: proj }]],
        returningQueue: [[cancelledJob]],
      });
      const app = createTestApp(db, makeUser(), {
        abortIndexJob: (indexJobId, reason) => {
          abortedCalls.push({ indexJobId, reason });
          return true;
        },
      });

      const res = await app.request("/builds/build-abort-1/cancel", {
        method: "POST",
      });
      expect(res.status).toBe(StatusCodes.OK);
      expect(abortedCalls).toEqual([
        { indexJobId: "build-abort-1", reason: "Build cancelled by user" },
      ]);
    });
  });

  describe("Slice 3: Patch Build & Validation", () => {
    it("PATCH /builds/:buildId updates valid status, stage, and error fields", async () => {
      const job = makeIndexJob({ status: "RUNNING", stage: "AST_ANALYSIS" });
      const proj = makeProject();
      const updatedJob = makeIndexJob({
        status: "COMPLETED",
        stage: "VALIDATION",
        error: null,
      });

      const { db, state } = createMockBuildsDb({
        selectQueue: [[job], [{ projects: proj }]],
        returningQueue: [[updatedJob]],
      });
      const app = createTestApp(db);

      const res = await app.request("/builds/build-1", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: "COMPLETED",
          stage: "VALIDATION",
          error: null,
        }),
      });
      expect(res.status).toBe(StatusCodes.OK);

      const body = (await res.json()) as {
        success: boolean;
        data: {
          build: { id: string; status: string; currentStage: string };
        };
      };

      expect(body.success).toBe(true);
      expect(body.data.build.status).toBe("COMPLETED");
      expect(body.data.build.currentStage).toBe("VALIDATION");
      expect(state.updatedRows).toHaveLength(1);
      expect(state.updatedRows[0]?.values).toEqual({
        status: "COMPLETED",
        stage: "VALIDATION",
        error: null,
      });
    });

    it("PATCH /builds/:buildId rejects invalid status, invalid stage, and empty payload with 422 ValidationError", async () => {
      const { db } = createMockBuildsDb();
      const app = createTestApp(db);

      const badStatus = await app.request("/builds/build-1", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "UNKNOWN_STATUS" }),
      });
      expect(badStatus.status).toBe(StatusCodes.UNPROCESSABLE_ENTITY);

      const badStage = await app.request("/builds/build-1", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stage: "INVALID_STAGE" }),
      });
      expect(badStage.status).toBe(StatusCodes.UNPROCESSABLE_ENTITY);

      const emptyBody = await app.request("/builds/build-1", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(emptyBody.status).toBe(StatusCodes.UNPROCESSABLE_ENTITY);
    });

    it("PATCH /builds/:buildId accepts incremental and terminal/degraded stages", async () => {
      const incrementalStages = [
        "DIFF",
        "AFFECTED_DISCOVERY",
        "DELETIONS",
        "RECONCILIATION",
        "RELATIONSHIPS",
        "REWIRING",
        "DEGRADED_VECTOR",
        "COMPLETED",
        "FAILED",
      ];

      for (const stage of incrementalStages) {
        const job = makeIndexJob({ type: "INCREMENTAL", status: "RUNNING", stage: "DIFF" });
        const proj = makeProject();
        const updatedJob = makeIndexJob({
          type: "INCREMENTAL",
          status: stage === "FAILED" ? "FAILED" : stage === "COMPLETED" || stage === "DEGRADED_VECTOR" ? "COMPLETED" : "RUNNING",
          stage,
        });
        const { db } = createMockBuildsDb({
          selectQueue: [[job], [{ projects: proj }]],
          returningQueue: [[updatedJob]],
        });
        const app = createTestApp(db);

        const res = await app.request("/builds/build-1", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ stage }),
        });
        expect(res.status).toBe(StatusCodes.OK);
        const body = (await res.json()) as {
          data: { build: { currentStage: string; stages: Array<{ key: string }> } };
        };
        expect(body.data.build.currentStage).toBe(stage);
        expect(body.data.build.stages.some((s) => s.key === "DIFF")).toBe(true);
        expect(body.data.build.stages.some((s) => s.key === "REWIRING")).toBe(true);
      }
    });

    it("PATCH /builds/:buildId returns 403 ForbiddenError when caller is unauthorized", async () => {
      const job = makeIndexJob();
      const { db } = createMockBuildsDb({
        selectQueue: [[job], []],
      });
      const app = createTestApp(db);

      const res = await app.request("/builds/build-1", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "FAILED", error: "Timeout" }),
      });
      expect(res.status).toBe(StatusCodes.FORBIDDEN);
    });
  });

  describe("Slice 4: Delete Build", () => {
    it("DELETE /builds/:buildId deletes build when authorized and returns confirmation", async () => {
      const job = makeIndexJob();
      const proj = makeProject();
      const { db, state } = createMockBuildsDb({
        selectQueue: [[job], [{ projects: proj }]],
      });
      const app = createTestApp(db);

      const res = await app.request("/builds/build-1", {
        method: "DELETE",
      });
      expect(res.status).toBe(StatusCodes.OK);

      const body = (await res.json()) as {
        success: boolean;
        data: null;
        message: string;
      };

      expect(body.success).toBe(true);
      expect(body.data).toBeNull();
      expect(body.message).toBe("Build deleted successfully");
      expect(state.deletedTables).toHaveLength(2);
    });

    it("DELETE /builds/:buildId returns 403 ForbiddenError when caller is unauthorized", async () => {
      const job = makeIndexJob();
      const { db, state } = createMockBuildsDb({
        selectQueue: [[job], []],
      });
      const app = createTestApp(db);

      const res = await app.request("/builds/build-1", {
        method: "DELETE",
      });
      expect(res.status).toBe(StatusCodes.FORBIDDEN);
      expect(state.deletedTables).toHaveLength(0);
    });

    it("DELETE /builds/:buildId returns 404 NotFoundError when build is missing", async () => {
      const { db } = createMockBuildsDb({
        selectQueue: [[]],
      });
      const app = createTestApp(db);

      const res = await app.request("/builds/missing-build", {
        method: "DELETE",
      });
      expect(res.status).toBe(StatusCodes.NOT_FOUND);
    });
  });
});
