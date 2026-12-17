import { Hono } from "hono";
import { StatusCodes } from "http-status-codes";
import { env } from "@/configs/env";
import {
  authMiddleware,
  type AuthContextVariables,
} from "@/middlewares/auth.middleware";
import { validateQuery } from "@/middlewares/validate.middleware";
import { oauthCallbackQuerySchema } from "@/modules/auth/auth.schema";
import defaultAuthService, { type AuthService } from "@/modules/auth/auth.service";
import type { AuthRouterDeps } from "@/modules/auth/auth.types";
import { ApiResponse } from "@/utils/api-response";
import { BadRequestError } from "@/utils/app-error";

/**
 * Creates the auth Hono router with optional dependency injection for testing.
 */
export function createAuthRouter(
  service: AuthService = defaultAuthService,
  deps: AuthRouterDeps = {},
) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  const requireAuth = deps.authMiddleware ?? authMiddleware;
  const frontendUrl =
    (deps.frontendUrl ?? env.FRONTEND_URL) || "http://localhost:3000";

  /**
   * GET /github
   * Redirects the user to GitHub OAuth authorization screen.
   */
  router.get("/github", (c) => {
    const state = crypto.randomUUID();
    const url = service.getOAuthAuthorizeUrl(state);
    return c.redirect(url, StatusCodes.MOVED_TEMPORARILY);
  });

  /**
   * GET /github/callback
   * GitHub OAuth callback - exchanges code for token, upserts user, signs JWT.
   */
  router.get(
    "/github/callback",
    validateQuery(oauthCallbackQuerySchema),
    async (c) => {
      const {
        code,
        error,
        error_description: errorDescription,
      } = c.get("validatedQuery");

      if (error) {
        throw new BadRequestError(
          errorDescription || error,
          undefined,
          "OAUTH_ERROR",
        );
      }

      if (!code) {
        throw new BadRequestError(
          "Missing authorization code from GitHub",
          undefined,
          "MISSING_OAUTH_CODE",
        );
      }

      const { user, token } = await service.handleCallback(code);

      const acceptHeader = c.req.header("Accept") || "";
      if (acceptHeader.includes("application/json")) {
        return ApiResponse.ok(c, { user, token });
      }

      const baseUrl = frontendUrl.replace(/\/+$/, "");
      const redirectUrl = new URL(`${baseUrl}/auth/callback`);
      redirectUrl.searchParams.set("token", token);
      return c.redirect(redirectUrl.toString(), StatusCodes.MOVED_TEMPORARILY);
    },
  );

  /**
   * GET /me
   * Returns the authenticated user profile with normalized fields.
   */
  router.get("/me", requireAuth, (c) => {
    const user = c.get("user");
    return ApiResponse.ok(c, { user: service.normalizeUser(user) });
  });

  /**
   * POST /logout
   * Acknowledges logout. Token invalidation is client-side.
   */
  router.post("/logout", requireAuth, (c) => {
    return ApiResponse.ok(c, null, "Logged out successfully");
  });

  return router;
}

const authRouter = createAuthRouter();

export default authRouter;
