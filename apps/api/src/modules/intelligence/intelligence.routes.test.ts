process.env.DB_URL = "postgres://fake:fake@localhost:5432/fake";

import { describe, it, expect, mock, beforeEach } from "bun:test";
import { Hono } from "hono";
import type { ErrorEnvelope, SuccessEnvelope } from "@/utils/api-response";

interface MockRepoRecord {
  id: string;
  projectId: string | null;
  userId: string;
  rootDirectory: string | null;
}

interface MockDrizzleCondition {
  queryChunks?: Array<{ value?: unknown }>;
}

// Hermetic mocks for auth, db, and project services
const authServicePath = import.meta.resolve("@/modules/auth/auth.service");
const dbPath = import.meta.resolve("@/db");
const projectsServicePath = import.meta.resolve(
  "@/modules/projects/projects.service",
);

let mockDbRepos: Record<string, MockRepoRecord> = {};
let mockDbRepoRows: Array<
  MockRepoRecord & { fullName: string; organizationId: string }
> | null = null;
let mockUserProjects: Record<string, Set<string>> = {};
let mockProjectOrgs: Record<string, string> = {};
let mockUserMemberships: Record<string, Array<{ organizationId: string; role: string }>> = {};

const authServiceMock = () => ({
  verifySessionToken: async (token: string) => {
    if (token === "token-alice") return "user-alice";
    if (token === "token-bob") return "user-bob";
    return null;
  },
  getUserById: async (id: string) => {
    if (id === "user-alice") {
      return { id: "user-alice", email: "alice@gitami.dev", name: "Alice" };
    }
    if (id === "user-bob") {
      return { id: "user-bob", email: "bob@gitami.dev", name: "Bob" };
    }
    return null;
  },
});

mock.module(authServicePath, authServiceMock);
mock.module("@/modules/auth/auth.service", authServiceMock);

function extractStrings(node: unknown, out: string[] = []): string[] {
  if (!node) return out;
  if (typeof node === "string") {
    out.push(node);
    return out;
  }
  if (Array.isArray(node)) {
    for (const item of node) extractStrings(item, out);
    return out;
  }
  if (typeof node !== "object") return out;
  const rec = node as { value?: unknown; queryChunks?: unknown[] };
  if (typeof rec.value === "string") {
    out.push(rec.value);
  } else if (Array.isArray(rec.value)) {
    extractStrings(rec.value, out);
  }
  if (Array.isArray(rec.queryChunks)) {
    for (const chunk of rec.queryChunks) {
      extractStrings(chunk, out);
    }
  }
  return out;
}

mock.module(dbPath, () => ({
  db: {
    select: (fields?: Record<string, unknown>) => ({
      from: () => {
        const makeWhereResult = (
          condition: MockDrizzleCondition,
          joined = false,
        ) => {
          const vals = extractStrings(condition);
          const isRoleQuery = fields && "role" in fields;
          const isOrgIdQuery = fields && "organizationId" in fields;
          const isRepoListQuery = fields && "fullName" in fields && "name" in fields;
          const isUnmappedOnlyQuery =
            fields &&
            "projectId" in fields &&
            !("userId" in fields) &&
            !("rootDirectory" in fields);

          const allRows = () =>
            mockDbRepoRows ??
            Object.entries(mockDbRepos).map(([fullName, r]) => ({
              fullName,
              ...r,
              organizationId:
                (r.projectId && mockProjectOrgs[r.projectId]) || "org-alpha",
            }));

          const resolveRows = () => {
            if (isRoleQuery || isOrgIdQuery) {
              const uid = vals.find((v) => v in mockUserMemberships);
              return uid ? mockUserMemberships[uid]! : [];
            }
            if (isRepoListQuery) {
              return allRows()
                .filter((r) => vals.includes(r.userId))
                .map((r) => ({
                  ...r,
                  name: r.fullName.split("/").pop() ?? r.fullName,
                }));
            }
            if (joined) {
              return allRows().filter(
                (r) =>
                  r.projectId !== null &&
                  vals.includes(r.fullName) &&
                  vals.includes(r.organizationId),
              );
            }
            if (isUnmappedOnlyQuery) {
              return allRows().filter(
                (r) =>
                  r.projectId === null &&
                  vals.includes(r.fullName) &&
                  vals.includes(r.userId),
              );
            }
            const requestedRepoName = vals.find((v) => v in mockDbRepos);
            return requestedRepoName ? [mockDbRepos[requestedRepoName]] : [];
          };

          const promise = Promise.resolve().then(resolveRows);
          const result = {
            limit: () => promise,
            orderBy: () => result,
            then: promise.then.bind(promise),
            catch: promise.catch.bind(promise),
          };
          return result;
        };

        return {
          innerJoin: () => ({
            where: (condition: MockDrizzleCondition) =>
              makeWhereResult(condition, true),
          }),
          where: (condition: MockDrizzleCondition) =>
            makeWhereResult(condition, false),
        };
      },
    }),
  },
}));

mock.module(projectsServicePath, () => ({
  getProjectForUser: async (
    user: { id?: string } | undefined,
    projectId: string,
  ) => {
    const userAllowed = user?.id ? mockUserProjects[user.id] : undefined;
    if (userAllowed && userAllowed.has(projectId)) {
      const orgId = mockProjectOrgs[projectId] || "org-alpha";
      return {
        project: {
          id: projectId,
          name: `Project ${projectId}`,
          slug: `project-${projectId}`,
          organizationId: orgId,
        },
        organization: {
          id: orgId,
          name: `Organization ${orgId}`,
        },
      };
    }
    return null;
  },
}));

// Dynamically import intelligenceRouter after registering mocks
const { default: intelligenceRouter, verifyAndEnrichTenancy } = await import(
  "@/modules/intelligence/intelligence.routes"
);
const { verifyInternalServiceToken, INTERNAL_AUTH_HEADER } = await import(
  "@/utils/internal-auth"
);
const { aiCircuitBreaker } = await import("@/utils/circuit-breaker");
const { createErrorHandler } = await import("@/middlewares/error.middleware");
const { UnauthorizedError, ForbiddenError } = await import(
  "@/utils/app-error"
);

const errorHandler = createErrorHandler({
  logger: { warn: () => {}, error: () => {} },
});
const testApp = new Hono();
testApp.onError(errorHandler);
testApp.route("/", intelligenceRouter);

function mockFetch(
  handler: (url: string, init?: RequestInit) => Promise<Response>,
): void {
  globalThis.fetch = mock(handler) as unknown as typeof fetch;
}

describe("Secure Intelligence Gateway Routes & Tenancy", () => {
  beforeEach(() => {
    aiCircuitBreaker.reset();
    mockDbRepos = {};
    mockDbRepoRows = null;
    mockUserProjects = {};
    mockProjectOrgs = {};
    mockUserMemberships = {
      "user-alice": [{ organizationId: "org-alpha", role: "OWNER" }],
    };
    mockFetch(() =>
      Promise.resolve(
        new Response(JSON.stringify({ status: "ok" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );
  });

  describe("Slice 1: Public Health Check", () => {
    it("allows GET /health without authentication token", async () => {
      mockFetch(() =>
        Promise.resolve(
          new Response(JSON.stringify({ status: "ok", service: "ai-service" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        ),
      );

      const res = await testApp.request("/health");
      expect(res.status).toBe(200);
      const body = (await res.json()) as SuccessEnvelope<{
        status: string;
        service: string;
      }>;
      expect(body.success).toBe(true);
      expect(body.data.status).toBe("ok");
      expect(body.data.service).toBe("ai-service");
    });
  });

  describe("Slice 2: Unauthenticated Access Control Across All Functional Endpoints", () => {
    const unauthenticatedCases: Array<{
      method: string;
      path: string;
      body?: Record<string, unknown>;
    }> = [
      { method: "GET", path: "/repos" },
      { method: "GET", path: "/config" },
      { method: "GET", path: "/prompts" },
      { method: "GET", path: "/prompts/system" },
      { method: "PUT", path: "/prompts/system" },
      { method: "POST", path: "/prompts/system/reset" },
      { method: "GET", path: "/graph-report/facebook/react" },
      { method: "POST", path: "/chat", body: { message: "hi" } },
      { method: "POST", path: "/chat/stream", body: { message: "hi" } },
      { method: "POST", path: "/investigate", body: { message: "hi" } },
      { method: "POST", path: "/issue/analyze", body: { message: "hi" } },
      { method: "POST", path: "/doc/generate", body: { message: "hi" } },
      { method: "POST", path: "/code/plan", body: { message: "hi" } },
      { method: "POST", path: "/code/execute", body: { message: "hi" } },
    ];

    for (const testCase of unauthenticatedCases) {
      it(`rejects unauthenticated ${testCase.method} ${testCase.path} with 401`, async () => {
        const init: RequestInit = {
          method: testCase.method,
          headers: { "Content-Type": "application/json" },
        };
        if (testCase.body) {
          init.body = JSON.stringify(testCase.body);
        }
        const res = await testApp.request(testCase.path, init);
        expect(res.status).toBe(401);
        const body = (await res.json()) as ErrorEnvelope;
        expect(body.success).toBe(false);
        expect(body.error.code).toBe("UNAUTHORIZED");
      });
    }
  });

  describe("Slice 3: Tenancy Rejection for Unmapped or Missing Repositories", () => {
    it("rejects authenticated requests with unknown repo_id with 403 Forbidden", async () => {
      mockDbRepos = {};
      mockUserProjects["user-alice"] = new Set(["project-1"]);

      const res = await testApp.request("/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer token-alice",
        },
        body: JSON.stringify({ message: "hello", repo_id: "unknown/repo" }),
      });

      expect(res.status).toBe(403);
      const body = (await res.json()) as ErrorEnvelope;
      expect(body.success).toBe(false);
      expect(body.error.code).toBe("FORBIDDEN");
      expect(body.error.message).toContain("Forbidden");
    });

    it("fails closed with 403 when no repo_id or project_id is provided (no 'default' fallback)", async () => {
      mockUserProjects["user-alice"] = new Set(["project-1"]);

      const res = await testApp.request("/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer token-alice",
        },
        body: JSON.stringify({ message: "hello without tenancy" }),
      });

      expect(res.status).toBe(403);
      const body = (await res.json()) as ErrorEnvelope;
      expect(body.success).toBe(false);
      expect(body.error.code).toBe("FORBIDDEN");
      expect(body.error.message).toContain("Forbidden");
    });

    it("rejects repository unlinked to any project with 403 Forbidden", async () => {
      mockDbRepos["unlinked/repo"] = {
        id: "repo-orphan",
        projectId: null,
        userId: "user-alice",
        rootDirectory: null,
      };
      mockUserProjects["user-alice"] = new Set(["project-alpha"]);

      const res = await testApp.request("/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer token-alice",
        },
        body: JSON.stringify({ message: "hello", repo_id: "unlinked/repo" }),
      });

      expect(res.status).toBe(403);
      const body = (await res.json()) as ErrorEnvelope;
      expect(body.success).toBe(false);
      expect(body.error.code).toBe("FORBIDDEN");
      expect(body.error.message).toContain("not mapped to any project");
    });

    it("rejects malformed JSON payload with 422 ValidationError", async () => {
      const res = await testApp.request("/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer token-alice",
        },
        body: "{invalid-json",
      });

      expect(res.status).toBe(422);
      const body = (await res.json()) as ErrorEnvelope;
      expect(body.success).toBe(false);
      expect(body.error.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("Slice 4: RBAC Rejection for Unauthorized Project Membership", () => {
    it("rejects authenticated user attempting to access a repository from an unauthorized project with 403", async () => {
      mockDbRepos["tenant-a/repo"] = {
        id: "repo-1",
        projectId: "project-alpha",
        userId: "user-alice",
        rootDirectory: "packages/core",
      };
      mockUserProjects["user-bob"] = new Set(["project-beta"]);

      const res = await testApp.request("/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer token-bob",
        },
        body: JSON.stringify({
          message: "read secret data",
          repo_id: "tenant-a/repo",
        }),
      });

      expect(res.status).toBe(403);
      const body = (await res.json()) as ErrorEnvelope;
      expect(body.success).toBe(false);
      expect(body.error.code).toBe("FORBIDDEN");
      expect(body.error.message).toContain("Forbidden");
    });

    it("rejects GET /graph-report for unauthorized user with 403 Forbidden", async () => {
      mockDbRepos["tenant-a/repo"] = {
        id: "repo-1",
        projectId: "project-alpha",
        userId: "user-alice",
        rootDirectory: "packages/core",
      };
      mockUserProjects["user-bob"] = new Set(["project-beta"]);

      const res = await testApp.request("/graph-report/tenant-a/repo", {
        method: "GET",
        headers: {
          Authorization: "Bearer token-bob",
        },
      });

      expect(res.status).toBe(403);
      const body = (await res.json()) as ErrorEnvelope;
      expect(body.success).toBe(false);
      expect(body.error.code).toBe("FORBIDDEN");
      expect(body.error.message).toContain("Forbidden");
    });
  });

  describe("Slice 5: Tenancy Verification & Payload Attribute Injection", () => {
    it("injects validated project_id, team_id, user_id, and root_directory into forwarded payload for /chat", async () => {
      mockDbRepos["tenant-a/repo"] = {
        id: "repo-1",
        projectId: "project-alpha",
        userId: "user-alice",
        rootDirectory: "packages/core",
      };
      mockUserProjects["user-alice"] = new Set(["project-alpha"]);

      const captured: { payload: Record<string, unknown> | null } = {
        payload: null,
      };
      mockFetch((url, init) => {
        if (url.includes("/api/chat") && typeof init?.body === "string") {
          captured.payload = JSON.parse(init.body) as Record<string, unknown>;
          return Promise.resolve(
            new Response(JSON.stringify({ response: "AI chat answer" }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            }),
          );
        }
        return Promise.resolve(new Response("Not found", { status: 404 }));
      });

      const res = await testApp.request("/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer token-alice",
        },
        body: JSON.stringify({
          message: "Explain architecture",
          repo_id: "tenant-a/repo",
          user_id: "malicious-user",
        }),
      });

      expect(res.status).toBe(200);
      const body = (await res.json()) as SuccessEnvelope<{ response: string }>;
      expect(body.success).toBe(true);
      expect(body.data.response).toBe("AI chat answer");

      expect(captured.payload).not.toBeNull();
      expect(captured.payload?.project_id).toBe("project-alpha");
      expect(captured.payload?.user_id).toBe("user-alice");
      expect(captured.payload?.root_directory).toBe("packages/core");
      expect(captured.payload?.team_id).toBe("org-alpha");
    });

    it("rejects request when supplied project_id mismatches repository project with 403", async () => {
      mockDbRepos["tenant-a/repo"] = {
        id: "repo-1",
        projectId: "project-alpha",
        userId: "user-alice",
        rootDirectory: "packages/core",
      };
      mockUserProjects["user-alice"] = new Set(["project-alpha"]);

      const res = await testApp.request("/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer token-alice",
        },
        body: JSON.stringify({
          message: "Explain architecture",
          repo_id: "tenant-a/repo",
          project_id: "mismatched-project-id",
        }),
      });

      expect(res.status).toBe(403);
      const body = (await res.json()) as ErrorEnvelope;
      expect(body.success).toBe(false);
      expect(body.error.code).toBe("FORBIDDEN");
      expect(body.error.message).toContain(
        "does not match repository's assigned project",
      );
    });

    it("verifies and forwards payloads across curated agent endpoints", async () => {
      mockDbRepos["tenant-a/repo"] = {
        id: "repo-1",
        projectId: "project-alpha",
        userId: "user-alice",
        rootDirectory: "src",
      };
      mockUserProjects["user-alice"] = new Set(["project-alpha"]);

      const curatedEndpoints = [
        "/investigate",
        "/issue/analyze",
        "/doc/generate",
        "/code/plan",
        "/code/execute",
      ];

      for (const endpoint of curatedEndpoints) {
        const captured: { payload: Record<string, unknown> | null } = {
          payload: null,
        };
        mockFetch((_url, init) => {
          if (typeof init?.body === "string") {
            captured.payload = JSON.parse(init.body) as Record<
              string,
              unknown
            >;
          }
          return Promise.resolve(
            new Response(JSON.stringify({ ok: true, endpoint }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            }),
          );
        });

        const res = await testApp.request(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer token-alice",
          },
          body: JSON.stringify({ repo_id: "tenant-a/repo", prompt: "run task" }),
        });

        expect(res.status).toBe(200);
        const body = (await res.json()) as SuccessEnvelope<{
          ok: boolean;
          endpoint: string;
        }>;
        expect(body.success).toBe(true);
        expect(body.data.endpoint).toBe(endpoint);
        expect(captured.payload?.project_id).toBe("project-alpha");
        expect(captured.payload?.user_id).toBe("user-alice");
      }
    });

    it("allows GET /graph-report for authorized user and queries AI service", async () => {
      mockDbRepos["tenant-a/repo"] = {
        id: "repo-1",
        projectId: "project-alpha",
        userId: "user-alice",
        rootDirectory: "packages/core",
      };
      mockUserProjects["user-alice"] = new Set(["project-alpha"]);

      let requestedUrl = "";
      mockFetch((url) => {
        requestedUrl = url;
        return Promise.resolve(
          new Response(JSON.stringify({ nodes: [], edges: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      });

      const res = await testApp.request(
        "/graph-report/tenant-a/repo?branch=dev",
        {
          method: "GET",
          headers: {
            Authorization: "Bearer token-alice",
          },
        },
      );

      expect(res.status).toBe(200);
      const body = (await res.json()) as SuccessEnvelope<{
        nodes: unknown[];
        edges: unknown[];
      }>;
      expect(body.success).toBe(true);
      expect(body.data.nodes).toEqual([]);
      expect(requestedUrl).toContain(
        "/api/graph-report/tenant-a%2Frepo?branch=dev",
      );
    });
  });

  describe("Slice 6: Direct verifyAndEnrichTenancy Unit Seam", () => {
    it("throws UnauthorizedError (401) when user is missing or undefined", async () => {
      await expect(
        verifyAndEnrichTenancy({ repo_id: "any/repo" }, undefined),
      ).rejects.toBeInstanceOf(UnauthorizedError);
    });

    it("throws ForbiddenError (403) when repository does not exist", async () => {
      mockDbRepos = {};
      const user = { id: "user-alice" };
      await expect(
        verifyAndEnrichTenancy({ repo_id: "missing/repo" }, user),
      ).rejects.toBeInstanceOf(ForbiddenError);
    });

    it("throws ForbiddenError (403) when user is not a member of project", async () => {
      mockDbRepos["repo/secret"] = {
        id: "repo-secret",
        projectId: "proj-secret",
        userId: "owner-bob",
        rootDirectory: null,
      };
      mockUserProjects["user-alice"] = new Set(["proj-public"]);
      const user = { id: "user-alice" };

      await expect(
        verifyAndEnrichTenancy({ repo_id: "repo/secret" }, user),
      ).rejects.toBeInstanceOf(ForbiddenError);
    });

    it("successfully enriches tenancy when verified", async () => {
      mockDbRepos["repo/allowed"] = {
        id: "repo-allowed",
        projectId: "proj-allowed",
        userId: "owner-alice",
        rootDirectory: "subfolder",
      };
      mockUserProjects["user-alice"] = new Set(["proj-allowed"]);
      const user = { id: "user-alice" };

      const enriched = await verifyAndEnrichTenancy(
        { repo_id: "repo/allowed", message: "hi" },
        user,
      );

      expect(enriched.project_id).toBe("proj-allowed");
      expect(enriched.user_id).toBe("user-alice");
      expect(enriched.root_directory).toBe("subfolder");
      expect(enriched.team_id).toBe("org-alpha");
      expect(enriched.message).toBe("hi");
    });

    it("resolves duplicate repo fullName strictly within caller's org membership", async () => {
      mockDbRepoRows = [
        {
          id: "repo-alice",
          fullName: "shared/monorepo",
          projectId: "project-alpha",
          userId: "user-alice",
          rootDirectory: "apps/alice",
          organizationId: "org-alpha",
        },
        {
          id: "repo-bob",
          fullName: "shared/monorepo",
          projectId: "project-beta",
          userId: "user-bob",
          rootDirectory: "apps/bob",
          organizationId: "org-beta",
        },
      ];
      mockProjectOrgs = {
        "project-alpha": "org-alpha",
        "project-beta": "org-beta",
      };
      mockUserMemberships["user-bob"] = [
        { organizationId: "org-beta", role: "MEMBER" },
      ];
      mockUserProjects["user-bob"] = new Set(["project-beta"]);

      const enriched = await verifyAndEnrichTenancy(
        { repo_id: "shared/monorepo", message: "status" },
        { id: "user-bob" },
      );

      expect(enriched.project_id).toBe("project-beta");
      expect(enriched.team_id).toBe("org-beta");
      expect(enriched.user_id).toBe("user-bob");
      expect(enriched.root_directory).toBe("apps/bob");
    });
  });

  describe("Slice 7: Outbound Internal Service Authentication Header Forwarding", () => {
    beforeEach(() => {
      mockDbRepos["tenant-a/repo"] = {
        id: "repo-1",
        projectId: "project-alpha",
        userId: "user-alice",
        rootDirectory: "src",
      };
      mockUserProjects["user-alice"] = new Set(["project-alpha"]);
    });

    async function assertInternalAuthAttached(
      action: () => Response | Promise<Response>,
    ) {
      let forwardedHeaders: Headers | null = null;
      let forwardedUrl = "";
      let forwardedMethod = "GET";
      let forwardedBody: string | Uint8Array | ArrayBuffer | null = null;
      mockFetch((url, init) => {
        forwardedUrl = url;
        forwardedMethod = (init?.method || "GET").toUpperCase();
        forwardedBody =
          typeof init?.body === "string" || init?.body instanceof Uint8Array || init?.body instanceof ArrayBuffer
            ? init.body
            : null;
        forwardedHeaders = new Headers(init?.headers);
        const isStream = url.includes("/stream");
        return Promise.resolve(
          new Response(
            isStream ? "data: ok\n\n" : JSON.stringify({ ok: true }),
            {
              status: 200,
              headers: {
                "Content-Type": isStream
                  ? "text/event-stream"
                  : "application/json",
              },
            },
          ),
        );
      });

      const res = await action();
      expect(res.status).toBe(200);
      expect(forwardedHeaders).not.toBeNull();
      const internalToken = forwardedHeaders!.get(INTERNAL_AUTH_HEADER);
      expect(internalToken).toBeDefined();
      expect(internalToken).not.toBeNull();
      const parsedForwardedUrl = new URL(forwardedUrl);
      const verification = await verifyInternalServiceToken(internalToken!, {
        method: forwardedMethod,
        path: parsedForwardedUrl.pathname,
        query: parsedForwardedUrl.search,
        body: forwardedBody,
      });
      expect(verification.valid).toBe(true);
    }

    it("attaches valid X-Gitami-Internal-Auth token to GET /repos proxy request", async () => {
      await assertInternalAuthAttached(() =>
        testApp.request("/repos", {
          method: "GET",
          headers: { Authorization: "Bearer token-alice" },
        }),
      );
    });

    it("attaches valid X-Gitami-Internal-Auth token to GET /config proxy request", async () => {
      await assertInternalAuthAttached(() =>
        testApp.request("/config", {
          method: "GET",
          headers: { Authorization: "Bearer token-alice" },
        }),
      );
    });

    it("attaches valid X-Gitami-Internal-Auth token to prompts management endpoints", async () => {
      const endpoints: Array<{
        path: string;
        method: string;
        body?: Record<string, unknown>;
      }> = [
        { path: "/prompts", method: "GET" },
        { path: "/prompts/system", method: "GET" },
        {
          path: "/prompts/system",
          method: "PUT",
          body: { content: "new prompt" },
        },
        { path: "/prompts/system/reset", method: "POST" },
      ];

      for (const ep of endpoints) {
        await assertInternalAuthAttached(() =>
          testApp.request(ep.path, {
            method: ep.method,
            headers: {
              "Content-Type": "application/json",
              Authorization: "Bearer token-alice",
            },
            body: ep.body ? JSON.stringify(ep.body) : undefined,
          }),
        );
      }
    });

    it("attaches valid X-Gitami-Internal-Auth token to GET /graph-report proxy call", async () => {
      await assertInternalAuthAttached(() =>
        testApp.request("/graph-report/tenant-a/repo", {
          method: "GET",
          headers: { Authorization: "Bearer token-alice" },
        }),
      );
    });

    it("attaches valid X-Gitami-Internal-Auth token to POST /chat and /chat/stream proxy calls", async () => {
      // POST /chat
      await assertInternalAuthAttached(() =>
        testApp.request("/chat", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer token-alice",
          },
          body: JSON.stringify({
            message: "hello",
            repo_id: "tenant-a/repo",
          }),
        }),
      );

      // POST /chat/stream
      await assertInternalAuthAttached(() =>
        testApp.request("/chat/stream", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer token-alice",
          },
          body: JSON.stringify({
            message: "hello",
            repo_id: "tenant-a/repo",
          }),
        }),
      );
    });

    it("attaches valid X-Gitami-Internal-Auth token across all curated agent endpoints", async () => {
      const endpoints = [
        "/investigate",
        "/issue/analyze",
        "/doc/generate",
        "/code/plan",
        "/code/execute",
      ];

      for (const endpoint of endpoints) {
        await assertInternalAuthAttached(() =>
          testApp.request(endpoint, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: "Bearer token-alice",
            },
            body: JSON.stringify({
              repo_id: "tenant-a/repo",
              query: "investigate",
            }),
          }),
        );
      }
    });
  });

  describe("Slice 8: Gateway Resiliency Circuit Breaker Guard", () => {
    beforeEach(() => {
      mockDbRepos["tenant-a/repo"] = {
        id: "repo-1",
        projectId: "project-alpha",
        userId: "user-alice",
        rootDirectory: "src",
      };
      mockUserProjects["user-alice"] = new Set(["project-alpha"]);
      aiCircuitBreaker.reset();
    });

    it("trips circuit breaker to OPEN after 5 consecutive downstream network failures and fast-fails with 503", async () => {
      let fetchAttemptCount = 0;
      mockFetch(() => {
        fetchAttemptCount++;
        return Promise.reject(
          new Error("Downstream connection refused (ECONNREFUSED)"),
        );
      });

      // Make 5 requests that fail with network errors
      for (let i = 1; i <= 5; i++) {
        const res = await testApp.request("/chat", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer token-alice",
          },
          body: JSON.stringify({
            message: `msg ${i}`,
            repo_id: "tenant-a/repo",
          }),
        });
        expect(res.status).toBe(502);
        const body = (await res.json()) as ErrorEnvelope;
        expect(body.success).toBe(false);
        expect(body.error.code).toBe("EXTERNAL_SERVICE_ERROR");
      }

      expect(fetchAttemptCount).toBe(5);
      expect(aiCircuitBreaker.getState()).toBe("OPEN");

      // 6th request must immediately fast-fail with HTTP 503 WITHOUT calling fetch
      const fastFailRes = await testApp.request("/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer token-alice",
        },
        body: JSON.stringify({ message: "msg 6", repo_id: "tenant-a/repo" }),
      });

      expect(fastFailRes.status).toBe(503);
      const body = (await fastFailRes.json()) as ErrorEnvelope;
      expect(body.success).toBe(false);
      expect(body.error.code).toBe("SERVICE_UNAVAILABLE");
      expect(body.error.message).toContain("circuit breaker is OPEN");

      // Fetch count should STILL be 5 (network call was bypassed)
      expect(fetchAttemptCount).toBe(5);
    });

    it("guards GET proxy endpoints like /repos with circuit breaker fast-failing with 503", async () => {
      mockFetch(() => Promise.reject(new Error("AI service timeout")));

      for (let i = 0; i < 5; i++) {
        const res = await testApp.request("/repos", {
          method: "GET",
          headers: { Authorization: "Bearer token-alice" },
        });
        expect(res.status).toBe(502);
      }

      expect(aiCircuitBreaker.getState()).toBe("OPEN");

      // 6th call returns 503
      const res = await testApp.request("/repos", {
        method: "GET",
        headers: { Authorization: "Bearer token-alice" },
      });
      expect(res.status).toBe(503);
      const body = (await res.json()) as ErrorEnvelope;
      expect(body.success).toBe(false);
      expect(body.error.code).toBe("SERVICE_UNAVAILABLE");
      expect(body.error.message).toContain("circuit breaker is OPEN");
    });
  });

  describe("Slice 9: Intelligence Repos Scoping & Prompt RBAC", () => {
    it("filters GET /repos strictly to caller's accessible repositories", async () => {
      mockDbRepos["alice/app"] = {
        id: "repo-a",
        projectId: "project-alpha",
        userId: "user-alice",
        rootDirectory: null,
      };
      mockFetch(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              repos: ["alice/app", "other-tenant/secret"],
              graph_repos: ["alice/app", "other-tenant/secret"],
              vector_count: 42,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        ),
      );

      const aliceRes = await testApp.request("/repos", {
        method: "GET",
        headers: { Authorization: "Bearer token-alice" },
      });
      expect(aliceRes.status).toBe(200);
      const aliceBody = (await aliceRes.json()) as SuccessEnvelope<{
        repos: string[];
        graph_repos: string[];
        vector_count: number;
      }>;
      expect(aliceBody.data.repos).toEqual(["alice/app"]);
      expect(aliceBody.data.graph_repos).toEqual(["alice/app"]);

      const bobRes = await testApp.request("/repos", {
        method: "GET",
        headers: { Authorization: "Bearer token-bob" },
      });
      expect(bobRes.status).toBe(200);
      const bobBody = (await bobRes.json()) as SuccessEnvelope<{
        repos: string[];
        graph_repos: string[];
        vector_count: number;
      }>;
      expect(bobBody.data.repos).toEqual([]);
      expect(bobBody.data.graph_repos).toEqual([]);
      expect(bobBody.data.vector_count).toBe(0);
    });

    it("denies users without org membership on GET /prompts and non-owners on PUT/POST reset", async () => {
      const bobRead = await testApp.request("/prompts/react_agent", {
        method: "GET",
        headers: { Authorization: "Bearer token-bob" },
      });
      expect(bobRead.status).toBe(403);

      mockUserMemberships["user-bob"] = [{ organizationId: "org-beta", role: "MEMBER" }];
      const bobMemberRead = await testApp.request("/prompts/react_agent", {
        method: "GET",
        headers: { Authorization: "Bearer token-bob" },
      });
      expect(bobMemberRead.status).toBe(200);

      const bobWrite = await testApp.request("/prompts/react_agent", {
        method: "PUT",
        headers: {
          Authorization: "Bearer token-bob",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ text: "hijacked" }),
      });
      expect(bobWrite.status).toBe(403);

      const bobReset = await testApp.request("/prompts/react_agent/reset", {
        method: "POST",
        headers: { Authorization: "Bearer token-bob" },
      });
      expect(bobReset.status).toBe(403);
    });
  });
});
