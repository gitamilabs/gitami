import type { MiddlewareHandler } from "hono";
import type { User } from "@/db/schema";
import { getUserById, verifySessionToken } from "@/modules/auth/auth.service";
import { UnauthorizedError } from "@/utils/app-error";

export interface AuthContextVariables {
  user: User;
}

export interface AuthMiddlewareDeps {
  verifySessionToken?: (token: string) => Promise<string | null>;
  getUserById?: (userId: string) => Promise<User | null>;
}

function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader?.startsWith("Bearer ")) {
    return null;
  }

  const token = authHeader.slice(7).trim();
  return token.length > 0 ? token : null;
}

/**
 * Creates a strict JWT authentication middleware that accepts only
 * `Authorization: Bearer <token>` headers and throws `UnauthorizedError` on failure.
 */
export function createAuthMiddleware(
  deps: AuthMiddlewareDeps = {},
): MiddlewareHandler<{ Variables: AuthContextVariables }> {
  return async (c, next) => {
    const verifyToken = deps.verifySessionToken ?? verifySessionToken;
    const findUserById = deps.getUserById ?? getUserById;

    const authHeader =
      c.req.header("authorization") || c.req.header("Authorization");
    const token = extractBearerToken(authHeader);

    if (!token) {
      throw new UnauthorizedError("Missing authentication token");
    }

    const userId = await verifyToken(token);
    if (!userId) {
      throw new UnauthorizedError("Invalid or expired token");
    }

    const user = await findUserById(userId);
    if (!user) {
      throw new UnauthorizedError("User not found");
    }

    c.set("user", user);
    await next();
  };
}

/**
 * Default JWT authentication middleware using production auth service dependencies.
 */
export const authMiddleware = createAuthMiddleware();
