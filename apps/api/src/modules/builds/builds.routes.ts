import { Hono } from "hono";
import {
  authMiddleware,
  type AuthContextVariables,
} from "@/middlewares/auth.middleware";
import { validateBody, validateParams } from "@/middlewares/validate.middleware";
import {
  buildIdParamSchema,
  updateBuildSchema,
} from "@/modules/builds/builds.schema";
import defaultBuildsService, {
  type BuildsService,
} from "@/modules/builds/builds.service";
import type { BuildsRouterDeps } from "@/modules/builds/builds.types";
import { ApiResponse } from "@/utils/api-response";

/**
 * Creates the builds Hono router with optional dependency injection for testing.
 */
export function createBuildsRouter(
  service: BuildsService = defaultBuildsService,
  deps: BuildsRouterDeps = {},
) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  const requireAuth = deps.authMiddleware ?? authMiddleware;

  router.use("*", requireAuth);

  /**
   * GET /:buildId
   * Returns the status, stages, and metrics of a single build.
   */
  router.get(
    "/:buildId",
    validateParams(buildIdParamSchema),
    async (c) => {
      const user = c.get("user");
      const { buildId } = c.get("validatedParams");
      const build = await service.getBuild(user, buildId);
      return ApiResponse.ok(c, { build });
    },
  );

  /**
   * POST /:buildId/cancel
   * Cancels or forces termination of an active or stuck build.
   */
  router.post(
    "/:buildId/cancel",
    validateParams(buildIdParamSchema),
    async (c) => {
      const user = c.get("user");
      const { buildId } = c.get("validatedParams");
      const build = await service.cancelBuild(user, buildId);
      return ApiResponse.ok(c, { build });
    },
  );

  /**
   * PATCH /:buildId
   * Updates build status, stage, or error message.
   */
  router.patch(
    "/:buildId",
    validateParams(buildIdParamSchema),
    validateBody(updateBuildSchema),
    async (c) => {
      const user = c.get("user");
      const { buildId } = c.get("validatedParams");
      const updates = c.get("validatedBody");
      const build = await service.updateBuild(user, buildId, updates);
      return ApiResponse.ok(c, { build });
    },
  );

  /**
   * DELETE /:buildId
   * Deletes a build record.
   */
  router.delete(
    "/:buildId",
    validateParams(buildIdParamSchema),
    async (c) => {
      const user = c.get("user");
      const { buildId } = c.get("validatedParams");
      await service.deleteBuild(user, buildId);
      return ApiResponse.ok(c, null, "Build deleted successfully");
    },
  );

  return router;
}

const buildsRouter = createBuildsRouter();

export default buildsRouter;
