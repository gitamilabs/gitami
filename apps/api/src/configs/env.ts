import { z } from "zod";

const devEnvSchema = z.object({
  PORT: z.string().default("5000"),
  NODE_ENV: z
    .enum(["development", "production", "test"])
    .default("development"),

  // Database
  DB_URL: z
    .string()
    .default("postgres://postgres:postgres@localhost:5432/gitami"),

  // GitHub OAuth App (User Auth)
  GITHUB_CLIENT_ID: z.string().default("mock_client_id"),
  GITHUB_CLIENT_SECRET: z.string().default("mock_client_secret"),
  GITHUB_OAUTH_REDIRECT_URI: z
    .string()
    .default("http://localhost:5000/api/v1/auth/github/callback"),

  // Platform GitHub App (Repo Access & Webhooks)
  GITHUB_APP_ID: z.string().default("123456"),
  GITHUB_APP_SLUG: z.string().default("my-repo-manager-app"),
  GITHUB_APP_PRIVATE_KEY: z
    .string()
    .default(
      "-----BEGIN RSA PRIVATE KEY-----\nMOCK_KEY\n-----END RSA PRIVATE KEY-----",
    ),
  GITHUB_WEBHOOK_SECRET: z.string().default("mock_webhook_secret"),
  GITHUB_TOKEN: z.string().optional().default(""),

  // JWT & Session Security
  JWT_SECRET: z
    .string()
    .default("super_secret_jwt_key_change_in_production_32bytes"),
  INTERNAL_API_SECRET: z
    .string()
    .default("gitami_dev_internal_api_secret_default_32bytes"),
  FRONTEND_URL: z.string().default("http://localhost:3000"),
  AI_SERVICE_URL: z.string().default("http://localhost:8000"),
});

const prodEnvSchema = z.object({
  PORT: z.string().default("5000"),
  NODE_ENV: z.literal("production"),

  // Database
  DB_URL: z.string().min(1, "DB_URL is required in production"),

  // GitHub OAuth App (User Auth)
  GITHUB_CLIENT_ID: z.string().min(1, "GITHUB_CLIENT_ID is required"),
  GITHUB_CLIENT_SECRET: z.string().min(1, "GITHUB_CLIENT_SECRET is required"),
  GITHUB_OAUTH_REDIRECT_URI: z.string().url("GITHUB_OAUTH_REDIRECT_URI must be a valid URL"),

  // Platform GitHub App (Repo Access & Webhooks)
  GITHUB_APP_ID: z.string().min(1, "GITHUB_APP_ID is required"),
  GITHUB_APP_SLUG: z.string().min(1, "GITHUB_APP_SLUG is required"),
  GITHUB_APP_PRIVATE_KEY: z.string().min(1, "GITHUB_APP_PRIVATE_KEY is required"),
  GITHUB_WEBHOOK_SECRET: z.string().min(1, "GITHUB_WEBHOOK_SECRET is required"),
  GITHUB_TOKEN: z.string().optional().default(""),

  // JWT & Session Security
  JWT_SECRET: z
    .string()
    .min(32, "JWT_SECRET must be at least 32 characters in production"),
  INTERNAL_API_SECRET: z
    .string()
    .trim()
    .min(32, "INTERNAL_API_SECRET must be at least 32 characters in production")
    .refine(
      (val) => val !== "gitami_dev_internal_api_secret_default_32bytes",
      "INTERNAL_API_SECRET must not use the development default in production",
    ),
  FRONTEND_URL: z.string().url("FRONTEND_URL must be a valid URL"),
  AI_SERVICE_URL: z.string().url("AI_SERVICE_URL must be a valid URL"),
});

export type Env = z.infer<typeof devEnvSchema>;

/**
 * Loads and validates environment variables.
 * Fails fast in production when required secrets or URLs are missing/invalid,
 * while preserving local development and test defaults.
 */
export function loadEnv(
  sourceEnv: Record<string, string | undefined> = process.env,
): Env {
  if (sourceEnv.NODE_ENV === "production") {
    const result = prodEnvSchema.safeParse(sourceEnv);
    if (!result.success) {
      const formatted = result.error.flatten().fieldErrors;
      throw new Error(
        `Invalid production environment configuration: ${JSON.stringify(formatted)}`,
      );
    }
    return result.data;
  }

  const result = devEnvSchema.safeParse(sourceEnv);

  if (!result.success) {
    const formatted = result.error.flatten().fieldErrors;
    process.stderr.write(
      `Environment variables fallback to defaults: ${JSON.stringify(formatted)}\n`,
    );
    return devEnvSchema.parse({});
  }

  return result.data;
}

export const env = loadEnv();
