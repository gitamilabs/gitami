import type { MiddlewareHandler } from "hono";
import type { db } from "@/db";
import type { User } from "@/db/schema";
import type { AuthContextVariables } from "@/middlewares/auth.middleware";

export type AuthDatabase = typeof db;

export interface GitHubUserProfile {
  githubId: string;
  username: string;
  avatarUrl: string;
  email?: string;
}

export interface OAuthCallbackResult {
  user: User;
  token: string;
}

export interface NormalizedUser extends User {
  avatar_url: string;
  github_id: string;
  name: string;
  created_at: Date;
  updated_at: Date;
}

export interface AuthServiceDeps {
  db?: AuthDatabase;
  fetchFn?: typeof fetch;
  jwtSecret?: string;
  githubClientId?: string;
  githubClientSecret?: string;
  githubOAuthRedirectUri?: string;
}

export interface AuthRouterDeps {
  authMiddleware?: MiddlewareHandler<{ Variables: AuthContextVariables }>;
  frontendUrl?: string;
}
