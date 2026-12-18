process.env.DB_URL = "postgres://fake:fake@localhost:5432/fake";

import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { fetchAIService, getAIServiceUrl } from "@/utils/ai-client";
import { aiCircuitBreaker } from "@/utils/circuit-breaker";
import { INTERNAL_AUTH_HEADER, verifyInternalServiceToken } from "@/utils/internal-auth";

describe("AI Service Client Seam", () => {
  const originalFetch = globalThis.fetch;
  const originalEnvUrl = process.env.AI_SERVICE_URL;

  beforeEach(() => {
    aiCircuitBreaker.reset();
    delete process.env.AI_SERVICE_URL;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalEnvUrl !== undefined) {
      process.env.AI_SERVICE_URL = originalEnvUrl;
    } else {
      delete process.env.AI_SERVICE_URL;
    }
    aiCircuitBreaker.reset();
  });

  it("normalizes localhost to 127.0.0.1 and strips trailing slashes", () => {
    process.env.AI_SERVICE_URL = "http://localhost:8000/";
    expect(getAIServiceUrl()).toBe("http://127.0.0.1:8000");
  });

  it("attaches valid X-Gitami-Internal-Auth header to outbound requests", async () => {
    let capturedUrl = "";
    let capturedHeaders: Headers | undefined;

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedHeaders = new Headers(init?.headers);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const res = await fetchAIService("/api/repos", { method: "GET" });
    expect(res.status).toBe(200);
    expect(capturedUrl).toBe("http://127.0.0.1:8000/api/repos");

    const token = capturedHeaders?.get(INTERNAL_AUTH_HEADER);
    expect(token).toBeTruthy();
    const verification = await verifyInternalServiceToken(token!, {
      method: "GET",
      path: "/api/repos",
    });
    expect(verification.valid).toBe(true);
  });

  it("allows long-running jobs to bypass the interactive circuit breaker", async () => {
    globalThis.fetch = (async () => {
      throw new Error("Transient stream error");
    }) as unknown as typeof fetch;

    for (let i = 0; i < 6; i++) {
      await expect(
        fetchAIService("/api/ingest", { method: "POST" }, { useCircuitBreaker: false }),
      ).rejects.toThrow("Transient stream error");
    }

    // Interactive circuit breaker should still be CLOSED
    expect(aiCircuitBreaker.getState()).toBe("CLOSED");
  });
});
