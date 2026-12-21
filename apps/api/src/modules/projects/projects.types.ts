import type { MiddlewareHandler } from "hono";
import type { db } from "@/db";
import type {
  ConnectedRepository,
  IndexJob,
  Organization,
  Project,
} from "@/db/schema";
import type { AuthContextVariables } from "@/middlewares/auth.middleware";
import type {
  getInstallationAccessToken,
  getInstallationTokenForRepo,
} from "@/modules/github/github-app.service";
import type { listPullRequestsForProject } from "@/modules/pr/pr.service";
import type { JobsService } from "@/modules/jobs/jobs.service";
import type { fetchAIService } from "@/utils/ai-client";

export type ProjectsDatabase = typeof db;
export type FetchAIServiceFn = typeof fetchAIService;
export type GetInstallationAccessTokenFn = typeof getInstallationAccessToken;
export type GetInstallationTokenForRepoFn = typeof getInstallationTokenForRepo;
export type ListPullRequestsForProjectFn = typeof listPullRequestsForProject;
export type ProjectsJobsQueue = Pick<JobsService, "enqueue">;

export type PipelineStageKey =
  | "SNAPSHOT"
  | "DISCOVERY"
  | "AST_ANALYSIS"
  | "GRAPH_INDEXING"
  | "SEMANTIC_INDEXING"
  | "VALIDATION"
  | "DIFF"
  | "AFFECTED_DISCOVERY"
  | "DELETIONS"
  | "RECONCILIATION"
  | "RELATIONSHIPS"
  | "REWIRING";

export type PipelineStageStatus = "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED";

export interface BuildStage {
  key: PipelineStageKey;
  name: string;
  status: PipelineStageStatus;
}

export type FormattedBuild = IndexJob & {
  currentStage: string;
  stages: BuildStage[];
};

export interface ProjectAccessContext {
  project: Project;
  organization: Organization;
}

export interface ProjectDetails {
  project: Project;
  organization: Organization;
  repositories: ConnectedRepository[];
  builds: FormattedBuild[];
}

export interface AIGraphPayload {
  nodes?: unknown[];
  edges?: unknown[];
  communities?: unknown[];
  stats?: {
    nodeCount?: number;
    edgeCount?: number;
    communityCount?: number;
  };
  total_nodes?: number;
  total_edges?: number;
}

export interface AIIngestResultPayload {
  symbols_parsed?: number;
  files_parsed?: number;
  packages?: unknown;
  edges_count?: number;
  duration_seconds?: number;
  detail?: string;
  error?: string;
}

export interface AIIngestStreamEvent {
  status?: string;
  stage?: string;
  stats?: Record<string, unknown>;
  error?: string | null;
}

export type KnowledgeMapGraphResponse =
  | {
      status: "NO_REPOSITORY";
      message: string;
      nodes: [];
      edges: [];
    }
  | {
      status: "NOT_INDEXED";
      repository: ConnectedRepository;
      build?: FormattedBuild;
      message: string;
      nodes: [];
      edges: [];
    }
  | {
      status: "BUILDING";
      build: FormattedBuild;
      repository: ConnectedRepository;
      message: string;
      nodes: [];
      edges: [];
    }
  | {
      status: "FAILED";
      build: FormattedBuild;
      repository: ConnectedRepository;
      message: string;
      nodes: [];
      edges: [];
    }
  | {
      status: "READY";
      repository: ConnectedRepository;
      build: FormattedBuild;
      nodes: unknown[];
      edges: unknown[];
      communities: unknown[];
      stats: {
        nodeCount: number;
        edgeCount: number;
        communityCount: number;
      };
      totalNodes: number;
      totalEdges: number;
    };

export interface ProjectsServiceDeps {
  db?: ProjectsDatabase;
  fetchAIService?: FetchAIServiceFn;
  getInstallationAccessToken?: GetInstallationAccessTokenFn;
  getInstallationTokenForRepo?: GetInstallationTokenForRepoFn;
  listPullRequestsForProject?: ListPullRequestsForProjectFn;
  jobsService?: ProjectsJobsQueue;
}

export interface ProjectsRouterDeps {
  authMiddleware?: MiddlewareHandler<{ Variables: AuthContextVariables }>;
}
