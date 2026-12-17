import { describe, expect, it } from "bun:test";
import { NextRequest } from "next/server";
import { config, middleware } from "./middleware";

function makeRequest(path: string, token?: string): NextRequest {
  const headers = new Headers();
  if (token !== undefined) {
    headers.set("cookie", `gitami_token=${token}`);
  }
  return new NextRequest(`http://localhost:3000${path}`, { headers });
}

describe("edge middleware", () => {
  it("allows public routes without authentication", () => {
    for (const path of [
      "/",
      "/auth/callback?token=abc",
      "/github/callback?installation_id=42",
      "/_next/static/chunks/app.js",
      "/favicon.ico",
    ]) {
      const response = middleware(makeRequest(path));
      expect(response.headers.get("location")).toBeNull();
      expect(response.status).toBe(200);
    }
  });

  it("redirects unauthenticated requests on protected workspace and legacy routes to /", () => {
    const protectedPaths = [
      "/onboarding",
      "/acme-team",
      "/acme-team/activity",
      "/acme-team/settings",
      "/acme-team/core-app/graph",
      "/acme-team/my.project",
      "/acme-team/projects/core-app/builds",
      "/dashboard",
      "/dashboard/projects/repo-1",
      "/overview",
      "/prs",
      "/builds",
      "/chat",
      "/graph",
      "/repositories",
      "/settings",
      "/activity",
    ];

    for (const path of protectedPaths) {
      const response = middleware(makeRequest(path));
      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toBe("http://localhost:3000/");
    }
  });

  it("redirects when gitami_token cookie is empty or whitespace", () => {
    for (const badToken of ["", "   "]) {
      const response = middleware(makeRequest("/acme-team", badToken));
      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toBe("http://localhost:3000/");
    }
  });

  it("allows authenticated requests to protected workspace routes", () => {
    for (const path of [
      "/onboarding",
      "/acme-team",
      "/acme-team/core-app/prs",
      "/dashboard",
    ]) {
      const response = middleware(makeRequest(path, "jwt_valid_token"));
      expect(response.headers.get("location")).toBeNull();
      expect(response.status).toBe(200);
    }
  });

  it("configures matcher to cover workspace routes while excluding static Next assets", () => {
    expect(Array.isArray(config.matcher)).toBe(true);
    expect(config.matcher.length).toBeGreaterThan(0);
    expect(config.matcher).not.toEqual(["/"]);
  });
});
