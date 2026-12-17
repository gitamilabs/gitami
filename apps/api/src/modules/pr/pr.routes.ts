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
  createPullRequestSchema,
  fixPRIssuesSchema,
  ingestLinkSchema,
  issueIdParamSchema,
  listPullRequestsQuerySchema,
  prIdParamSchema,
  syncPullRequestsQuerySchema,
  updatePRIssueSchema,
  updatePullRequestSchema,
} from "@/modules/pr/pr.schema";
import defaultPRService, { type PRService } from "@/modules/pr/pr.service";
import type { PRRouterDeps } from "@/modules/pr/pr.types";
import { ApiResponse } from "@/utils/api-response";

/**
 * Creates the pull requests Hono router with optional dependency injection for testing.
 */
export function createPRRouter(
  service: PRService = defaultPRService,
  deps: PRRouterDeps = {},
) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  const requireAuth = deps.authMiddleware ?? authMiddleware;

  router.use("*", requireAuth);

  /**
   * GET /api/prs
   * Protected. Lists PRs for repositories the authenticated caller owns, optionally scoped to a project.
   */
  router.get(
    "/",
    validateQuery(listPullRequestsQuerySchema),
    async (c) => {
      const user = c.get("user");
      const { repoFullName, projectId, projectSlug } = c.get("validatedQuery");
      const projectIdOrSlug = projectId || projectSlug;

      const prs = projectIdOrSlug
        ? await service.listPullRequestsForProject(
            user,
            projectIdOrSlug,
            repoFullName,
          )
        : await service.listPullRequests(repoFullName, user.id);

      return ApiResponse.ok(c, { pullRequests: prs }, undefined, StatusCodes.OK);
    },
  );

  /**
   * POST /api/prs
   * Protected. Manually registers a new Pull Request.
   */
  router.post(
    "/",
    validateBody(createPullRequestSchema),
    async (c) => {
      const user = c.get("user");
      const payload = c.get("validatedBody");
      const newPr = await service.createPullRequestManual(user.id, payload);
      return ApiResponse.created(c, { pullRequest: newPr });
    },
  );

  /**
   * POST /api/prs/sync
   * Protected. Forces an immediate synchronization of PRs from GitHub App and returns the updated list.
   */
  router.post(
    "/sync",
    validateQuery(syncPullRequestsQuerySchema),
    async (c) => {
      const user = c.get("user");
      const { repoFullName } = c.get("validatedQuery");
      const prs = await service.syncPullRequests(repoFullName, user.id);
      return ApiResponse.ok(c, { pullRequests: prs }, undefined, StatusCodes.OK);
    },
  );

  /**
   * POST /api/prs/ingest-link
   * Protected. Triggers repository ingestion in AI Service using GitHub Repo URL / repoFullName.
   */
  router.post(
    "/ingest-link",
    validateBody(ingestLinkSchema),
    async (c) => {
      const user = c.get("user");
      const payload = c.get("validatedBody");
      const data = await service.ingestRepoLink(user.id, payload);
      return ApiResponse.ok(c, data, undefined, StatusCodes.OK);
    },
  );

  /**
   * PATCH /api/prs/issues/:issueId
   * Protected. Verifies caller owns the repository associated with the issue, then updates it.
   */
  router.patch(
    "/issues/:issueId",
    validateParams(issueIdParamSchema),
    validateBody(updatePRIssueSchema),
    async (c) => {
      const user = c.get("user");
      const { issueId } = c.get("validatedParams");
      const updates = c.get("validatedBody");
      const updated = await service.updatePRIssueForUser(
        user.id,
        issueId,
        updates,
      );
      return ApiResponse.ok(c, { issue: updated }, undefined, StatusCodes.OK);
    },
  );

  /**
   * GET /api/prs/:id
   * Protected. Fetches details of a single PR with review and checklist — owner only.
   */
  router.get(
    "/:id",
    validateParams(prIdParamSchema),
    async (c) => {
      const user = c.get("user");
      const { id } = c.get("validatedParams");
      const pr = await service.getPullRequestForUser(user.id, id);
      return ApiResponse.ok(c, { pullRequest: pr }, undefined, StatusCodes.OK);
    },
  );

  /**
   * PATCH /api/prs/:id
   * Protected. Updates PR details (title, body, state, status) — owner only.
   */
  router.patch(
    "/:id",
    validateParams(prIdParamSchema),
    validateBody(updatePullRequestSchema),
    async (c) => {
      const user = c.get("user");
      const { id } = c.get("validatedParams");
      const updates = c.get("validatedBody");
      const updated = await service.updatePullRequestForUser(
        user.id,
        id,
        updates,
      );
      return ApiResponse.ok(
        c,
        { pullRequest: updated },
        undefined,
        StatusCodes.OK,
      );
    },
  );

  /**
   * DELETE /api/prs/:id
   * Protected. Deletes a PR record and cascaded reviews/issues — owner only.
   */
  router.delete(
    "/:id",
    validateParams(prIdParamSchema),
    async (c) => {
      const user = c.get("user");
      const { id } = c.get("validatedParams");
      await service.deletePullRequestForUser(user.id, id);
      return ApiResponse.ok(
        c,
        null,
        "Pull request deleted successfully",
        StatusCodes.OK,
      );
    },
  );

  /**
   * POST /api/prs/:id/review
   * Protected. Manually triggers/re-runs AI PR evaluation — owner only.
   */
  router.post(
    "/:id/review",
    validateParams(prIdParamSchema),
    async (c) => {
      const user = c.get("user");
      const { id } = c.get("validatedParams");
      const result = await service.evaluatePRForUser(user.id, id);
      return ApiResponse.ok(
        c,
        { pullRequest: result },
        undefined,
        StatusCodes.OK,
      );
    },
  );

  /**
   * POST /api/prs/:id/fix
   * Protected. Triggers AI Agent to generate a fix patch & raise a PR on GitHub — owner only.
   */
  router.post(
    "/:id/fix",
    validateParams(prIdParamSchema),
    validateBody(fixPRIssuesSchema),
    async (c) => {
      const user = c.get("user");
      const { id } = c.get("validatedParams");
      const { issueIds } = c.get("validatedBody");
      const result = await service.fixSelectedPRIssuesForUser(
        user.id,
        id,
        issueIds,
      );
      return ApiResponse.ok(c, result, undefined, StatusCodes.OK);
    },
  );

  return router;
}

const prRouter = createPRRouter();

export default prRouter;
