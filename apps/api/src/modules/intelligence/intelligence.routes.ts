import { Hono } from "hono";
import { StatusCodes } from "http-status-codes";
import {
  authMiddleware,
  type AuthContextVariables,
} from "@/middlewares/auth.middleware";
import {
  validateBody,
  validateParams,
  validateQuery,
} from "@/middlewares/validate.middleware";
import {
  graphReportParamSchema,
  graphReportQuerySchema,
  promptKeyParamSchema,
  tenancyPayloadSchema,
  updatePromptSchema,
} from "@/modules/intelligence/intelligence.schema";
import defaultIntelligenceService, {
  type IntelligenceService,
  verifyAndEnrichTenancy,
} from "@/modules/intelligence/intelligence.service";
import type { IntelligenceRouterDeps } from "@/modules/intelligence/intelligence.types";
import { ApiResponse } from "@/utils/api-response";

export { verifyAndEnrichTenancy };

/**
 * Creates the intelligence gateway Hono router with optional dependency injection for testing.
 */
export function createIntelligenceRouter(
  service: IntelligenceService = defaultIntelligenceService,
  deps: IntelligenceRouterDeps = {},
) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  const requireAuth = deps.authMiddleware ?? authMiddleware;

  /**
   * Health check proxy (public, no auth required).
   * Probes the downstream AI service directly without polluting functional circuit breaker state.
   */
  router.get("/health", async (c) => {
    const result = await service.checkHealth();
    return ApiResponse.ok(c, result.data, undefined, result.status);
  });

  /**
   * Require valid session authentication on all functional intelligence endpoints.
   */
  router.use("*", requireAuth);

  /**
   * List indexed repositories proxy (strictly scoped to caller's accessible repos)
   */
  router.get("/repos", async (c) => {
    const result = await service.proxyReposForUser(c.get("user"));
    return ApiResponse.ok(c, result.data, undefined, result.status);
  });

  /**
   * AI Service configuration proxy
   */
  router.get("/config", async (c) => {
    const result = await service.proxyGet("/api/config");
    return ApiResponse.ok(c, result.data, undefined, result.status);
  });

  /**
   * List AI system prompts (requires organization membership)
   */
  router.get("/prompts", async (c) => {
    const result = await service.proxyPromptsGet("/api/prompts", c.get("user"));
    return ApiResponse.ok(c, result.data, undefined, result.status);
  });

  /**
   * Get AI system prompt (requires organization membership)
   */
  router.get(
    "/prompts/:key",
    validateParams(promptKeyParamSchema),
    async (c) => {
      const { key } = c.get("validatedParams");
      const result = await service.proxyPromptsGet(
        `/api/prompts/${encodeURIComponent(key)}`,
        c.get("user"),
      );
      return ApiResponse.ok(c, result.data, undefined, result.status);
    },
  );

  /**
   * Update AI system prompt (requires organization OWNER role)
   */
  router.put(
    "/prompts/:key",
    validateParams(promptKeyParamSchema),
    validateBody(updatePromptSchema),
    async (c) => {
      const { key } = c.get("validatedParams");
      const body = c.get("validatedBody");
      const result = await service.proxyPromptsPut(
        `/api/prompts/${encodeURIComponent(key)}`,
        body,
        c.get("user"),
      );
      return ApiResponse.ok(c, result.data, undefined, result.status);
    },
  );

  /**
   * Reset AI system prompt (requires organization OWNER role)
   */
  router.post(
    "/prompts/:key/reset",
    validateParams(promptKeyParamSchema),
    async (c) => {
      const { key } = c.get("validatedParams");
      const result = await service.proxyPromptsPost(
        `/api/prompts/${encodeURIComponent(key)}/reset`,
        c.get("user"),
      );
      return ApiResponse.ok(c, result.data, undefined, result.status);
    },
  );

  /**
   * Architectural Graph report proxy
   */
  router.get(
    "/graph-report/:repoId{.+}",
    validateParams(graphReportParamSchema),
    validateQuery(graphReportQuerySchema),
    async (c) => {
      const { repoId } = c.get("validatedParams");
      const { branch } = c.get("validatedQuery");
      const result = await service.proxyGraphReport(repoId, branch, c.get("user"));
      return ApiResponse.ok(c, result.data, undefined, result.status);
    },
  );

  /**
   * POST /chat
   * Standard non-streaming RAG chat response
   */
  router.post("/chat", validateBody(tenancyPayloadSchema), async (c) => {
    const body = c.get("validatedBody");
    const result = await service.proxyTenancyPost("/api/chat", body, c.get("user"));
    return ApiResponse.ok(c, result.data, undefined, result.status);
  });

  /**
   * POST /chat/stream
   * Server-Sent Events (SSE) streaming chat proxy
   */
  router.post("/chat/stream", validateBody(tenancyPayloadSchema), async (c) => {
    const body = c.get("validatedBody");
    const res = await service.proxyChatStream(body, c.get("user"));

    return c.body(res.body!, StatusCodes.OK, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
  });

  const tenancyAgentEndpoints: Array<{ route: string; upstream: string }> = [
    { route: "/investigate", upstream: "/api/investigate" },
    { route: "/issue/analyze", upstream: "/api/issue/analyze" },
    { route: "/doc/generate", upstream: "/api/doc/generate" },
    { route: "/code/plan", upstream: "/api/code/plan" },
    { route: "/code/execute", upstream: "/api/code/execute" },
  ];

  for (const { route, upstream } of tenancyAgentEndpoints) {
    router.post(route, validateBody(tenancyPayloadSchema), async (c) => {
      const body = c.get("validatedBody");
      const result = await service.proxyTenancyPost(upstream, body, c.get("user"));
      return ApiResponse.ok(c, result.data, undefined, result.status);
    });
  }

  return router;
}

const intelligenceRouter = createIntelligenceRouter();

export default intelligenceRouter;
