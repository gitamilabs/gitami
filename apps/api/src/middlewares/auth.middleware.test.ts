import { describe, expect, it } from "bun:test";
import { Hono } from "hono";
import { StatusCodes } from "http-status-codes";
import type { User } from "@/db/schema";
import {
  authMiddleware,
  createAuthMiddleware,
  type AuthContextVariables,
} from "@/middlewares/auth.middleware";
import { createErrorHandler } from "@/middlewares/error.middleware";

const mockUser: User = {
  id: "user-123",
  githubId: "gh-123",
  username: "octocat",
  email: "octocat@github.com",
  avatarUrl: "https://avatars.githubusercontent.com/u/1",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
};

function createTestApp(middleware = authMiddleware) {
  const app = new Hono<{ Variables: AuthContextVariables }>();
  app.onError(
    createErrorHandler({
      nodeEnv: "production",
      logger: { warn: () => {}, error: () => {} },
    }),
  );
  app.get("/protected", middleware, (c) => {
    return c.json({ success: true, data: { userId: c.get("user").id } });
  });
  return app;
}

describe("Strict authMiddleware", () => {
  it("authenticates valid Authorization: Bearer <token> header and sets user on context", async () => {
    const middleware = createAuthMiddleware({
      verifySessionToken: async (token) =>
        token === "valid-jwt" ? mockUser.id : null,
      getUserById: async (id) => (id === mockUser.id ? mockUser : null),
    });
    const app = createTestApp(middleware);

    const res = await app.request("/protected", {
      headers: { Authorization: "Bearer valid-jwt" },
    });

    expect(res.status).toBe(StatusCodes.OK);
    expect(await res.json()).toEqual({
      success: true,
      data: { userId: "user-123" },
    });
  });

  it("rejects ?token= query parameter with 401 UnauthorizedError when Authorization header is absent", async () => {
    const middleware = createAuthMiddleware({
      verifySessionToken: async () => mockUser.id,
      getUserById: async () => mockUser,
    });
    const app = createTestApp(middleware);

    const res = await app.request("/protected?token=valid-jwt");

    expect(res.status).toBe(StatusCodes.UNAUTHORIZED);
    const body = (await res.json()) as {
      success: boolean;
      error: { code: string; message: string };
    };
    expect(body.success).toBe(false);
    expect(body.error.code).toBe("UNAUTHORIZED");
  });

  it("throws 401 UnauthorizedError when Authorization header is missing or malformed", async () => {
    const middleware = createAuthMiddleware({
      verifySessionToken: async () => mockUser.id,
      getUserById: async () => mockUser,
    });
    const app = createTestApp(middleware);

    const missingRes = await app.request("/protected");
    expect(missingRes.status).toBe(StatusCodes.UNAUTHORIZED);
    const missingBody = (await missingRes.json()) as {
      success: boolean;
      error: { code: string };
    };
    expect(missingBody.success).toBe(false);
    expect(missingBody.error.code).toBe("UNAUTHORIZED");

    const basicRes = await app.request("/protected", {
      headers: { Authorization: "Basic dXNlcjpwYXNz" },
    });
    expect(basicRes.status).toBe(StatusCodes.UNAUTHORIZED);

    const emptyBearerRes = await app.request("/protected", {
      headers: { Authorization: "Bearer   " },
    });
    expect(emptyBearerRes.status).toBe(StatusCodes.UNAUTHORIZED);
  });

  it("throws 401 UnauthorizedError for invalid or expired tokens", async () => {
    const middleware = createAuthMiddleware({
      verifySessionToken: async () => null,
      getUserById: async () => mockUser,
    });
    const app = createTestApp(middleware);

    const res = await app.request("/protected", {
      headers: { Authorization: "Bearer expired-or-invalid" },
    });

    expect(res.status).toBe(StatusCodes.UNAUTHORIZED);
    const body = (await res.json()) as {
      success: boolean;
      error: { code: string; message: string };
    };
    expect(body.success).toBe(false);
    expect(body.error.code).toBe("UNAUTHORIZED");
    expect(body.error.message).toContain("Invalid or expired");
  });

  it("throws 401 UnauthorizedError when token is valid but user does not exist", async () => {
    const middleware = createAuthMiddleware({
      verifySessionToken: async () => "unknown-user-id",
      getUserById: async () => null,
    });
    const app = createTestApp(middleware);

    const res = await app.request("/protected", {
      headers: { Authorization: "Bearer valid-jwt-unknown-user" },
    });

    expect(res.status).toBe(StatusCodes.UNAUTHORIZED);
    const body = (await res.json()) as {
      success: boolean;
      error: { code: string; message: string };
    };
    expect(body.success).toBe(false);
    expect(body.error.code).toBe("UNAUTHORIZED");
    expect(body.error.message).toContain("User not found");
  });
});
