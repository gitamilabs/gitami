import { SignJWT, jwtVerify } from "jose";
import { eq, type SQL } from "drizzle-orm";
import { env } from "@/configs/env";
import { db } from "@/db";
import { users, type User } from "@/db/schema";
import { AppError, ExternalServiceError } from "@/utils/app-error";
import type {
  AuthDatabase,
  AuthServiceDeps,
  GitHubUserProfile,
  NormalizedUser,
  OAuthCallbackResult,
} from "@/modules/auth/auth.types";

interface GitHubTokenResponse {
  access_token?: string;
  error?: string;
  error_description?: string;
}

interface GitHubUserResponse {
  id: number;
  login: string;
  avatar_url: string;
  email?: string | null;
}

interface GitHubEmailResponse {
  email: string;
  primary: boolean;
}

/**
 * Service encapsulating GitHub OAuth flow, user persistence, and JWT session tokens.
 */
export class AuthService {
  private readonly db: AuthDatabase;
  private readonly fetchFn: typeof fetch;
  private readonly jwtSecret: Uint8Array;
  private readonly githubClientId: string;
  private readonly githubClientSecret: string;
  private readonly githubOAuthRedirectUri: string;

  constructor(deps: AuthServiceDeps = {}) {
    this.db = deps.db ?? db;
    this.fetchFn = deps.fetchFn ?? fetch;
    this.jwtSecret = new TextEncoder().encode(deps.jwtSecret ?? env.JWT_SECRET);
    this.githubClientId = deps.githubClientId ?? env.GITHUB_CLIENT_ID;
    this.githubClientSecret =
      deps.githubClientSecret ?? env.GITHUB_CLIENT_SECRET;
    this.githubOAuthRedirectUri =
      deps.githubOAuthRedirectUri ?? env.GITHUB_OAUTH_REDIRECT_URI;
  }

  /**
   * Builds the GitHub OAuth authorization URL.
   */
  getOAuthAuthorizeUrl(state?: string): string {
    const params = new URLSearchParams({
      client_id: this.githubClientId,
      redirect_uri: this.githubOAuthRedirectUri,
      scope: "read:user user:email",
      prompt: "select_account",
      ...(state ? { state } : {}),
    });

    return `https://github.com/login/oauth/authorize?${params.toString()}`;
  }

  /**
   * Exchanges an OAuth authorization code for a GitHub access token.
   */
  async exchangeCodeForToken(code: string): Promise<string> {
    const response = await this.fetchFn(
      "https://github.com/login/oauth/access_token",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          client_id: this.githubClientId,
          client_secret: this.githubClientSecret,
          code,
          redirect_uri: this.githubOAuthRedirectUri,
        }),
      },
    );

    if (!response.ok) {
      throw new ExternalServiceError(
        `Failed to exchange GitHub code: ${response.statusText}`,
      );
    }

    const data = (await response.json()) as GitHubTokenResponse;

    if (data.error || !data.access_token) {
      throw new ExternalServiceError(
        data.error_description ||
          data.error ||
          "No access token returned from GitHub",
      );
    }

    return data.access_token;
  }

  /**
   * Fetches the authenticated user's profile and primary email from GitHub.
   */
  async fetchGitHubUserProfile(
    accessToken: string,
  ): Promise<GitHubUserProfile> {
    const headers = {
      Authorization: `Bearer ${accessToken}`,
      "User-Agent": "Gitami-API-Service",
      Accept: "application/vnd.github.v3+json",
    };

    const userRes = await this.fetchFn("https://api.github.com/user", {
      headers,
    });

    if (!userRes.ok) {
      throw new ExternalServiceError(
        `Failed to fetch user profile from GitHub: ${userRes.statusText}`,
      );
    }

    const githubUser = (await userRes.json()) as GitHubUserResponse;
    let email = githubUser.email ?? undefined;

    // If public email is not set, try the /user/emails endpoint
    if (!email) {
      try {
        const emailsRes = await this.fetchFn(
          "https://api.github.com/user/emails",
          { headers },
        );

        if (emailsRes.ok) {
          const emails = (await emailsRes.json()) as GitHubEmailResponse[];
          const primary = emails.find((e) => e.primary) ?? emails[0];
          if (primary) {
            email = primary.email;
          }
        }
      } catch {
        // Non-fatal — proceed without email
      }
    }

    return {
      githubId: String(githubUser.id),
      username: githubUser.login,
      avatarUrl: githubUser.avatar_url,
      email: email || undefined,
    };
  }

  /**
   * Upserts a user record in the database.
   * Returns the existing (updated) or newly created user.
   */
  async upsertUser(profile: GitHubUserProfile): Promise<User> {
    const [existing] = await this.db
      .select()
      .from(users)
      .where(eq(users.githubId, profile.githubId))
      .limit(1);

    if (existing) {
      const [updated] = await this.db
        .update(users)
        .set({
          username: profile.username,
          avatarUrl: profile.avatarUrl,
          email: profile.email ?? existing.email,
        })
        .where(eq(users.id, existing.id))
        .returning();

      if (!updated) {
        throw new AppError("Failed to update user record", {
          isOperational: false,
        });
      }
      return updated;
    }

    const [created] = await this.db
      .insert(users)
      .values({
        githubId: profile.githubId,
        username: profile.username,
        avatarUrl: profile.avatarUrl,
        email: profile.email,
      })
      .returning();

    if (!created) {
      throw new AppError("Failed to create user record", {
        isOperational: false,
      });
    }
    return created;
  }

  /**
   * Handles the full OAuth callback flow:
   * exchange code -> fetch profile -> upsert user -> sign JWT.
   */
  async handleCallback(code: string): Promise<OAuthCallbackResult> {
    const accessToken = await this.exchangeCodeForToken(code);
    const profile = await this.fetchGitHubUserProfile(accessToken);
    const user = await this.upsertUser(profile);
    const token = await this.signSessionToken(user.id);

    return { user, token };
  }

  /**
   * Signs a JWT session token for a given user ID.
   */
  async signSessionToken(userId: string): Promise<string> {
    return new SignJWT({ sub: userId })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime("7d")
      .sign(this.jwtSecret);
  }

  /**
   * Verifies a JWT session token and extracts the user ID.
   * Returns null if the token is invalid or expired.
   */
  async verifySessionToken(token: string): Promise<string | null> {
    try {
      const { payload } = await jwtVerify(token, this.jwtSecret);
      return typeof payload.sub === "string" ? payload.sub : null;
    } catch {
      return null;
    }
  }

  private async findUserWhere(condition: SQL): Promise<User | undefined> {
    const [user] = await this.db
      .select()
      .from(users)
      .where(condition)
      .limit(1);

    return user;
  }

  /**
   * Fetches a user by their primary key.
   */
  async getUserById(id: string): Promise<User | undefined> {
    return this.findUserWhere(eq(users.id, id));
  }

  /**
   * Fetches a user by their GitHub ID.
   */
  async getUserByGithubId(githubId: string): Promise<User | undefined> {
    return this.findUserWhere(eq(users.githubId, githubId));
  }

  /**
   * Formats a User record with snake_case aliases for API responses.
   */
  normalizeUser(user: User): NormalizedUser {
    return {
      ...user,
      avatar_url: user.avatarUrl,
      github_id: user.githubId,
      name: user.username,
      created_at: user.createdAt,
      updated_at: user.updatedAt,
    };
  }
}

const authService = new AuthService();

export default authService;

// Bound exports retained for unrefactored callers and authMiddleware defaults.
export const verifySessionToken = (token: string): Promise<string | null> =>
  authService.verifySessionToken(token);

export const getUserById = (id: string): Promise<User | undefined> =>
  authService.getUserById(id);

export const getUserByGithubId = (
  githubId: string,
): Promise<User | undefined> => authService.getUserByGithubId(githubId);
