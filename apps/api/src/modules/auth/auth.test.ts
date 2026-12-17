import { describe, expect, it } from "bun:test";
import { Hono } from "hono";
import { StatusCodes } from "http-status-codes";
import type { User } from "@/db/schema";
import { createAuthMiddleware } from "@/middlewares/auth.middleware";
import { createErrorHandler } from "@/middlewares/error.middleware";
import { createAuthRouter } from "@/modules/auth/auth.routes";
import { AuthService } from "@/modules/auth/auth.service";
import type { AuthDatabase } from "@/modules/auth/auth.types";

const TEST_JWT_SECRET = "test-jwt-secret-must-be-at-least-32-chars";

function makeUser(overrides: Partial<User> = {}): User {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    id: "user-123",
    githubId: "4242",
    username: "octocat",
    email: "octocat@github.com",
    avatarUrl: "https://avatars.githubusercontent.com/u/4242",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

interface MockDbState {
  existingUser?: User;
  insertedValues?: Record<string, unknown>;
  updatedValues?: Record<string, unknown>;
  returnedUser?: User;
}

function createMockDb(state: MockDbState): AuthDatabase {
  const mockDb = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => (state.existingUser ? [state.existingUser] : []),
        }),
      }),
    }),
    update: () => ({
      set: (values: Record<string, unknown>) => {
        state.updatedValues = values;
        return {
          where: () => ({
            returning: async () =>
              state.returnedUser ? [state.returnedUser] : [],
          }),
        };
      },
    }),
    insert: () => ({
      values: (values: Record<string, unknown>) => {
        state.insertedValues = values;
        return {
          returning: async () =>
            state.returnedUser ? [state.returnedUser] : [],
        };
      },
    }),
  };

  return mockDb as unknown as AuthDatabase;
}

function createOAuthFetchMock(user: User, accessToken = "gho_token"): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input);
    if (url === "https://github.com/login/oauth/access_token") {
      return new Response(JSON.stringify({ access_token: accessToken }), {
        status: 200,
      });
    }
    return new Response(
      JSON.stringify({
        id: Number(user.githubId),
        login: user.username,
        avatar_url: user.avatarUrl,
        email: user.email,
      }),
      { status: 200 },
    );
  }) as unknown as typeof fetch;
}

function createTestAuthService(
  options: {
    dbState?: MockDbState;
    fetchFn?: typeof fetch;
    jwtSecret?: string;
  } = {},
) {
  return new AuthService({
    db: createMockDb(options.dbState ?? {}),
    fetchFn: options.fetchFn,
    jwtSecret: options.jwtSecret ?? TEST_JWT_SECRET,
    githubClientId: "gh-client-id",
    githubClientSecret: "gh-client-secret",
    githubOAuthRedirectUri: "http://localhost:5000/api/v1/auth/github/callback",
  });
}

function createTestApp(service: AuthService, userForAuth: User | null = null) {
  const app = new Hono();
  app.onError(
    createErrorHandler({
      nodeEnv: "production",
      logger: { warn: () => {}, error: () => {} },
    }),
  );

  const testAuthMiddleware = createAuthMiddleware({
    verifySessionToken: (token) => service.verifySessionToken(token),
    getUserById: async (id) =>
      userForAuth && userForAuth.id === id ? userForAuth : null,
  });

  const router = createAuthRouter(service, {
    authMiddleware: testAuthMiddleware,
    frontendUrl: "http://localhost:3000",
  });

  app.route("/auth", router);
  return app;
}

describe("Auth Module", () => {
  describe("AuthService", () => {
    it("builds GitHub OAuth authorize URL with and without state", () => {
      const service = createTestAuthService();

      const withState = new URL(service.getOAuthAuthorizeUrl("csrf-123"));
      expect(withState.origin + withState.pathname).toBe(
        "https://github.com/login/oauth/authorize",
      );
      expect(withState.searchParams.get("client_id")).toBe("gh-client-id");
      expect(withState.searchParams.get("redirect_uri")).toBe(
        "http://localhost:5000/api/v1/auth/github/callback",
      );
      expect(withState.searchParams.get("scope")).toBe("read:user user:email");
      expect(withState.searchParams.get("prompt")).toBe("select_account");
      expect(withState.searchParams.get("state")).toBe("csrf-123");

      const withoutState = new URL(service.getOAuthAuthorizeUrl());
      expect(withoutState.searchParams.get("state")).toBeNull();
    });

    it("exchanges OAuth code for an access token and rejects GitHub errors", async () => {
      const successFetch = (async () =>
        new Response(JSON.stringify({ access_token: "gho_valid_token" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })) as unknown as typeof fetch;

      const service = createTestAuthService({ fetchFn: successFetch });
      const token = await service.exchangeCodeForToken("auth-code-1");
      expect(token).toBe("gho_valid_token");

      const errorFetch = (async () =>
        new Response(
          JSON.stringify({
            error: "bad_verification_code",
            error_description: "The code passed is incorrect or expired.",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )) as unknown as typeof fetch;

      const failingService = createTestAuthService({ fetchFn: errorFetch });
      await expect(
        failingService.exchangeCodeForToken("expired-code"),
      ).rejects.toThrow("The code passed is incorrect or expired.");
    });

    it("fetches GitHub user profile and falls back to primary /user/emails", async () => {
      const fetchFn = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url === "https://api.github.com/user") {
          return new Response(
            JSON.stringify({
              id: 99,
              login: "ada",
              avatar_url: "https://avatars.githubusercontent.com/u/99",
              email: null,
            }),
            { status: 200 },
          );
        }
        if (url === "https://api.github.com/user/emails") {
          return new Response(
            JSON.stringify([
              { email: "secondary@example.com", primary: false },
              { email: "primary@example.com", primary: true },
            ]),
            { status: 200 },
          );
        }
        return new Response("Not Found", { status: 404 });
      }) as unknown as typeof fetch;

      const service = createTestAuthService({ fetchFn });
      const profile = await service.fetchGitHubUserProfile("gho_token");

      expect(profile).toEqual({
        githubId: "99",
        username: "ada",
        avatarUrl: "https://avatars.githubusercontent.com/u/99",
        email: "primary@example.com",
      });
    });

    it("upserts new and existing users", async () => {
      const createdUser = makeUser({ id: "new-user" });
      const insertState: MockDbState = { returnedUser: createdUser };
      const insertService = createTestAuthService({ dbState: insertState });

      const inserted = await insertService.upsertUser({
        githubId: "4242",
        username: "octocat",
        avatarUrl: "https://avatars.githubusercontent.com/u/4242",
        email: "octocat@github.com",
      });
      expect(inserted.id).toBe("new-user");
      expect(insertState.insertedValues?.githubId).toBe("4242");

      const existing = makeUser({ email: "keep@github.com" });
      const updatedUser = makeUser({ username: "octocat-v2", email: "keep@github.com" });
      const updateState: MockDbState = {
        existingUser: existing,
        returnedUser: updatedUser,
      };
      const updateService = createTestAuthService({ dbState: updateState });

      const updated = await updateService.upsertUser({
        githubId: "4242",
        username: "octocat-v2",
        avatarUrl: "https://avatars.githubusercontent.com/u/4242",
      });
      expect(updated.username).toBe("octocat-v2");
      expect(updateState.updatedValues?.email).toBe("keep@github.com");
    });

    it("signs and verifies JWT session tokens and rejects tampered tokens", async () => {
      const service = createTestAuthService();
      const token = await service.signSessionToken("user-123");

      expect(await service.verifySessionToken(token)).toBe("user-123");
      expect(await service.verifySessionToken(`${token}tampered`)).toBeNull();

      const otherSecretService = createTestAuthService({
        jwtSecret: "another-secret-that-is-also-over-32-characters",
      });
      expect(await otherSecretService.verifySessionToken(token)).toBeNull();
    });

    it("handles full OAuth callback flow and fetches users by ID or GitHub ID", async () => {
      const user = makeUser();
      const fetchFn = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url === "https://github.com/login/oauth/access_token") {
          return new Response(JSON.stringify({ access_token: "gho_abc" }), {
            status: 200,
          });
        }
        if (url === "https://api.github.com/user") {
          return new Response(
            JSON.stringify({
              id: 4242,
              login: "octocat",
              avatar_url: user.avatarUrl,
              email: user.email,
            }),
            { status: 200 },
          );
        }
        return new Response("Not Found", { status: 404 });
      }) as unknown as typeof fetch;

      const service = createTestAuthService({
        dbState: { existingUser: user, returnedUser: user },
        fetchFn,
      });

      const result = await service.handleCallback("oauth-code");
      expect(result.user.id).toBe(user.id);
      expect(await service.verifySessionToken(result.token)).toBe(user.id);
      expect((await service.getUserById(user.id))?.id).toBe(user.id);
      expect((await service.getUserByGithubId(user.githubId))?.githubId).toBe(
        user.githubId,
      );
    });
  });

  describe("Auth Routes (app.request)", () => {
    it("GET /auth/github redirects to GitHub OAuth authorize URL", async () => {
      const service = createTestAuthService();
      const app = createTestApp(service);

      const res = await app.request("/auth/github");
      expect(res.status).toBe(StatusCodes.MOVED_TEMPORARILY);

      const location = res.headers.get("Location");
      expect(location).toBeTruthy();
      const redirectUrl = new URL(location!);
      expect(redirectUrl.origin + redirectUrl.pathname).toBe(
        "https://github.com/login/oauth/authorize",
      );
      expect(redirectUrl.searchParams.get("client_id")).toBe("gh-client-id");
      expect(redirectUrl.searchParams.get("state")).toBeTruthy();
    });

    it("GET /auth/github/callback returns 400 ApiResponse when GitHub returns an error param", async () => {
      const service = createTestAuthService();
      const app = createTestApp(service);

      const res = await app.request(
        "/auth/github/callback?error=access_denied&error_description=User+cancelled",
      );
      expect(res.status).toBe(StatusCodes.BAD_REQUEST);

      const body = (await res.json()) as {
        success: boolean;
        error: { code: string; message: string };
      };
      expect(body).toEqual({
        success: false,
        error: {
          code: "OAUTH_ERROR",
          message: "User cancelled",
        },
      });
    });

    it("GET /auth/github/callback returns 400 ApiResponse when code is missing", async () => {
      const service = createTestAuthService();
      const app = createTestApp(service);

      const res = await app.request("/auth/github/callback");
      expect(res.status).toBe(StatusCodes.BAD_REQUEST);

      const body = (await res.json()) as {
        success: boolean;
        error: { code: string; message: string };
      };
      expect(body.success).toBe(false);
      expect(body.error.code).toBe("MISSING_OAUTH_CODE");
    });

    it("GET /auth/github/callback returns 422 ValidationError when code query param is empty", async () => {
      const service = createTestAuthService();
      const app = createTestApp(service);

      const res = await app.request("/auth/github/callback?code=");
      expect(res.status).toBe(StatusCodes.UNPROCESSABLE_ENTITY);

      const body = (await res.json()) as {
        success: boolean;
        error: { code: string };
      };
      expect(body.success).toBe(false);
      expect(body.error.code).toBe("VALIDATION_ERROR");
    });

    it("GET /auth/github/callback returns ApiResponse JSON when Accept includes application/json", async () => {
      const user = makeUser();
      const service = createTestAuthService({
        dbState: { existingUser: user, returnedUser: user },
        fetchFn: createOAuthFetchMock(user, "gho_json"),
      });
      const app = createTestApp(service);

      const res = await app.request("/auth/github/callback?code=valid-code", {
        headers: { Accept: "application/json" },
      });
      expect(res.status).toBe(StatusCodes.OK);

      const body = (await res.json()) as {
        success: boolean;
        data: { user: { id: string }; token: string };
      };
      expect(body.success).toBe(true);
      expect(body.data.user.id).toBe(user.id);
      expect(await service.verifySessionToken(body.data.token)).toBe(user.id);
    });

    it("GET /auth/github/callback redirects to frontend callback with token for browser requests", async () => {
      const user = makeUser();
      const service = createTestAuthService({
        dbState: { existingUser: user, returnedUser: user },
        fetchFn: createOAuthFetchMock(user, "gho_web"),
      });
      const app = createTestApp(service);

      const res = await app.request("/auth/github/callback?code=valid-code");
      expect(res.status).toBe(StatusCodes.MOVED_TEMPORARILY);

      const location = res.headers.get("Location");
      expect(location).toBeTruthy();
      const redirectUrl = new URL(location!);
      expect(redirectUrl.origin + redirectUrl.pathname).toBe(
        "http://localhost:3000/auth/callback",
      );
      const token = redirectUrl.searchParams.get("token");
      expect(token).toBeTruthy();
      expect(await service.verifySessionToken(token!)).toBe(user.id);
    });

    it("GET /auth/me rejects unauthenticated requests with 401 and returns normalized user when authenticated", async () => {
      const user = makeUser();
      const service = createTestAuthService();
      const app = createTestApp(service, user);

      const unauthRes = await app.request("/auth/me");
      expect(unauthRes.status).toBe(StatusCodes.UNAUTHORIZED);

      const token = await service.signSessionToken(user.id);
      const authRes = await app.request("/auth/me", {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(authRes.status).toBe(StatusCodes.OK);

      const body = (await authRes.json()) as {
        success: boolean;
        data: {
          user: {
            id: string;
            avatar_url: string;
            github_id: string;
            name: string;
          };
        };
      };
      expect(body.success).toBe(true);
      expect(body.data.user.id).toBe(user.id);
      expect(body.data.user.avatar_url).toBe(user.avatarUrl);
      expect(body.data.user.github_id).toBe(user.githubId);
      expect(body.data.user.name).toBe(user.username);
    });

    it("POST /auth/logout rejects unauthenticated requests with 401 and returns ApiResponse when authenticated", async () => {
      const user = makeUser();
      const service = createTestAuthService();
      const app = createTestApp(service, user);

      const unauthRes = await app.request("/auth/logout", { method: "POST" });
      expect(unauthRes.status).toBe(StatusCodes.UNAUTHORIZED);

      const token = await service.signSessionToken(user.id);
      const authRes = await app.request("/auth/logout", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(authRes.status).toBe(StatusCodes.OK);

      const body = (await authRes.json()) as {
        success: boolean;
        data: null;
        message: string;
      };
      expect(body).toEqual({
        success: true,
        data: null,
        message: "Logged out successfully",
      });
    });
  });
});
