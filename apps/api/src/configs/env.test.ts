import { describe, it, expect } from "bun:test";
import { loadEnv } from "@/configs/env";

const validProdEnv: Record<string, string> = {
  NODE_ENV: "production",
  PORT: "8080",
  DB_URL: "postgresql://user:pass@db.example.com:5432/gitami?sslmode=require",
  GITHUB_CLIENT_ID: "prod_client_id",
  GITHUB_CLIENT_SECRET: "prod_client_secret",
  GITHUB_OAUTH_REDIRECT_URI: "https://api.gitami.dev/api/v1/auth/github/callback",
  GITHUB_APP_ID: "987654",
  GITHUB_APP_SLUG: "gitami-prod",
  GITHUB_APP_PRIVATE_KEY: "-----BEGIN RSA PRIVATE KEY-----\nPROD_KEY\n-----END RSA PRIVATE KEY-----",
  GITHUB_WEBHOOK_SECRET: "prod_webhook_secret",
  JWT_SECRET: "a_very_secure_production_jwt_secret_key_32_bytes_min",
  INTERNAL_API_SECRET: "a_very_secure_internal_api_secret_key_32_bytes_min",
  FRONTEND_URL: "https://app.gitami.dev",
  AI_SERVICE_URL: "https://ai.gitami.dev",
};

describe("loadEnv", () => {
  it("preserves development defaults when NODE_ENV is development or unset", () => {
    const devEnv = loadEnv({});
    expect(devEnv.NODE_ENV).toBe("development");
    expect(devEnv.PORT).toBe("5000");
    expect(devEnv.DB_URL).toContain("postgres");
    expect(devEnv.JWT_SECRET.length).toBeGreaterThanOrEqual(32);

    const explicitDev = loadEnv({ NODE_ENV: "development" });
    expect(explicitDev.NODE_ENV).toBe("development");
    expect(explicitDev.FRONTEND_URL).toBe("http://localhost:3000");
  });

  it("preserves defaults when NODE_ENV is test", () => {
    const testEnv = loadEnv({ NODE_ENV: "test" });
    expect(testEnv.NODE_ENV).toBe("test");
    expect(testEnv.AI_SERVICE_URL).toBe("http://localhost:8000");
  });

  it("throws in production when required environment variables are missing", () => {
    expect(() => loadEnv({ NODE_ENV: "production" })).toThrow();
  });

  it("throws in production when a single required variable is missing", () => {
    const { JWT_SECRET: _, ...missingJwt } = validProdEnv;
    expect(() => loadEnv(missingJwt)).toThrow(/JWT_SECRET/);
  });

  it("throws in production when secrets are shorter than 32 characters or URLs are invalid", () => {
    expect(() =>
      loadEnv({ ...validProdEnv, JWT_SECRET: "too-short" }),
    ).toThrow(/JWT_SECRET/);

    expect(() =>
      loadEnv({ ...validProdEnv, INTERNAL_API_SECRET: "too-short" }),
    ).toThrow(/INTERNAL_API_SECRET/);

    expect(() =>
      loadEnv({ ...validProdEnv, FRONTEND_URL: "not-a-url" }),
    ).toThrow(/FRONTEND_URL/);
  });

  it("returns parsed config in production when all required variables are valid", () => {
    const parsed = loadEnv(validProdEnv);
    expect(parsed.NODE_ENV).toBe("production");
    expect(parsed.PORT).toBe("8080");
    expect(parsed.FRONTEND_URL).toBe("https://app.gitami.dev");
    expect(parsed.GITHUB_TOKEN).toBe("");
  });
});
