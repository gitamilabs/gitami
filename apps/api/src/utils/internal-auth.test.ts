import { describe, it, expect, mock } from "bun:test";
import { createHmac } from "node:crypto";
import {
  signInternalServiceToken,
  verifyInternalServiceToken,
  getInternalAuthHeaders,
  fetchWithInternalAuth,
  INTERNAL_AUTH_HEADER,
} from "@/utils/internal-auth";
import { env } from "@/configs/env";

describe("Internal Service Authentication & HMAC Signing", () => {
  const testSecret = "test-secret-key-12345";
  const testTimestamp = 1700000000000;

  it("exports the canonical internal auth header name", () => {
    expect(INTERNAL_AUTH_HEADER).toBe("X-Gitami-Internal-Auth");
  });

  describe("signInternalServiceToken()", () => {
    it("generates a token formatted as <timestamp>.<signature>", async () => {
      const token = await signInternalServiceToken({ secret: testSecret });
      expect(typeof token).toBe("string");
      const parts = token.split(".");
      expect(parts.length).toBe(2);

      const [timestampStr, signature] = parts;
      expect(timestampStr).toBeDefined();
      expect(signature).toBeDefined();

      const timestampNum = parseInt(timestampStr!, 10);
      expect(Number.isFinite(timestampNum)).toBe(true);
      expect(Math.abs(Date.now() - timestampNum)).toBeLessThan(5000);

      // Signature should be 64-character hex string (SHA256 = 32 bytes = 64 hex chars)
      expect(signature).toMatch(/^[a-f0-9]{64}$/);
    });

    it("matches expected HMAC-SHA256 digest against independent Node crypto reference", async () => {
      // Independent source of truth calculation
      const expectedDigest = createHmac("sha256", testSecret)
        .update(testTimestamp.toString())
        .digest("hex");

      const token = await signInternalServiceToken({
        secret: testSecret,
        timestamp: testTimestamp,
      });

      expect(token).toBe(`${testTimestamp}.${expectedDigest}`);
    });

    it("uses env.INTERNAL_API_SECRET by default when no secret override is passed", async () => {
      const now = Date.now();
      const expectedDigest = createHmac("sha256", env.INTERNAL_API_SECRET)
        .update(now.toString())
        .digest("hex");

      const token = await signInternalServiceToken({ timestamp: now });
      expect(token).toBe(`${now}.${expectedDigest}`);
    });
  });

  describe("verifyInternalServiceToken()", () => {
    it("validates a freshly signed token successfully", async () => {
      const now = Date.now();
      const token = await signInternalServiceToken({
        secret: testSecret,
        timestamp: now,
      });

      const result = await verifyInternalServiceToken(token, {
        secret: testSecret,
        currentTime: now + 500,
      });

      expect(result.valid).toBe(true);
      expect(result.reason).toBeUndefined();
    });

    it("rejects token with invalid/tampered signature", async () => {
      const now = Date.now();
      const tamperedToken = `${now}.0000000000000000000000000000000000000000000000000000000000000000`;

      const result = await verifyInternalServiceToken(tamperedToken, {
        secret: testSecret,
        currentTime: now,
      });

      expect(result.valid).toBe(false);
      expect(result.reason).toContain("signature");
    });

    it("rejects token when secret does not match", async () => {
      const now = Date.now();
      const token = await signInternalServiceToken({
        secret: "secret-a",
        timestamp: now,
      });

      const result = await verifyInternalServiceToken(token, {
        secret: "secret-b",
        currentTime: now,
      });

      expect(result.valid).toBe(false);
      expect(result.reason).toContain("signature");
    });

    it("rejects expired token when clock drift exceeds 60,000ms (replay protection)", async () => {
      const pastTime = Date.now() - 65000;
      const expiredToken = await signInternalServiceToken({
        secret: testSecret,
        timestamp: pastTime,
      });

      const result = await verifyInternalServiceToken(expiredToken, {
        secret: testSecret,
        currentTime: Date.now(),
      });

      expect(result.valid).toBe(false);
      expect(result.reason).toContain("expired");
    });

    it("rejects future token when clock drift exceeds 60,000ms", async () => {
      const futureTime = Date.now() + 65000;
      const futureToken = await signInternalServiceToken({
        secret: testSecret,
        timestamp: futureTime,
      });

      const result = await verifyInternalServiceToken(futureToken, {
        secret: testSecret,
        currentTime: Date.now(),
      });

      expect(result.valid).toBe(false);
      expect(result.reason).toContain("expired");
    });

    it("rejects malformed tokens lacking proper separator or non-numeric timestamp", async () => {
      const invalidTokens = [
        "not-a-token",
        "12345",
        "abc.def",
        "123.456.789",
        "",
      ];

      for (const invalid of invalidTokens) {
        const result = await verifyInternalServiceToken(invalid, {
          secret: testSecret,
        });
        expect(result.valid).toBe(false);
        expect(result.reason).toBeDefined();
      }
    });
  });

  describe("getInternalAuthHeaders()", () => {
    it("returns an object containing the X-Gitami-Internal-Auth header with valid token", async () => {
      const headers = await getInternalAuthHeaders({ secret: testSecret });
      expect(headers[INTERNAL_AUTH_HEADER]).toBeDefined();

      const token = headers[INTERNAL_AUTH_HEADER];
      const verification = await verifyInternalServiceToken(token, {
        secret: testSecret,
      });
      expect(verification.valid).toBe(true);
    });
  });

  describe("fetchWithInternalAuth()", () => {
    it("attaches X-Gitami-Internal-Auth header to outgoing fetch requests", async () => {
      let interceptedHeaders: Headers | null = null;
      const originalFetch = globalThis.fetch;
      globalThis.fetch = mock(
        (_url: string | URL | Request, init?: RequestInit) => {
          interceptedHeaders = new Headers(init?.headers);
          return Promise.resolve(new Response(JSON.stringify({ ok: true })));
        },
      ) as unknown as typeof fetch;

      try {
        const response = await fetchWithInternalAuth("http://localhost:8000/api/repos", {
          headers: { "Content-Type": "application/json" },
        }, { secret: testSecret });

        expect(response.status).toBe(200);
        expect(interceptedHeaders).not.toBeNull();
        const token = interceptedHeaders!.get(INTERNAL_AUTH_HEADER);
        expect(token).not.toBeNull();

        const verification = await verifyInternalServiceToken(token!, {
          secret: testSecret,
          method: "GET",
          path: "/api/repos",
        });
        expect(verification.valid).toBe(true);

        const replayWrongPath = await verifyInternalServiceToken(token!, {
          secret: testSecret,
          method: "DELETE",
          path: "/api/repos/foo/bar",
        });
        expect(replayWrongPath.valid).toBe(false);
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it("canonicalizes percent-encoded %2F paths so tokens match ASGI decoded paths", async () => {
      let interceptedHeaders: Headers | null = null;
      const originalFetch = globalThis.fetch;
      globalThis.fetch = mock(
        (_url: string | URL | Request, init?: RequestInit) => {
          interceptedHeaders = new Headers(init?.headers);
          return Promise.resolve(new Response(JSON.stringify({ ok: true })));
        },
      ) as unknown as typeof fetch;

      try {
        await fetchWithInternalAuth(
          "http://localhost:8000/api/graph/AryanRacha%2Frepo?branch=main",
          { method: "GET" },
          { secret: testSecret, timestamp: testTimestamp },
        );

        const token = interceptedHeaders!.get(INTERNAL_AUTH_HEADER)!;
        // ASGI/Starlette decodes %2F -> / in scope["path"]
        const decodedVerification = await verifyInternalServiceToken(token, {
          secret: testSecret,
          currentTime: testTimestamp,
          method: "GET",
          path: "/api/graph/AryanRacha/repo",
          query: "branch=main",
        });
        expect(decodedVerification.valid).toBe(true);

        // Encoded path also matches canonically
        const encodedVerification = await verifyInternalServiceToken(token, {
          secret: testSecret,
          currentTime: testTimestamp,
          method: "GET",
          path: "/api/graph/AryanRacha%2Frepo",
          query: "?branch=main",
        });
        expect(encodedVerification.valid).toBe(true);

        // Missing or tampered query string must fail verification
        const missingQuery = await verifyInternalServiceToken(token, {
          secret: testSecret,
          currentTime: testTimestamp,
          method: "GET",
          path: "/api/graph/AryanRacha/repo",
        });
        expect(missingQuery.valid).toBe(false);

        const tamperedQuery = await verifyInternalServiceToken(token, {
          secret: testSecret,
          currentTime: testTimestamp,
          method: "GET",
          path: "/api/graph/AryanRacha/repo",
          query: "branch=evil",
        });
        expect(tamperedQuery.valid).toBe(false);

        // Double-encoded %252F only decodes once to %2F
        const doubleEncodedToken = await signInternalServiceToken({
          secret: testSecret,
          timestamp: testTimestamp,
          method: "GET",
          path: "/api/graph/AryanRacha%252Frepo",
        });
        const emptyBodyHash = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
        const expectedSingleDecodedSig = createHmac("sha256", testSecret)
          .update(`${testTimestamp}.GET./api/graph/AryanRacha%2Frepo.${emptyBodyHash}`)
          .digest("hex");
        expect(doubleEncodedToken).toBe(`${testTimestamp}.${expectedSingleDecodedSig}`);
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it("signs canonical sorted query string matching Python HMAC format", async () => {
      const secret = "cross_lang_query_secret_32_bytes";
      const emptyBodyHash = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
      const expectedPayload =
        `${testTimestamp}.GET./api/graph/owner/repo?a=0&a=1&special=%21%27%28%29%2A~&z=hello%20world.${emptyBodyHash}`;
      const expectedSig = createHmac("sha256", secret)
        .update(expectedPayload)
        .digest("hex");

      const tokenUnsorted = await signInternalServiceToken({
        secret,
        timestamp: testTimestamp,
        method: "GET",
        path: "/api/graph/owner%2Frepo",
        query: "z=hello+world&a=1&a=0&special=!'()*~",
      });
      expect(tokenUnsorted).toBe(`${testTimestamp}.${expectedSig}`);

      const tokenEmbedded = await signInternalServiceToken({
        secret,
        timestamp: testTimestamp,
        method: "GET",
        path: "/api/graph/owner%2Frepo?z=hello%20world&a=1&a=0&special=%21%27%28%29%2A~",
      });
      expect(tokenEmbedded).toBe(`${testTimestamp}.${expectedSig}`);
    });
  });

  describe("production secret guard", () => {
    it("throws in production when INTERNAL_API_SECRET is missing, whitespace, or dev default", async () => {
      const prevNodeEnv = process.env.NODE_ENV;
      const prevSecret = process.env.INTERNAL_API_SECRET;
      process.env.NODE_ENV = "production";

      try {
        for (const bad of [
          undefined,
          "   ",
          "gitami_dev_internal_api_secret_default_32bytes",
        ]) {
          if (bad === undefined) {
            delete process.env.INTERNAL_API_SECRET;
          } else {
            process.env.INTERNAL_API_SECRET = bad;
          }
          await expect(
            signInternalServiceToken({ timestamp: testTimestamp }),
          ).rejects.toThrow(/INTERNAL_API_SECRET/);
        }
      } finally {
        process.env.NODE_ENV = prevNodeEnv;
        if (prevSecret === undefined) {
          delete process.env.INTERNAL_API_SECRET;
        } else {
          process.env.INTERNAL_API_SECRET = prevSecret;
        }
      }
    });
  });
});
