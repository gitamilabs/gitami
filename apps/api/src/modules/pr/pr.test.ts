import { describe, expect, it } from "bun:test";
import { Hono } from "hono";
import type { MiddlewareHandler } from "hono";
import { StatusCodes } from "http-status-codes";
import type {
  ConnectedRepository,
  PRIssue,
  PRReview,
  PullRequest,
  User,
} from "@/db/schema";
import type { AuthContextVariables } from "@/middlewares/auth.middleware";
import { createErrorHandler } from "@/middlewares/error.middleware";
import { createPRRouter } from "@/modules/pr/pr.routes";
import { prIssueSeveritySchema } from "@/modules/pr/pr.schema";
import { PRService } from "@/modules/pr/pr.service";
import type {
  IsRepoIngestedFn,
  PRDatabase,
  PRServiceDeps,
  SyncAllConnectedPullRequestsFn,
} from "@/modules/pr/pr.types";
import { UnauthorizedError } from "@/utils/app-error";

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

function makePullRequest(overrides: Partial<PullRequest> = {}): PullRequest {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    id: "pr-1",
    repositoryId: "repo-1",
    repoFullName: "acme/core-platform",
    prNumber: 42,
    title: "feat: harden control plane",
    body: "Adds validation and error handling",
    state: "open",
    status: "pending",
    baseBranch: "main",
    headBranch: "feat/hardening",
    baseSha: "abc123",
    headSha: "def456",
    authorLogin: "alice",
    htmlUrl: "https://github.com/acme/core-platform/pull/42",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeReview(overrides: Partial<PRReview> = {}): PRReview {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    id: "rev-1",
    pullRequestId: "pr-1",
    verdict: "SUGGEST",
    riskScore: 0.3,
    summary: "Looks good with minor issues",
    agentRationale: "Checked diff",
    rawReviewJson: {},
    createdAt: now,
    ...overrides,
  };
}

function makeIssue(overrides: Partial<PRIssue> = {}): PRIssue {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    id: "issue-1",
    reviewId: "rev-1",
    title: "Check null pointer",
    description: "Guard against undefined input",
    category: "bug",
    severity: "warning",
    filePath: "src/index.ts",
    line: 12,
    suggestedFix: "if (!x) return;",
    isFixed: false,
    fixPrUrl: null,
    createdAt: now,
    ...overrides,
  };
}

interface MockDbState {
  selectQueue: unknown[][];
  insertReturningQueue: unknown[][];
  updateReturningQueue: unknown[][];
  deleteReturningQueue: unknown[][];
  insertedRows: Array<{ table: unknown; values: unknown }>;
  updatedRows: Array<{ table: unknown; values: unknown }>;
  deletedTables: unknown[];
}

function createMockPRDb(initial: Partial<MockDbState> = {}) {
  const state: MockDbState = {
    selectQueue: [...(initial.selectQueue ?? [])],
    insertReturningQueue: [...(initial.insertReturningQueue ?? [])],
    updateReturningQueue: [...(initial.updateReturningQueue ?? [])],
    deleteReturningQueue: [...(initial.deleteReturningQueue ?? [])],
    insertedRows: [],
    updatedRows: [],
    deletedTables: [],
  };

  const nextSelect = () => state.selectQueue.shift() ?? [];
  const nextInsertReturning = () => state.insertReturningQueue.shift() ?? [];
  const nextUpdateReturning = () => state.updateReturningQueue.shift() ?? [];
  const nextDeleteReturning = () => state.deleteReturningQueue.shift() ?? [];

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
        const result = Promise.resolve(undefined);
        return {
          returning: async () => nextInsertReturning(),
          then: result.then.bind(result),
          catch: result.catch.bind(result),
        };
      },
    }),
    update: (table: unknown) => ({
      set: (values: unknown) => {
        state.updatedRows.push({ table, values });
        return {
          where: () => {
            const result = Promise.resolve(undefined);
            return {
              returning: async () => nextUpdateReturning(),
              then: result.then.bind(result),
              catch: result.catch.bind(result),
            };
          },
        };
      },
    }),
    delete: (table: unknown) => ({
      where: () => {
        state.deletedTables.push(table);
        const result = Promise.resolve(undefined);
        return {
          returning: async () => nextDeleteReturning(),
          then: result.then.bind(result),
          catch: result.catch.bind(result),
        };
      },
    }),
  };

  return {
    db: mockDb as unknown as PRDatabase,
    state,
  };
}

function createTestApp(
  deps: PRServiceDeps = {},
  options: {
    user?: User | null;
  } = {},
) {
  const defaultIsRepoIngested: IsRepoIngestedFn = (name, set) =>
    set.has(name) || set.has(name.split("/")[1] ?? name);

  const service = new PRService({
    getIngestedRepoNames: async () => new Set(["acme/core-platform"]),
    isRepoIngested: defaultIsRepoIngested,
    syncPullRequestsForRepo: async () => [],
    syncAllConnectedPullRequests: async () => undefined,
    getInstallationTokenForRepo: async () => null,
    ...deps,
  });

  const authStub: MiddlewareHandler<{ Variables: AuthContextVariables }> = async (
    c,
    next,
  ) => {
    if (options.user === null) {
      throw new UnauthorizedError("Authentication required");
    }
    c.set("user", options.user ?? makeUser());
    await next();
  };

  const app = new Hono();
  app.onError(createErrorHandler({ nodeEnv: "test" }));
  app.route("/prs", createPRRouter(service, { authMiddleware: authStub }));
  return { app, service };
}

describe("PR Module", () => {
  describe("Slice 1: Auth Enforcement, Listing & Sync", () => {
    it("rejects unauthenticated requests to GET /prs, POST /prs/sync, POST /prs/ingest-link, and PATCH /prs/issues/:issueId with 401", async () => {
      const { db } = createMockPRDb();
      const { app } = createTestApp({ db }, { user: null });

      const listRes = await app.request("/prs");
      expect(listRes.status).toBe(StatusCodes.UNAUTHORIZED);

      const syncRes = await app.request("/prs/sync", { method: "POST" });
      expect(syncRes.status).toBe(StatusCodes.UNAUTHORIZED);

      const ingestRes = await app.request("/prs/ingest-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ repoFullName: "acme/core-platform" }),
      });
      expect(ingestRes.status).toBe(StatusCodes.UNAUTHORIZED);

      const issueRes = await app.request("/prs/issues/issue-1", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isFixed: true }),
      });
      expect(issueRes.status).toBe(StatusCodes.UNAUTHORIZED);
    });

    it("removes state-mutating GET /prs/sync (does not sync on GET)", async () => {
      let syncCalled = false;
      const { db } = createMockPRDb({
        selectQueue: [
          [], // getPullRequestDetails("sync") -> not found
        ],
      });
      const { app } = createTestApp({
        db,
        syncAllConnectedPullRequests: async () => {
          syncCalled = true;
        },
        syncPullRequestsForRepo: async () => {
          syncCalled = true;
          return [];
        },
      });

      const res = await app.request("/prs/sync");
      expect(res.status).toBe(StatusCodes.NOT_FOUND);
      expect(syncCalled).toBe(false);
    });

    it("GET /prs returns enriched PRs from DB without triggering live GitHub sync", async () => {
      const repo = makeRepository();
      const pr = makePullRequest();
      const review = makeReview();
      const issue = makeIssue();
      let syncAllCalled = false;
      let syncRepoCalled = false;
      let getIngestedCalled = false;

      const { db } = createMockPRDb({
        selectQueue: [
          // 1. User-scoped GET /prs
          [repo],
          [pr],
          [review],
          [issue],
          // 2. Project-scoped GET /prs?projectId=proj-1
          [repo],
          [pr],
          [review],
          [issue],
        ],
      });
      const { app } = createTestApp({
        db,
        getProjectForUser: async () => ({
          project: { id: "proj-1", slug: "core-platform" } as never,
          organization: { id: "org-1" } as never,
        }),
        getIngestedRepoNames: async () => {
          getIngestedCalled = true;
          return new Set(["acme/core-platform"]);
        },
        syncAllConnectedPullRequests: async () => {
          syncAllCalled = true;
        },
        syncPullRequestsForRepo: async () => {
          syncRepoCalled = true;
          return [];
        },
      });

      const res = await app.request("/prs");
      expect(res.status).toBe(StatusCodes.OK);

      const body = (await res.json()) as {
        success: boolean;
        data: {
          pullRequests: Array<{
            id: string;
            title: string;
            review: { id: string } | null;
            issues: Array<{ id: string }>;
          }>;
        };
      };
      expect(body.success).toBe(true);
      expect(body.data.pullRequests).toHaveLength(1);
      expect(body.data.pullRequests[0]?.id).toBe("pr-1");
      expect(body.data.pullRequests[0]?.review?.id).toBe("rev-1");
      expect(body.data.pullRequests[0]?.issues).toHaveLength(1);

      const projectRes = await app.request("/prs?projectId=proj-1");
      expect(projectRes.status).toBe(StatusCodes.OK);
      const projectBody = (await projectRes.json()) as {
        success: boolean;
        data: { pullRequests: Array<{ id: string }> };
      };
      expect(projectBody.data.pullRequests).toHaveLength(1);

      expect(syncAllCalled).toBe(false);
      expect(syncRepoCalled).toBe(false);
      expect(getIngestedCalled).toBe(false);
    });

    it("POST /prs/sync triggers sync for authenticated user and returns updated PRs", async () => {
      const repo = makeRepository();
      const pr = makePullRequest();
      let syncedForUser: string | undefined;

      const { db } = createMockPRDb({
        selectQueue: [[repo], [pr], []],
      });
      const syncAll: SyncAllConnectedPullRequestsFn = async (userId) => {
        syncedForUser = userId;
      };
      const { app } = createTestApp({
        db,
        syncAllConnectedPullRequests: syncAll,
      });

      const res = await app.request("/prs/sync", { method: "POST" });
      expect(res.status).toBe(StatusCodes.OK);
      expect(syncedForUser).toBe("user-1");

      const body = (await res.json()) as {
        success: boolean;
        data: { pullRequests: PullRequest[] };
      };
      expect(body.success).toBe(true);
      expect(body.data.pullRequests).toHaveLength(1);
    });
  });

  describe("Slice 2: Issue Ownership & PR CRUD", () => {
    it("PATCH /prs/issues/:issueId returns 403 ForbiddenError when caller does not own the issue repository", async () => {
      const issue = makeIssue();
      const review = makeReview();
      const pr = makePullRequest({ repoFullName: "other/secret-repo" });
      const ownedRepo = makeRepository({ fullName: "acme/core-platform" });

      const { db, state } = createMockPRDb({
        selectQueue: [[issue], [review], [pr], [ownedRepo]],
      });
      const { app } = createTestApp({ db });

      const res = await app.request("/prs/issues/issue-1", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isFixed: true }),
      });

      expect(res.status).toBe(StatusCodes.FORBIDDEN);
      expect(state.updatedRows).toHaveLength(0);
    });

    it("PATCH /prs/issues/:issueId returns 404 NotFoundError when issue does not exist", async () => {
      const { db } = createMockPRDb({
        selectQueue: [[]],
      });
      const { app } = createTestApp({ db });

      const res = await app.request("/prs/issues/missing-issue", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isFixed: true }),
      });

      expect(res.status).toBe(StatusCodes.NOT_FOUND);
    });

    it("PATCH /prs/issues/:issueId updates issue when caller owns the repository and validates body", async () => {
      const issue = makeIssue();
      const review = makeReview();
      const pr = makePullRequest();
      const ownedRepo = makeRepository();
      const updatedIssue = makeIssue({ isFixed: true, severity: "info" });

      const { db, state } = createMockPRDb({
        selectQueue: [[issue], [review], [pr], [ownedRepo]],
        updateReturningQueue: [[updatedIssue]],
      });
      const { app } = createTestApp({ db });

      const invalidRes = await app.request("/prs/issues/issue-1", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(invalidRes.status).toBe(StatusCodes.UNPROCESSABLE_ENTITY);

      const res = await app.request("/prs/issues/issue-1", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isFixed: true, severity: "info" }),
      });
      expect(res.status).toBe(StatusCodes.OK);
      expect(state.updatedRows).toHaveLength(1);

      const body = (await res.json()) as {
        success: boolean;
        data: { issue: PRIssue };
      };
      expect(body.success).toBe(true);
      expect(body.data.issue.isFixed).toBe(true);
      expect(body.data.issue.severity).toBe("info");
    });

    it("POST /prs creates a manual PR (201) and validates required fields (422)", async () => {
      const repo = makeRepository();
      const createdPr = makePullRequest({ id: "pr-new", prNumber: 99 });

      const { db, state } = createMockPRDb({
        selectQueue: [[repo]],
        insertReturningQueue: [[createdPr]],
      });
      const { app } = createTestApp({ db });

      const invalidRes = await app.request("/prs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Missing fields" }),
      });
      expect(invalidRes.status).toBe(StatusCodes.UNPROCESSABLE_ENTITY);

      const res = await app.request("/prs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          repoFullName: "acme/core-platform",
          prNumber: 99,
          title: "feat: manual pr",
          headBranch: "feat/manual",
        }),
      });
      expect(res.status).toBe(StatusCodes.CREATED);
      expect(state.insertedRows).toHaveLength(1);

      const body = (await res.json()) as {
        success: boolean;
        data: { pullRequest: PullRequest };
      };
      expect(body.success).toBe(true);
      expect(body.data.pullRequest.id).toBe("pr-new");
    });

    it("GET /prs/:id, PATCH /prs/:id, and DELETE /prs/:id enforce ownership and perform CRUD", async () => {
      const pr = makePullRequest();
      const review = makeReview();
      const issue = makeIssue();
      const ownedRepo = makeRepository();
      const updatedPr = makePullRequest({ title: "Updated PR title", state: "closed" });

      const { db, state } = createMockPRDb({
        selectQueue: [
          // 1. GET /prs/pr-1 (owned)
          [pr],
          [review],
          [issue],
          [ownedRepo],
          // 2. GET /prs/pr-1 (unowned -> 404)
          [pr],
          [review],
          [issue],
          [],
          // 3. PATCH /prs/pr-1 (owned)
          [pr],
          [review],
          [issue],
          [ownedRepo],
          // 4. DELETE /prs/pr-1 (owned)
          [pr],
          [review],
          [issue],
          [ownedRepo],
        ],
        updateReturningQueue: [[updatedPr]],
        deleteReturningQueue: [[pr]],
      });
      const { app } = createTestApp({ db });

      const getOwnedRes = await app.request("/prs/pr-1");
      expect(getOwnedRes.status).toBe(StatusCodes.OK);

      const getUnownedRes = await app.request("/prs/pr-1");
      expect(getUnownedRes.status).toBe(StatusCodes.NOT_FOUND);

      const patchRes = await app.request("/prs/pr-1", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Updated PR title", state: "closed" }),
      });
      expect(patchRes.status).toBe(StatusCodes.OK);
      const patchBody = (await patchRes.json()) as {
        success: boolean;
        data: { pullRequest: PullRequest };
      };
      expect(patchBody.data.pullRequest.title).toBe("Updated PR title");

      const deleteRes = await app.request("/prs/pr-1", { method: "DELETE" });
      expect(deleteRes.status).toBe(StatusCodes.OK);
      expect(state.deletedTables).toHaveLength(1);
    });
  });

  describe("Slice 3: Review, Fix & Ingest-Link Endpoints", () => {
    it("POST /prs/:id/review evaluates PR via AI service and persists review and issues", async () => {
      const pr = makePullRequest();
      const ownedRepo = makeRepository({ rootDirectory: "apps/api" });
      const createdReview = makeReview({ id: "rev-new", verdict: "ACCEPT" });
      const reviewedPr = makePullRequest({ status: "reviewed" });
      const createdIssue = makeIssue({ id: "issue-new", reviewId: "rev-new" });

      const { db, state } = createMockPRDb({
        selectQueue: [
          // getPullRequestForUser -> getPullRequestDetails + userOwnsRepo
          [pr],
          [],
          [ownedRepo],
          // evaluatePRWithAIService -> getPullRequestDetails
          [pr],
          [],
          // connectedRepositories rootDirectory lookup
          [{ rootDirectory: "apps/api" }],
          // transactional existingReview lookup (none yet)
          [],
          // getPullRequestDetails at end of evaluatePRWithAIService
          [reviewedPr],
          [createdReview],
          [createdIssue],
        ],
        insertReturningQueue: [[createdReview]],
      });

      const { app } = createTestApp({
        db,
        fetch: async () => new Response("diff --git a/a.ts b/a.ts", { status: 200 }),
        fetchAIService: async (path) => {
          expect(path).toBe("/api/pr/review");
          return new Response(
            JSON.stringify({
              verdict: "ACCEPT",
              risk_score: 0.1,
              summary: "Clean change",
              agent_rationale: "No blockers",
              issues: [
                {
                  title: "Minor naming",
                  description: "Rename variable",
                  category: "convention",
                  severity: "info",
                  file_path: "src/a.ts",
                  line: 5,
                  suggested_fix: "const count = 1;",
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        },
      });

      const res = await app.request("/prs/pr-1/review", { method: "POST" });
      expect(res.status).toBe(StatusCodes.OK);
      expect(state.insertedRows).toHaveLength(2); // 1 review + 1 issue

      const body = (await res.json()) as {
        success: boolean;
        data: { pullRequest: { status: string; review: PRReview; issues: PRIssue[] } };
      };
      expect(body.success).toBe(true);
      expect(body.data.pullRequest.status).toBe("reviewed");
      expect(body.data.pullRequest.review.verdict).toBe("ACCEPT");
      expect(body.data.pullRequest.issues).toHaveLength(1);
    });

    it("POST /prs/:id/review skips ai-fix/* branches and returns 400 when repo is not ingested", async () => {
      const aiFixPr = makePullRequest({ headBranch: "ai-fix/pr-42-123" });
      const normalPr = makePullRequest();
      const ownedRepo = makeRepository();

      const { db } = createMockPRDb({
        selectQueue: [
          // 1. ai-fix PR
          [aiFixPr],
          [],
          [ownedRepo],
          [aiFixPr],
          [],
          // 2. not-ingested repo
          [normalPr],
          [],
          [ownedRepo],
          [normalPr],
          [],
        ],
      });

      const { app } = createTestApp({
        db,
        getIngestedRepoNames: async () => new Set(),
      });

      const notIngestedRes = await app.request("/prs/pr-1/review", {
        method: "POST",
      });
      expect(notIngestedRes.status).toBe(StatusCodes.BAD_REQUEST);

      // Re-create app with ingested repo to test ai-fix skip
      const { db: db2 } = createMockPRDb({
        selectQueue: [[aiFixPr], [], [ownedRepo], [aiFixPr], []],
      });
      const { app: app2 } = createTestApp({ db: db2 });
      const skipRes = await app2.request("/prs/pr-1/review", {
        method: "POST",
      });
      expect(skipRes.status).toBe(StatusCodes.OK);
      const skipBody = (await skipRes.json()) as {
        success: boolean;
        data: { pullRequest: { status: string } };
      };
      expect(skipBody.data.pullRequest.status).toBe("skipped_ai_fix");
    });

    it("POST /prs/:id/fix validates issueIds, creates GitHub fix PR, and marks issues fixed", async () => {
      const pr = makePullRequest();
      const review = makeReview();
      const ownedRepo = makeRepository();
      const issue = makeIssue();

      const { db, state } = createMockPRDb({
        selectQueue: [
          // getPullRequestForUser
          [pr],
          [review],
          [issue],
          [ownedRepo],
          // fixSelectedPRIssues -> getPullRequestDetails + selectedIssues
          [pr],
          [review],
          [issue],
          [issue],
        ],
      });

      const { app } = createTestApp({
        db,
        githubToken: "ghp_test_token_123",
        fetchAIService: async (path) => {
          expect(path).toBe("/api/pr/fix");
          return new Response(
            JSON.stringify({
              file_fixes: [{ file_path: "src/index.ts", content: "export const ok = true;\n" }],
              plan_rationale: "Added null guard",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        },
        fetch: async (input, init) => {
          const url = String(input);
          if (url.includes("/contents/src/index.ts?ref=feat%2Fhardening")) {
            return new Response("export const ok = false;\n", { status: 200 });
          }
          if (url.includes("/pulls/42")) {
            return new Response("diff", { status: 200 });
          }
          if (url.includes("/git/ref/heads/")) {
            return new Response(JSON.stringify({ object: { sha: "base-sha-1" } }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
          }
          if (url.includes("/git/refs") && init?.method === "POST") {
            return new Response(JSON.stringify({ ref: "refs/heads/ai-fix" }), {
              status: 201,
              headers: { "Content-Type": "application/json" },
            });
          }
          if (url.includes("/contents/src/index.ts?ref=ai-fix%2F")) {
            return new Response(JSON.stringify({ sha: "file-sha-1" }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
          }
          if (url.includes("/contents/src/index.ts") && init?.method === "PUT") {
            return new Response(JSON.stringify({ commit: { sha: "new-sha" } }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
          }
          if (url.endsWith("/pulls") && init?.method === "POST") {
            return new Response(
              JSON.stringify({ html_url: "https://github.com/acme/core-platform/pull/99" }),
              { status: 201, headers: { "Content-Type": "application/json" } },
            );
          }
          return new Response("Not found", { status: 404 });
        },
      });

      const invalidRes = await app.request("/prs/pr-1/fix", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ issueIds: [] }),
      });
      expect(invalidRes.status).toBe(StatusCodes.UNPROCESSABLE_ENTITY);

      const res = await app.request("/prs/pr-1/fix", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ issueIds: ["issue-1"] }),
      });
      expect(res.status).toBe(StatusCodes.OK);
      expect(state.updatedRows).toHaveLength(1);

      const body = (await res.json()) as {
        success: boolean;
        data: { fixPrUrl: string; fixedIssuesCount: number };
      };
      expect(body.success).toBe(true);
      expect(body.data.fixPrUrl).toBe("https://github.com/acme/core-platform/pull/99");
      expect(body.data.fixedIssuesCount).toBe(1);
    });

    it("POST /prs/ingest-link validates input, enforces repo ownership, forwards to AI service, and returns 502 on AI failure", async () => {
      const enqueuedJobs: Array<{ type: string; payload: unknown }> = [];
      const ownedRepo = makeRepository();
      const failRepo = makeRepository({
        id: "repo-fail",
        fullName: "fail/repo",
        name: "repo",
      });
      const { db } = createMockPRDb({
        selectQueue: [
          // 1. unowned repo -> 403
          [ownedRepo],
          // 2. fail/repo -> owned, AI fails -> 502
          [ownedRepo, failRepo],
          // 3. acme/core-platform -> owned, AI succeeds -> 200
          [ownedRepo],
        ],
      });
      const { app } = createTestApp({
        db,
        jobsService: {
          enqueue: async (type, payload) => {
            enqueuedJobs.push({ type, payload });
            return { id: "bg-pr-sync-1" } as never;
          },
        },
        fetchAIService: async (path, init) => {
          expect(path).toBe("/api/ingest-url");
          const parsed = JSON.parse(String(init?.body)) as { repo_id: string };
          if (parsed.repo_id === "fail/repo") {
            return new Response("AI down", { status: 500 });
          }
          return new Response(JSON.stringify({ status: "queued", job_id: "job-1" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        },
      });

      const invalidRes = await app.request("/prs/ingest-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(invalidRes.status).toBe(StatusCodes.UNPROCESSABLE_ENTITY);

      const unownedRes = await app.request("/prs/ingest-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ repoFullName: "other/secret-repo" }),
      });
      expect(unownedRes.status).toBe(StatusCodes.FORBIDDEN);

      const failRes = await app.request("/prs/ingest-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ repoFullName: "fail/repo" }),
      });
      expect(failRes.status).toBe(StatusCodes.BAD_GATEWAY);

      const okRes = await app.request("/prs/ingest-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ repoFullName: "acme/core-platform", branch: "main" }),
      });
      expect(okRes.status).toBe(StatusCodes.OK);
      expect(enqueuedJobs).toEqual([
        {
          type: "PR_SYNC",
          payload: {
            repoId: "acme/core-platform",
          },
        },
      ]);

      const body = (await okRes.json()) as {
        success: boolean;
        data: { status: string; job_id: string };
      };
      expect(body.success).toBe(true);
      expect(body.data.job_id).toBe("job-1");
    });

    it("fixSelectedPRIssues prefers installation token over global GITHUB_TOKEN, URL-encodes paths/branches, and marks only committed issues fixed", async () => {
      const pr = makePullRequest({
        headBranch: "feat/hash#1 50%done",
      });
      const review = makeReview();
      const issuePatched = makeIssue({
        id: "issue-patched",
        filePath: "src/dir #1/file%2.ts",
      });
      const issueUnpatched = makeIssue({
        id: "issue-unpatched",
        filePath: "src/missing.ts",
      });

      const { db, state } = createMockPRDb({
        selectQueue: [
          [pr],
          [review],
          [issuePatched, issueUnpatched],
          [issuePatched, issueUnpatched],
        ],
      });

      const seenRequests: Array<{ url: string; auth: string | null; method: string }> = [];
      const service = new PRService({
        db,
        githubToken: "ghp_global_fallback_should_not_win",
        getInstallationTokenForRepo: async () => "ghs_install_token_wins",
        fetchAIService: async () =>
          new Response(
            JSON.stringify({
              file_fixes: [
                {
                  file_path: "src/dir #1/file%2.ts",
                  content: "export const fixed = true;\n",
                },
              ],
              plan_rationale: "Fixed only reachable file",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        fetch: async (input, init) => {
          const url = String(input);
          const headers = new Headers(init?.headers);
          seenRequests.push({
            url,
            auth: headers.get("Authorization"),
            method: init?.method ?? "GET",
          });

          if (url.includes("/contents/src/dir%20%231/file%252.ts?ref=feat%2Fhash%231%2050%25done")) {
            return new Response("export const fixed = false;\n", { status: 200 });
          }
          if (url.includes("/contents/src/missing.ts")) {
            return new Response("Not Found", { status: 404 });
          }
          if (url.includes("/pulls/42")) {
            return new Response("diff", { status: 200 });
          }
          if (url.includes("/git/ref/heads/feat/hash%231%2050%25done")) {
            return new Response(JSON.stringify({ object: { sha: "base-sha-1" } }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
          }
          if (url.endsWith("/git/refs") && init?.method === "POST") {
            return new Response(JSON.stringify({ ref: "refs/heads/ai-fix" }), {
              status: 201,
              headers: { "Content-Type": "application/json" },
            });
          }
          if (url.includes("/contents/src/dir%20%231/file%252.ts?ref=ai-fix%2F")) {
            return new Response(JSON.stringify({ sha: "file-sha-1" }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
          }
          if (url.endsWith("/contents/src/dir%20%231/file%252.ts") && init?.method === "PUT") {
            return new Response(JSON.stringify({ commit: { sha: "new-sha" } }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
          }
          if (url.endsWith("/pulls") && init?.method === "POST") {
            return new Response(
              JSON.stringify({ html_url: "https://github.com/acme/core-platform/pull/101" }),
              { status: 201, headers: { "Content-Type": "application/json" } },
            );
          }
          return new Response(`Unexpected URL: ${url}`, { status: 404 });
        },
      });

      const result = await service.fixSelectedPRIssues("pr-1", [
        "issue-patched",
        "issue-unpatched",
      ]);

      expect(result.fixedIssuesCount).toBe(1);
      expect(result.fixPrUrl).toBe("https://github.com/acme/core-platform/pull/101");

      const contentFetch = seenRequests.find((r) => r.url.includes("file%252.ts?ref=feat%2F"));
      expect(contentFetch?.auth).toBe("Bearer ghs_install_token_wins");

      const refFetch = seenRequests.find((r) => r.url.includes("/git/ref/heads/feat/hash%231%2050%25done"));
      expect(refFetch?.auth).toBe("Bearer ghs_install_token_wins");

      const putReq = seenRequests.find((r) => r.method === "PUT");
      expect(putReq?.auth).toBe("Bearer ghs_install_token_wins");

      const createPrReq = seenRequests.find((r) => r.url.endsWith("/pulls") && r.method === "POST");
      expect(createPrReq?.auth).toBe("Bearer ghs_install_token_wins");

      expect(state.updatedRows).toHaveLength(1);
      expect(state.updatedRows[0]?.values).toMatchObject({
        isFixed: true,
        fixPrUrl: "https://github.com/acme/core-platform/pull/101",
      });
    });

    it("evaluatePRWithAIService runs review/issues persistence inside transaction and truncates title to 512 chars", async () => {
      const pr = makePullRequest();
      const existingReview = makeReview({ id: "rev-existing" });
      const reviewedPr = makePullRequest({ status: "reviewed" });
      const longTitle = "A".repeat(700);
      let transactionCalls = 0;

      const { db, state } = createMockPRDb({
        selectQueue: [
          [pr],
          [existingReview],
          [],
          [{ rootDirectory: null }],
          [reviewedPr],
          [existingReview],
          [],
        ],
      });

      const dbWithTx = Object.assign(db as unknown as Record<string, unknown>, {
        transaction: async <T>(fn: (tx: PRDatabase) => Promise<T>): Promise<T> => {
          transactionCalls += 1;
          return fn(db);
        },
      }) as unknown as PRDatabase;

      const service = new PRService({
        db: dbWithTx,
        getIngestedRepoNames: async () => new Set(["acme/core-platform"]),
        isRepoIngested: () => true,
        fetch: async () => new Response("diff", { status: 200 }),
        fetchAIService: async () =>
          new Response(
            JSON.stringify({
              verdict: "REQUEST_CHANGES",
              risk_score: 0.9,
              summary: "Blocking issue",
              agent_rationale: "Found bug",
              issues: [
                {
                  title: longTitle,
                  description: "Detailed description",
                  category: "bug",
                  severity: "blocking",
                  file_path: "src/app.ts",
                  line: 10,
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
      });

      await service.evaluatePRWithAIService("pr-1");

      expect(transactionCalls).toBe(1);
      expect(state.deletedTables).toHaveLength(1);
      expect(state.insertedRows).toHaveLength(1);
      const insertedIssue = state.insertedRows[0]!.values as { title: string; severity: string };
      expect(insertedIssue.title.length).toBe(512);
      expect(insertedIssue.severity).toBe("blocking");
    });

    it("prIssueSeveritySchema accepts ReviewAgent severities alongside legacy values", () => {
      for (const sev of ["blocking", "warning", "suggestion", "error", "info"]) {
        expect(prIssueSeveritySchema.safeParse(sev).success).toBe(true);
      }
      expect(prIssueSeveritySchema.safeParse("critical").success).toBe(false);
    });
  });
});
