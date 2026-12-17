import { Hono, type Context } from "hono";
import { StatusCodes } from "http-status-codes";
import { env } from "@/configs/env";
import {
  authMiddleware,
  type AuthContextVariables,
} from "@/middlewares/auth.middleware";
import {
  validateBody,
  validateParams,
  validateQuery,
} from "@/middlewares/validate.middleware";
import defaultGitHubAppService, {
  type GitHubAppService,
} from "@/modules/github/github-app.service";
import {
  callbackQuerySchema,
  directoriesQuerySchema,
  ingestRepositorySchema,
  installUrlQuerySchema,
  listRepositoriesQuerySchema,
  repoIdParamSchema,
  updateRepositorySchema,
  webhookPayloadSchema,
} from "@/modules/github/github.schema";
import type { GitHubRouterDeps } from "@/modules/github/github.types";
import defaultWebhookService, {
  type WebhookService,
} from "@/modules/github/webhook.service";
import { ApiResponse } from "@/utils/api-response";
import {
  BadRequestError,
  UnauthorizedError,
  ValidationError,
} from "@/utils/app-error";

const WEBHOOK_ROUTE_ALIASES = ["/", "/webhooks"] as const;

/**
 * Creates a Hono handler for GitHub webhook intake.
 * Reads raw text before JSON parsing so HMAC-SHA256 signature verification stays exact.
 */
export function createWebhookHandler(
  webhookService: WebhookService = defaultWebhookService,
  nodeEnv: string = env.NODE_ENV,
) {
  return async (c: Context) => {
    const signature = c.req.header("x-hub-signature-256") || "";
    const eventName = c.req.header("x-github-event") || "pull_request";

    const rawBody = await c.req.text();

    const isValid = await webhookService.verifySignature(rawBody, signature);
    if (!isValid && nodeEnv === "production") {
      throw new UnauthorizedError("Invalid webhook signature");
    }

    let rawPayload: unknown;
    try {
      rawPayload = JSON.parse(rawBody);
    } catch {
      throw new BadRequestError("Invalid JSON payload");
    }

    const parsed = webhookPayloadSchema.safeParse(rawPayload);
    if (!parsed.success) {
      throw new ValidationError("Invalid webhook payload", parsed.error.issues);
    }

    const result = await webhookService.handleEvent(eventName, parsed.data);
    return ApiResponse.ok(c, { received: true, ...result }, undefined, StatusCodes.OK);
  };
}

/**
 * Shared webhook handler using the default WebhookService singleton.
 */
export const processWebhook = createWebhookHandler();

/**
 * Creates the GitHub & Webhooks Hono router with optional dependency injection for testing.
 */
export function createGitHubRouter(
  githubService: GitHubAppService = defaultGitHubAppService,
  webhookService: WebhookService = defaultWebhookService,
  deps: GitHubRouterDeps = {},
) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  const requireAuth = deps.authMiddleware ?? authMiddleware;
  const webhookHandler = createWebhookHandler(
    webhookService,
    deps.nodeEnv ?? env.NODE_ENV,
  );

  /**
   * GET /install-url
   * Protected. Returns the GitHub App installation URL with a signed state token.
   */
  router.get(
    "/install-url",
    requireAuth,
    validateQuery(installUrlQuerySchema),
    async (c) => {
      const user = c.get("user");
      const { teamSlug, projectSlug } = c.get("validatedQuery");
      const installUrl = await githubService.createInstallUrl(
        user.id,
        teamSlug,
        projectSlug,
      );
      return ApiResponse.ok(c, { installUrl }, undefined, StatusCodes.OK);
    },
  );

  /**
   * GET /callback
   * Public/Protected. GitHub App installation callback - syncs repos and redirects to GitAmi.
   */
  router.get(
    "/callback",
    validateQuery(callbackQuerySchema),
    async (c) => {
      const { installation_id: installationId, state } = c.get("validatedQuery");
      const authHeader =
        c.req.header("authorization") || c.req.header("Authorization");

      const redirectUrl = await githubService.handleInstallCallback({
        installationId,
        state,
        authHeader,
      });

      return c.redirect(redirectUrl);
    },
  );

  /**
   * GET /installations
   * Protected. Lists the current user's GitHub App installations.
   */
  router.get("/installations", requireAuth, async (c) => {
    const user = c.get("user");
    const installations = await githubService.listInstallations(user);
    return ApiResponse.ok(c, { installations }, undefined, StatusCodes.OK);
  });

  /**
   * GET /repositories
   * Protected. Lists active connected repositories for the current user.
   */
  router.get(
    "/repositories",
    requireAuth,
    validateQuery(listRepositoriesQuerySchema),
    async (c) => {
      const user = c.get("user");
      const { force, sync } = c.get("validatedQuery");
      const forceSync = force === "true" || sync === "true";
      const repositories = await githubService.listRepositories(user, forceSync);
      return ApiResponse.ok(c, { repositories }, undefined, StatusCodes.OK);
    },
  );

  /**
   * POST /repositories/sync
   * Protected. Forces an on-demand re-synchronization of installations and repositories.
   */
  router.post("/repositories/sync", requireAuth, async (c) => {
    const user = c.get("user");
    const repositories = await githubService.syncRepositories(user);
    return ApiResponse.ok(
      c,
      { count: repositories.length, repositories },
      undefined,
      StatusCodes.OK,
    );
  });

  /**
   * GET /repositories/:id
   * Protected. Gets single repository details owned by the authenticated user.
   */
  router.get(
    "/repositories/:id",
    requireAuth,
    validateParams(repoIdParamSchema),
    async (c) => {
      const user = c.get("user");
      const { id } = c.get("validatedParams");
      const repository = await githubService.getRepositoryById(user.id, id);
      return ApiResponse.ok(c, { repository }, undefined, StatusCodes.OK);
    },
  );

  /**
   * GET /repositories/:id/directories
   * Protected. Fetches the directory hierarchy for a repository.
   */
  router.get(
    "/repositories/:id/directories",
    requireAuth,
    validateParams(repoIdParamSchema),
    validateQuery(directoriesQuerySchema),
    async (c) => {
      const user = c.get("user");
      const { id } = c.get("validatedParams");
      const { branch } = c.get("validatedQuery");
      const directories = await githubService.getRepositoryDirectories(
        user.id,
        id,
        branch,
      );
      return ApiResponse.ok(c, { directories }, undefined, StatusCodes.OK);
    },
  );

  /**
   * PATCH /repositories/:id
   * Protected. Updates repository settings like defaultBranch or isActive.
   */
  router.patch(
    "/repositories/:id",
    requireAuth,
    validateParams(repoIdParamSchema),
    validateBody(updateRepositorySchema),
    async (c) => {
      const user = c.get("user");
      const { id } = c.get("validatedParams");
      const updates = c.get("validatedBody");
      const repository = await githubService.updateRepository(
        user.id,
        id,
        updates,
      );
      return ApiResponse.ok(c, { repository }, undefined, StatusCodes.OK);
    },
  );

  /**
   * POST /sync
   * Protected. Manually triggers syncing installations and repositories from GitHub App.
   */
  router.post("/sync", requireAuth, async (c) => {
    const user = c.get("user");
    const repositories = await githubService.syncUserInstallations(
      user.id,
      user.githubId,
      user.username,
    );
    return ApiResponse.ok(c, { repositories }, undefined, StatusCodes.OK);
  });

  /**
   * POST /repositories/:id/ingest
   * Protected. Ingests a connected repository into the Knowledge Base.
   */
  router.post(
    "/repositories/:id/ingest",
    requireAuth,
    validateParams(repoIdParamSchema),
    validateBody(ingestRepositorySchema),
    async (c) => {
      const user = c.get("user");
      const { id } = c.get("validatedParams");
      const { branch } = c.get("validatedBody");
      const result = await githubService.ingestRepository(user.id, id, branch);
      return ApiResponse.ok(c, result, undefined, StatusCodes.OK);
    },
  );

  /**
   * DELETE /repositories/:id
   * Protected. Soft-disconnects a repository and purges it from the Knowledge Base.
   */
  router.delete(
    "/repositories/:id",
    requireAuth,
    validateParams(repoIdParamSchema),
    async (c) => {
      const user = c.get("user");
      const { id } = c.get("validatedParams");
      await githubService.disconnectRepository(user.id, id);
      return ApiResponse.ok(
        c,
        null,
        "Repository disconnected and purged from knowledge base successfully",
        StatusCodes.OK,
      );
    },
  );

  /**
   * POST /ingest-local
   * Deprecated. Local repository ingestion has been removed in favor of GitHub App connections.
   */
  router.post("/ingest-local", requireAuth, () => {
    throw new BadRequestError(
      "Local repository ingestion has been disabled. Repositories must be connected via GitHub App installations.",
    );
  });

  /**
   * GET /indexed-repos
   * Protected. Lists Knowledge Base repo names strictly scoped to the current user's owned repositories.
   */
  router.get("/indexed-repos", requireAuth, async (c) => {
    const user = c.get("user");
    const result = await githubService.listIndexedRepositories(user);
    return ApiResponse.ok(c, result, undefined, StatusCodes.OK);
  });

  for (const webhookPath of WEBHOOK_ROUTE_ALIASES) {
    router.post(webhookPath, webhookHandler);
  }

  return router;
}

const githubRouter = createGitHubRouter();

export default githubRouter;
