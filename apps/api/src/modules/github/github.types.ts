import type fs from "fs";
import type { MiddlewareHandler } from "hono";
import type { db } from "@/db";
import type {
  ConnectedRepository,
  GitHubInstallation,
  PullRequest,
  User,
} from "@/db/schema";
import type { AuthContextVariables } from "@/middlewares/auth.middleware";
import type { verifySessionToken } from "@/modules/auth/auth.service";
import type { getUserByGithubId } from "@/modules/auth/auth.service";
import type { evaluatePRWithAIService } from "@/modules/pr/pr.service";
import type { JobsService } from "@/modules/jobs/jobs.service";
import type { fetchAIService, getAIServiceUrl } from "@/utils/ai-client";

export type GitHubDatabase = typeof db;
export type FetchFn = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;
export type FetchAIServiceFn = typeof fetchAIService;
export type GetAIServiceUrlFn = typeof getAIServiceUrl;
export type VerifySessionTokenFn = typeof verifySessionToken;
export type GetUserByGithubIdFn = typeof getUserByGithubId;
export type EvaluatePRWithAIServiceFn = typeof evaluatePRWithAIService;
export type WebhookJobsQueue = Pick<JobsService, "enqueue">;

export interface GitHubFsOps {
  existsSync: typeof fs.existsSync;
  readdirSync: typeof fs.readdirSync;
  readFileSync: typeof fs.readFileSync;
}

export interface GitHubAppEnvConfig {
  githubAppId: string;
  githubAppSlug: string;
  githubAppPrivateKey: string;
  githubToken: string;
  jwtSecret: string;
  frontendUrl: string;
}

export interface GitHubAppServiceDeps {
  db?: GitHubDatabase;
  fetch?: FetchFn;
  fetchAIService?: FetchAIServiceFn;
  getAIServiceUrl?: GetAIServiceUrlFn;
  verifySessionToken?: VerifySessionTokenFn;
  fs?: GitHubFsOps;
  env?: Partial<GitHubAppEnvConfig>;
}

export interface WebhookServiceDeps {
  db?: GitHubDatabase;
  fetchAIService?: FetchAIServiceFn;
  getUserByGithubId?: GetUserByGithubIdFn;
  evaluatePRWithAIService?: EvaluatePRWithAIServiceFn;
  getIngestedRepoNames?: () => Promise<Set<string>>;
  isRepoIngested?: (
    repoFullNameOrName: string,
    ingestedNames: Set<string>,
  ) => boolean;
  getInstallationTokenForRepo?: (
    owner: string,
    repo: string,
  ) => Promise<string | null>;
  jobsService?: WebhookJobsQueue;
  webhookSecret?: string;
}

export interface GitHubRouterDeps {
  authMiddleware?: MiddlewareHandler<{ Variables: AuthContextVariables }>;
  nodeEnv?: string;
}

export interface GitHubInstallCallbackInput {
  installationId?: string;
  state?: string;
  authHeader?: string;
}

export interface RepositoryUpdateInput {
  defaultBranch?: string;
  isActive?: boolean;
  name?: string;
  rootDirectory?: string | null;
}

export interface RepositoryIngestResult {
  repository: ConnectedRepository;
  ingestResult: unknown;
}

export interface IndexedReposResult {
  repos: string[];
  vector_count: number;
}

export interface WebhookDispatchResult {
  handled: boolean;
  action?: string;
}

export interface IncrementalReindexParams {
  jobId: string;
  repoId: string;
  baseSha: string;
  headSha: string;
  branch: string;
  projectId: string;
  accessToken?: string;
  rootDirectory?: string;
}

export interface GitHubApiInstallation {
  id: number;
  account?: {
    login?: string;
    id?: number;
  } | null;
  target_type?: string;
}

export interface GitHubApiRepository {
  id: number;
  name: string;
  full_name: string;
  private: boolean;
  html_url: string;
  default_branch?: string | null;
}

export interface GitHubApiPullRequest {
  number: number;
  title?: string;
  body?: string | null;
  state?: string;
  html_url?: string;
  base?: { ref?: string; sha?: string };
  head?: { ref?: string; sha?: string };
  user?: { login?: string };
}

export interface GitHubApiTreeItem {
  path: string;
  type: string;
}

export type SyncedInstallationList = GitHubInstallation[];
export type SyncedRepositoryList = ConnectedRepository[];
export type SyncedPullRequestList = PullRequest[];
export type GitHubUserContext = Pick<User, "id" | "githubId" | "username">;
