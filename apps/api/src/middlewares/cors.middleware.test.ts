import { describe, expect, it } from "bun:test";
import { Hono } from "hono";
import { StatusCodes } from "http-status-codes";
import { createCorsMiddleware } from "@/middlewares/cors.middleware";

describe("Strict CORS Middleware", () => {
  it("allows configured FRONTEND_URL in both development and production", async () => {
    const app = new Hono();
    app.use(
      "*",
      createCorsMiddleware({
        frontendUrl: "https://app.gitami.dev",
        nodeEnv: "production",
      }),
    );
    app.get("/ping", (c) => c.json({ ok: true }));

    const res = await app.request("/ping", {
      headers: { Origin: "https://app.gitami.dev" },
    });

    expect(res.status).toBe(StatusCodes.OK);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(
      "https://app.gitami.dev",
    );
    expect(res.headers.get("Access-Control-Allow-Credentials")).toBe("true");
  });

  it("rejects unknown origins instead of falling back to FRONTEND_URL", async () => {
    const app = new Hono();
    app.use(
      "*",
      createCorsMiddleware({
        frontendUrl: "https://app.gitami.dev",
        nodeEnv: "development",
      }),
    );
    app.get("/ping", (c) => c.json({ ok: true }));

    const res = await app.request("/ping", {
      headers: { Origin: "https://evil.example.com" },
    });

    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("allows localhost origins in development but rejects them in production", async () => {
    const devApp = new Hono();
    devApp.use(
      "*",
      createCorsMiddleware({
        frontendUrl: "https://app.gitami.dev",
        nodeEnv: "development",
      }),
    );
    devApp.get("/ping", (c) => c.json({ ok: true }));

    const devLocalhost = await devApp.request("/ping", {
      headers: { Origin: "http://localhost:3001" },
    });
    expect(devLocalhost.headers.get("Access-Control-Allow-Origin")).toBe(
      "http://localhost:3001",
    );

    const devLoopback = await devApp.request("/ping", {
      headers: { Origin: "http://127.0.0.1:3000" },
    });
    expect(devLoopback.headers.get("Access-Control-Allow-Origin")).toBe(
      "http://127.0.0.1:3000",
    );

    const prodApp = new Hono();
    prodApp.use(
      "*",
      createCorsMiddleware({
        frontendUrl: "https://app.gitami.dev",
        nodeEnv: "production",
      }),
    );
    prodApp.get("/ping", (c) => c.json({ ok: true }));

    const prodLocalhost = await prodApp.request("/ping", {
      headers: { Origin: "http://localhost:3000" },
    });
    expect(prodLocalhost.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("handles preflight OPTIONS for allowed origins and omits header when Origin is absent", async () => {
    const app = new Hono();
    app.use(
      "*",
      createCorsMiddleware({
        frontendUrl: "https://app.gitami.dev",
        nodeEnv: "production",
      }),
    );
    app.get("/ping", (c) => c.json({ ok: true }));

    const preflightAllowed = await app.request("/ping", {
      method: "OPTIONS",
      headers: {
        Origin: "https://app.gitami.dev",
        "Access-Control-Request-Method": "POST",
      },
    });
    expect(preflightAllowed.status).toBe(StatusCodes.NO_CONTENT);
    expect(preflightAllowed.headers.get("Access-Control-Allow-Origin")).toBe(
      "https://app.gitami.dev",
    );

    const noOrigin = await app.request("/ping");
    expect(noOrigin.status).toBe(StatusCodes.OK);
    expect(noOrigin.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });
});
