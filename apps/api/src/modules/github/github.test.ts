import { describe, expect, it } from "bun:test";
import { Hono } from "hono";
import type { MiddlewareHandler } from "hono";
import { StatusCodes } from "http-status-codes";
import type { ConnectedRepository, GitHubInstallation, User } from "@/db/schema";
import type { AuthContextVariables } from "@/middlewares/auth.middleware";
import { createErrorHandler } from "@/middlewares/error.middleware";
import { createGitHubRouter } from "@/modules/github/github.routes";
import { GitHubAppService } from "@/modules/github/github-app.service";
import { WebhookService } from "@/modules/github/webhook.service";
import type {
  FetchAIServiceFn,
  FetchFn,
  GitHubDatabase,
  GitHubFsOps,
} from "@/modules/github/github.types";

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

function makeInstallation(
  overrides: Partial<GitHubInstallation> = {},
): GitHubInstallation {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    id: "inst-1",
    userId: "user-1",
    installationId: "55501",
    accountLogin: "alice",
    accountId: "1001",
    targetType: "User",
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
    fullName: "alice/core-platform",
    name: "core-platform",
    defaultBranch: "main",
    htmlUrl: "https://github.com/alice/core-platform",
    isPrivate: true,
    isActive: true,
    rootDirectory: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

interface MockGitHubDbState {
  selectQueue: unknown[][];
  updatedValues: Array<Record<string, unknown>>;
  deletedCount: number;
  returningQueue: unknown[][];
}

function createMockGitHubDb(initial: Partial<MockGitHubDbState> = {}): {
  db: GitHubDatabase;
  state: MockGitHubDbState;
} {
  const state: MockGitHubDbState = {
    selectQueue: [...(initial.selectQueue ?? [])],
    updatedValues: [],
    deletedCount: 0,
    returningQueue: [...(initial.returningQueue ?? [])],
  };

  const makeSelectChain = () => {
    const result = state.selectQueue.shift() ?? [];
    const chain = {
      from: () => chain,
      where: () => chain,
      limit: () => Promise.resolve(result),
      then: (
        resolve: (value: unknown) => unknown,
        reject?: (reason: unknown) => unknown,
      ) => Promise.resolve(result).then(resolve, reject),
    };
    return chain;
  };

  const db = {
    select: () => makeSelectChain(),
    update: () => ({
      set: (vals: Record<string, unknown>) => {
        state.updatedValues.push(vals);
        return {
          where: () => ({
            returning: () => Promise.resolve(state.returningQueue.shift() ?? []),
            then: (
              resolve: (value: unknown) => unknown,
              reject?: (reason: unknown) => unknown,
            ) => Promise.resolve(undefined).then(resolve, reject),
          }),
        };
      },
    }),
    delete: () => ({
      where: () => {
        state.deletedCount += 1;
        return Promise.resolve();
      },
    }),
  } as unknown as GitHubDatabase;

  return { db, state };
}

function createTestApp(
  service: GitHubAppService,
  options: {
    user?: User;
    webhookService?: WebhookService;
    nodeEnv?: "development" | "production" | "test";
  } = {},
) {
  const user = options.user ?? makeUser();
  const authMiddleware: MiddlewareHandler<{
    Variables: AuthContextVariables;
  }> = async (c, next) => {
    c.set("user", user);
    await next();
  };

  const app = new Hono();
  app.route(
    "/github",
    createGitHubRouter(service, options.webhookService, {
      authMiddleware,
      nodeEnv: options.nodeEnv ?? "test",
    }),
  );
  app.onError(createErrorHandler({ nodeEnv: options.nodeEnv ?? "test" }));
  return app;
}

describe("GitHub Module", () => {
  describe("Slice 1: /indexed-repos tenant isolation", () => {
    it("GET /github/indexed-repos returns empty list when user owns zero connected repositories", async () => {
      const { db } = createMockGitHubDb({ selectQueue: [[]] });
      const fetchAIService: FetchAIServiceFn = async () =>
        new Response(
          JSON.stringify({
            repos: ["bob/secret-repo", "charlie/private-app"],
            vector_count: 500,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );

      const service = new GitHubAppService({ db, fetchAIService });
      const app = createTestApp(service);

      const res = await app.request("/github/indexed-repos");
      expect(res.status).toBe(StatusCodes.OK);

      const body = (await res.json()) as {
        success: boolean;
        data: { repos: string[]; vector_count: number };
      };
      expect(body.success).toBe(true);
      expect(body.data.repos).toEqual([]);
      expect(body.data.vector_count).toBe(0);
    });

    it("GET /github/indexed-repos filters AI index to only repositories owned by the user", async () => {
      const { db } = createMockGitHubDb({ selectQueue: [[makeRepository()]] });
      const fetchAIService: FetchAIServiceFn = async () =>
        new Response(
          JSON.stringify({
            repos: ["alice/core-platform", "bob/secret-repo"],
            vector_count: 42,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );

      const service = new GitHubAppService({ db, fetchAIService });
      const app = createTestApp(service);

      const res = await app.request("/github/indexed-repos");
      expect(res.status).toBe(StatusCodes.OK);

      const body = (await res.json()) as {
        success: boolean;
        data: { repos: string[]; vector_count: number };
      };
      expect(body.success).toBe(true);
      expect(body.data.repos).toEqual(["alice/core-platform"]);
      expect(body.data.vector_count).toBe(42);
    });
  });

  describe("Slice 2: Repository CRUD & Directories", () => {
    it("GET /github/repositories/:id returns repository for owner and 404 when missing", async () => {
      const repo = makeRepository();
      const { db } = createMockGitHubDb({ selectQueue: [[repo], []] });
      const service = new GitHubAppService({ db });
      const app = createTestApp(service);

      const okRes = await app.request("/github/repositories/repo-1");
      expect(okRes.status).toBe(StatusCodes.OK);
      const okBody = (await okRes.json()) as {
        success: boolean;
        data: { repository: ConnectedRepository };
      };
      expect(okBody.data.repository.id).toBe("repo-1");

      const notFoundRes = await app.request("/github/repositories/missing");
      expect(notFoundRes.status).toBe(StatusCodes.NOT_FOUND);
    });

    it("PATCH /github/repositories/:id validates body and updates repository settings", async () => {
      const repo = makeRepository();
      const updated = makeRepository({
        defaultBranch: "develop",
        rootDirectory: "apps/web",
      });
      const { db, state } = createMockGitHubDb({
        selectQueue: [[repo]],
        returningQueue: [[updated]],
      });
      const service = new GitHubAppService({ db });
      const app = createTestApp(service);

      const invalidRes = await app.request("/github/repositories/repo-1", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: "not-a-boolean" }),
      });
      expect(invalidRes.status).toBe(StatusCodes.UNPROCESSABLE_ENTITY);

      const okRes = await app.request("/github/repositories/repo-1", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          defaultBranch: "develop",
          rootDirectory: "apps/web",
        }),
      });
      expect(okRes.status).toBe(StatusCodes.OK);
      expect(state.updatedValues[0]).toEqual({
        defaultBranch: "develop",
        rootDirectory: "apps/web",
      });
    });

    it("DELETE /github/repositories/:id deletes indexJobs, deactivates repo, and purges AI KB", async () => {
      const repo = makeRepository();
      const { db, state } = createMockGitHubDb({ selectQueue: [[repo]] });
      const aiCalls: Array<{ path: string; method?: string }> = [];
      const fetchAIService: FetchAIServiceFn = async (path, init) => {
        aiCalls.push({ path, method: init?.method });
        return new Response(JSON.stringify({ deleted: true }), { status: 200 });
      };

      const service = new GitHubAppService({ db, fetchAIService });
      const app = createTestApp(service);

      const res = await app.request("/github/repositories/repo-1", {
        method: "DELETE",
      });
      expect(res.status).toBe(StatusCodes.OK);
      expect(state.deletedCount).toBe(1);
      expect(state.updatedValues[0]).toEqual({ isActive: false, projectId: null });
      expect(aiCalls).toEqual([
        { path: "/api/repos/alice%2Fcore-platform", method: "DELETE" },
      ]);
    });

    it("GET /github/repositories/:id/directories reads local directories via injected fs", async () => {
      const localRepo = makeRepository({
        githubRepoId: "local:repo-1",
        fullName: "/tmp/mock-repo",
      });
      const { db } = createMockGitHubDb({ selectQueue: [[localRepo]] });
      const fsMock: GitHubFsOps = {
        existsSync: () => true,
        readdirSync: ((dir: string) => {
          if (dir === "/tmp/mock-repo") {
            return [
              { name: "src", isDirectory: () => true },
              { name: "node_modules", isDirectory: () => true },
              { name: "README.md", isDirectory: () => false },
            ];
          }
          return [];
        }) as unknown as GitHubFsOps["readdirSync"],
        readFileSync: (() => "") as unknown as GitHubFsOps["readFileSync"],
      };

      const service = new GitHubAppService({ db, fs: fsMock });
      const app = createTestApp(service);

      const res = await app.request("/github/repositories/repo-1/directories");
      expect(res.status).toBe(StatusCodes.OK);
      const body = (await res.json()) as {
        success: boolean;
        data: { directories: string[] };
      };
      expect(body.data.directories).toEqual(["src"]);
    });
  });

  describe("Slice 3: Repository Ingestion & Deprecated Local Ingest", () => {
    it("POST /github/repositories/:id/ingest forwards payload to AI Service and returns result", async () => {
      const repo = makeRepository();
      const inst = makeInstallation();
      const { db } = createMockGitHubDb({ selectQueue: [[repo], [inst]] });

      const aiPayloads: unknown[] = [];
      const fetchAIService: FetchAIServiceFn = async (path, init) => {
        if (path === "/api/ingest" && init?.body) {
          aiPayloads.push(JSON.parse(String(init.body)));
        }
        return new Response(JSON.stringify({ symbols_parsed: 15 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      };

      const fetchMock: FetchFn = async () =>
        new Response(JSON.stringify([]), { status: 200 });

      const enqueuedJobs: Array<{ type: string; payload: unknown }> = [];
      const service = new GitHubAppService({
        db,
        fetch: fetchMock,
        fetchAIService,
        jobsService: {
          enqueue: async (type, payload) => {
            enqueuedJobs.push({ type, payload });
            return { id: "bg-sync-1" } as never;
          },
        },
        env: {
          githubAppPrivateKey: "",
        },
      });
      const app = createTestApp(service);

      const res = await app.request("/github/repositories/repo-1/ingest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ branch: "release" }),
      });

      expect(res.status).toBe(StatusCodes.OK);
      const body = (await res.json()) as {
        success: boolean;
        data: { repository: ConnectedRepository; ingestResult: { symbols_parsed: number } };
      };
      expect(body.data.ingestResult.symbols_parsed).toBe(15);
      expect(aiPayloads[0]).toMatchObject({
        repo_id: "alice/core-platform",
        branch: "release",
        project_id: "proj-1",
      });
      expect(enqueuedJobs).toEqual([
        {
          type: "PR_SYNC",
          payload: {
            repoId: "repo-1",
            repoFullName: "alice/core-platform",
          },
        },
      ]);
    });

    it("POST /github/repositories/:id/ingest returns 502 ExternalServiceError when AI Service fails", async () => {
      const repo = makeRepository();
      const inst = makeInstallation();
      const { db } = createMockGitHubDb({ selectQueue: [[repo], [inst]] });

      const fetchAIService: FetchAIServiceFn = async () =>
        new Response(JSON.stringify({ detail: "Neo4j unavailable" }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        });

      const service = new GitHubAppService({
        db,
        fetchAIService,
        env: { githubAppPrivateKey: "" },
      });
      const app = createTestApp(service);

      const res = await app.request("/github/repositories/repo-1/ingest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });

      expect(res.status).toBe(StatusCodes.BAD_GATEWAY);
    });

    it("POST /github/ingest-local returns 400 BadRequestError", async () => {
      const service = new GitHubAppService();
      const app = createTestApp(service);

      const res = await app.request("/github/ingest-local", { method: "POST" });
      expect(res.status).toBe(StatusCodes.BAD_REQUEST);
    });
  });

  describe("Slice 4: Install URL & Callback", () => {
    it("GET /github/install-url returns signed state URL", async () => {
      const service = new GitHubAppService({
        env: {
          githubAppSlug: "gitami-test-app",
          jwtSecret: "test-jwt-secret-must-be-at-least-32-chars",
        },
      });
      const app = createTestApp(service);

      const res = await app.request(
        "/github/install-url?teamSlug=acme&projectSlug=core",
      );
      expect(res.status).toBe(StatusCodes.OK);
      const body = (await res.json()) as {
        success: boolean;
        data: { installUrl: string };
      };
      expect(body.data.installUrl).toContain(
        "https://github.com/apps/gitami-test-app/installations/new?state=",
      );
    });

    it("GET /github/callback redirects with error when installation_id is missing", async () => {
      const service = new GitHubAppService({
        env: { frontendUrl: "https://app.gitami.dev" },
      });
      const app = createTestApp(service);

      const res = await app.request("/github/callback");
      expect(res.status).toBe(StatusCodes.MOVED_TEMPORARILY);
      expect(res.headers.get("location")).toBe(
        "https://app.gitami.dev?error=missing_installation_id",
      );
    });
  });

  describe("Slice 5: Webhook Route Aliases & Signature Verification", () => {
    it("POST /github/webhooks and POST /github/ verify raw signature in production and dispatch valid payloads", async () => {
      const secret = "prod-webhook-secret-1234567890123456";
      const webhookService = new WebhookService({ webhookSecret: secret });
      const githubService = new GitHubAppService();
      const app = createTestApp(githubService, {
        webhookService,
        nodeEnv: "production",
      });

      const payload = JSON.stringify({ action: "ping" });

      const unauthRes = await app.request("/github/webhooks", {
        method: "POST",
        headers: {
          "x-github-event": "ping",
          "x-hub-signature-256": "sha256=invalid",
        },
        body: payload,
      });
      expect(unauthRes.status).toBe(StatusCodes.UNAUTHORIZED);

      const key = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(secret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      );
      const sigBuf = await crypto.subtle.sign(
        "HMAC",
        key,
        new TextEncoder().encode(payload),
      );
      const validSig =
        "sha256=" +
        Array.from(new Uint8Array(sigBuf))
          .map((b) => b.toString(16).padStart(2, "0"))
          .join("");

      const okRes = await app.request("/github", {
        method: "POST",
        headers: {
          "x-github-event": "ping",
          "x-hub-signature-256": validSig,
        },
        body: payload,
      });
      expect(okRes.status).toBe(StatusCodes.OK);
      const okBody = (await okRes.json()) as {
        success: boolean;
        data: { received: boolean; handled: boolean; action: string };
      };
      expect(okBody.data.received).toBe(true);
      expect(okBody.data.handled).toBe(true);
    });
  });

  describe("Slice 6: Multi-Tenant Installation & Ingestion Scoping", () => {
    it("syncUserInstallations does not claim a sole installation belonging to another account", async () => {
      const { db } = createMockGitHubDb({
        selectQueue: [[]], // user has zero existing installations
      });

      const requestedUrls: string[] = [];
      const fetchMock: FetchFn = async (url) => {
        requestedUrls.push(String(url));
        if (String(url).includes("/app/installations?per_page=100")) {
          return new Response(
            JSON.stringify([
              {
                id: 99999,
                account: { id: 2002, login: "bob" },
                target_type: "User",
              },
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({}), { status: 404 });
      };

      const service = new GitHubAppService({ db, fetch: fetchMock });
      // Override getAppJwt to avoid needing real RSA keys in unit test
      (service as unknown as { getAppJwt: () => Promise<string> }).getAppJwt =
        async () => "fake-jwt";

      const synced = await service.syncUserInstallations(
        "user-alice",
        "1001",
        "alice",
      );

      expect(synced).toEqual([]);
      expect(
        requestedUrls.some((u) => u.includes("/app/installations/99999")),
      ).toBe(false);
    });

    it("isRepoIngested matches strictly on normalized fullName and rejects bare/cross-owner collisions", () => {
      const service = new GitHubAppService();
      const ingested = new Set(["alice/api", "org/Core-Service"]);

      expect(service.isRepoIngested("alice/api", ingested)).toBe(true);
      expect(service.isRepoIngested("  ALICE/API  ", ingested)).toBe(true);
      expect(service.isRepoIngested("org/core-service", ingested)).toBe(true);

      // Must NEVER match another owner's repo with the same short name
      expect(service.isRepoIngested("bob/api", ingested)).toBe(false);
      // Must NEVER match a bare short name
      expect(service.isRepoIngested("api", ingested)).toBe(false);
      expect(service.isRepoIngested("core-service", ingested)).toBe(false);
      // Must NEVER match an ingested bare name against a full owner/repo
      expect(service.isRepoIngested("bob/api", new Set(["api"]))).toBe(false);
    });

    it("syncAllConnectedPullRequests returns early when user owns zero connected repos instead of falling back globally", async () => {
      let selectCalls = 0;
      const db = {
        select: () => {
          selectCalls += 1;
          const result =
            selectCalls === 1
              ? [] // user's own active repos -> EMPTY
              : [makeRepository({ fullName: "bob/secret-repo", userId: "user-bob" })];
          const chain = {
            from: () => chain,
            where: () => Promise.resolve(result),
          };
          return chain;
        },
      } as unknown as GitHubDatabase;

      const syncedRepos: string[] = [];
      const fetchAIService: FetchAIServiceFn = async () =>
        new Response(
          JSON.stringify({ repos: ["bob/secret-repo"] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );

      const service = new GitHubAppService({ db, fetchAIService });
      service.syncPullRequestsForRepo = async (repoFullName) => {
        syncedRepos.push(repoFullName);
        return [];
      };

      await service.syncAllConnectedPullRequests("user-alice");

      expect(selectCalls).toBe(1);
      expect(syncedRepos).toEqual([]);
    });
  });
});
