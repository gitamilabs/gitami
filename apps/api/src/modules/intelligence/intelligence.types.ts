import type { MiddlewareHandler } from "hono";
import type { StatusCodes } from "http-status-codes";
import type { db } from "@/db";
import type { AuthContextVariables } from "@/middlewares/auth.middleware";
import type { getProjectForUser } from "@/modules/projects/projects.service";
import type {
  fetchAIService,
  getAIServiceUrl,
} from "@/utils/ai-client";

export type IntelligenceDatabase = typeof db;

export interface TenancyInput {
  repo_id?: string;
  project_id?: string;
  [key: string]: unknown;
}

export interface EnrichedTenancyPayload {
  repo_id: string;
  project_id: string;
  team_id: string;
  user_id: string;
  root_directory: string;
  [key: string]: unknown;
}

export interface ProxyJsonResult {
  status: StatusCodes;
  data: unknown;
}

export interface IntelligenceServiceDeps {
  db?: IntelligenceDatabase;
  getProjectForUser?: typeof getProjectForUser;
  fetchAIService?: typeof fetchAIService;
  getAIServiceUrl?: typeof getAIServiceUrl;
  fetch?: typeof fetch;
}

export interface IntelligenceRouterDeps {
  authMiddleware?: MiddlewareHandler<{ Variables: AuthContextVariables }>;
}
