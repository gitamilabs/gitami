import { Hono } from "hono";
import { cors } from "hono/cors";
import { env } from "@/configs/env";
import apiRouter from "@/routes";
import { processWebhook } from "@/modules/github/github.routes";
import { requestLogger } from "@/middlewares/logger.middleware";
import { logger } from "@/utils/logger";

const app = new Hono();

// ---------------------------------------------------------------------------
// Global Middleware
// ---------------------------------------------------------------------------

app.use("*", requestLogger());
app.use(
  "*",
  cors({
    origin: (origin) => {
      if (!origin) return env.FRONTEND_URL || "http://localhost:3000";
      if (
        origin === env.FRONTEND_URL ||
        origin === "http://localhost:3000" ||
        origin === "http://127.0.0.1:3000" ||
        origin.startsWith("http://localhost:") ||
        origin.startsWith("http://127.0.0.1:")
      ) {
        return origin;
      }
      return env.FRONTEND_URL || "http://localhost:3000";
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
    allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    credentials: true,
  }),
);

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
  return c.json({
    status: "ok",
    service: "api-service",
    timestamp: new Date().toISOString(),
  });
});

app.get("/", (c) => {
  return c.json({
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

app.onError((err, c) => {
  logger.error("Unhandled API Error", { error: err.message, stack: err.stack });
  return c.json({ error: err.message || "Internal Server Error" }, 500);
});

app.notFound((c) => {
  return c.json({ error: "Route Not Found" }, 404);
});

// // ---------------------------------------------------------------------------
// // Server Export
// // ---------------------------------------------------------------------------

export default {
  port: Number(env.PORT) || 5000,
  idleTimeout: 255,
  fetch: app.fetch,
};
