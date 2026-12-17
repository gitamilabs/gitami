import { Hono } from "hono";
import { env } from "@/configs/env";
import apiRouter from "@/routes";
import { processWebhook } from "@/modules/github/github.routes";
import { requestLogger } from "@/middlewares/logger.middleware";
import { createCorsMiddleware } from "@/middlewares/cors.middleware";
import {
  createErrorHandler,
  createNotFoundHandler,
} from "@/middlewares/error.middleware";
import { ApiResponse } from "@/utils/api-response";

const app = new Hono();

// ---------------------------------------------------------------------------
// Global Middleware
// ---------------------------------------------------------------------------

app.use("*", requestLogger());
app.use("*", createCorsMiddleware());

// ---------------------------------------------------------------------------
// Webhook Route Aliases (Handles ngrok root URL & subpath webhooks)
// ---------------------------------------------------------------------------

app.post("/", processWebhook);
app.post("/webhooks", processWebhook);
app.post("/api/webhooks", processWebhook);
app.post("/api/github/webhooks", processWebhook);

// // ---------------------------------------------------------------------------
// // Health Check
// // ---------------------------------------------------------------------------

app.get("/health", (c) => {
  return ApiResponse.ok(c, {
    status: "ok",
    service: "api-service",
    timestamp: new Date().toISOString(),
  });
});

app.get("/", (c) => {
  return ApiResponse.ok(c, {
    message: "Gitami API Service",
    docs: "/health",
    version: "2.0.0",
  });
});

// // ---------------------------------------------------------------------------
// // API Routes
// // ---------------------------------------------------------------------------

app.route("/api", apiRouter);

// // ---------------------------------------------------------------------------
// // Error Handling
// // ---------------------------------------------------------------------------

app.onError(createErrorHandler());

app.notFound(createNotFoundHandler());

// // ---------------------------------------------------------------------------
// // Server Export
// // ---------------------------------------------------------------------------

export default {
  port: Number(env.PORT) || 5000,
  idleTimeout: 255,
  fetch: app.fetch,
};
