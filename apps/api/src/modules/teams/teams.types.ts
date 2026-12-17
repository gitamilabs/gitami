import type { MiddlewareHandler } from "hono";
import type { db } from "@/db";
import type {
  ConnectedRepository,
  IndexJob,
  OrganizationMember,
  Project,
} from "@/db/schema";
import type { AuthContextVariables } from "@/middlewares/auth.middleware";

export type TeamsDatabase = typeof db;

export type TeamRole = "OWNER" | "MEMBER" | "VIEWER";

export type TeamProjectStatus = "IDLE" | "BUILDING" | "READY";

export interface TeamProjectWithMetadata extends Project {
  repositoryCount: number;
  repositories: ConnectedRepository[];
  latestBuild: IndexJob | null;
  status: TeamProjectStatus;
}

export interface TeamMemberUserSummary {
  id: string;
  username: string;
  email: string | null;
  avatarUrl: string | null;
}

export interface TeamMemberWithUser extends OrganizationMember {
  user: TeamMemberUserSummary;
}

export interface TeamsServiceDeps {
  db?: TeamsDatabase;
}

export interface TeamsRouterDeps {
  authMiddleware?: MiddlewareHandler<{ Variables: AuthContextVariables }>;
}
