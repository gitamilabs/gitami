import type { MiddlewareHandler } from "hono";
import { cors } from "hono/cors";
import { env, type Env } from "@/configs/env";

export interface CorsOptions {
  frontendUrl?: string;
  nodeEnv?: Env["NODE_ENV"];
}

function isLocalDevOrigin(origin: string): boolean {
  return (
    origin.startsWith("http://localhost:") ||
    origin.startsWith("http://127.0.0.1:")
  );
}

/**
 * Creates a strict CORS middleware that only reflects explicitly allowed origins
 * and rejects unknown origins instead of falling back to FRONTEND_URL.
 */
export function createCorsMiddleware(
  options: CorsOptions = {},
): MiddlewareHandler {
  const frontendUrl = options.frontendUrl ?? env.FRONTEND_URL;
  const nodeEnv = options.nodeEnv ?? env.NODE_ENV;

  return cors({
    origin: (origin) => {
      if (!origin) {
        return null;
      }
      if (origin === frontendUrl) {
        return origin;
      }
      if (nodeEnv !== "production" && isLocalDevOrigin(origin)) {
        return origin;
      }
      return null;
    },
    allowHeaders: [
      "Content-Type",
      "Authorization",
      "X-GitHub-Event",
      "X-Hub-Signature-256",
      "Accept",
      "Cache-Control",
      "X-Requested-With",
    ],
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    credentials: true,
  });
}
