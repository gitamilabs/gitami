import type { MiddlewareHandler } from "hono";
import type { db } from "@/db";
import type { PRIssue, PRReview, PullRequest } from "@/db/schema";
import type { AuthContextVariables } from "@/middlewares/auth.middleware";
import type { JobsService } from "@/modules/jobs/jobs.service";
import type {
  getIngestedRepoNames,
  getInstallationTokenForRepo,
  isRepoIngested,
  syncAllConnectedPullRequests,
  syncPullRequestsForRepo,
} from "@/modules/github/github-app.service";
import type { getProjectForUser } from "@/modules/projects/projects.service";
import type { fetchAIService } from "@/utils/ai-client";

export type PRDatabase = typeof db;

export type FetchFn = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type FetchAIServiceFn = typeof fetchAIService;
export type GetInstallationTokenForRepoFn = typeof getInstallationTokenForRepo;
export type SyncPullRequestsForRepoFn = typeof syncPullRequestsForRepo;
export type SyncAllConnectedPullRequestsFn = typeof syncAllConnectedPullRequests;
export type GetIngestedRepoNamesFn = typeof getIngestedRepoNames;
export type IsRepoIngestedFn = typeof isRepoIngested;
export type GetProjectForUserFn = typeof getProjectForUser;
export type PRJobsQueue = Pick<JobsService, "enqueue">;

export interface PRServiceDeps {
  db?: PRDatabase;
  fetch?: FetchFn;
  fetchAIService?: FetchAIServiceFn;
  getInstallationTokenForRepo?: GetInstallationTokenForRepoFn;
  syncPullRequestsForRepo?: SyncPullRequestsForRepoFn;
  syncAllConnectedPullRequests?: SyncAllConnectedPullRequestsFn;
  getIngestedRepoNames?: GetIngestedRepoNamesFn;
  isRepoIngested?: IsRepoIngestedFn;
  getProjectForUser?: GetProjectForUserFn;
  jobsService?: PRJobsQueue;
  githubToken?: string;
}

export interface PRRouterDeps {
  authMiddleware?: MiddlewareHandler<{ Variables: AuthContextVariables }>;
}

export interface EnrichedPullRequest extends PullRequest {
  review: PRReview | null;
  issues: PRIssue[];
}

export interface EvaluatePRSkippedResult {
  status: "skipped_ai_fix";
  reason: string;
}

export type EvaluatePRResult =
  | EnrichedPullRequest
  | EvaluatePRSkippedResult
  | null;

export interface FixPRIssuesResult {
  success: true;
  branch: string;
  fixPrUrl: string;
  fixedIssuesCount: number;
}

export interface AIReviewIssuePayload {
  title?: string;
  description?: string;
  category?: string;
  severity?: string;
  file_path?: string;
  line?: number;
  suggested_fix?: string;
  fix_patch?: string;
}

export interface AIReviewResponsePayload {
  verdict?: string;
  risk_score?: number;
  summary?: string;
  agent_rationale?: string;
  issues?: AIReviewIssuePayload[];
}

export interface AIFixResponsePayload {
  file_fixes?: Array<{
    file_path: string;
    content: string;
  }>;
  plan_rationale?: string;
}

export interface GitHubRefResponse {
  object: {
    sha: string;
  };
}

export interface GitHubFileContentResponse {
  sha: string;
}

export interface GitHubPullRequestResponse {
  html_url: string;
}
