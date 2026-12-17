import { apiClient, apiStream, buildQuery } from "./client";
import type {
  AIServiceConfig,
  ChatRequest,
  ChatResponse,
  HealthResponse,
  PromptInfo,
  PromptsResponse,
  PromptUpdateResponse,
  ReposResponse,
  SSEEvent,
} from "../types";

export interface InvestigateParams {
  query: string;
  repoId: string;
  branch?: string;
  isIncident?: boolean;
  incidentContext?: Record<string, unknown>;
  maxSteps?: number;
}

export interface AnalyzeIssueParams {
  repoId: string;
  issueNumber: number;
  title: string;
  body?: string;
  author?: string;
  labels?: string[];
  existingIssues?: Record<string, unknown>[];
}

export interface GenerateDocParams {
  repoId: string;
  docType?: string;
  topic: string;
  branch?: string;
  feedToKb?: boolean;
  mergedPrs?: Record<string, unknown>[];
}

export interface PlanCodeFixParams {
  repoId: string;
  issueTitle: string;
  issueDescription: string;
  triggerSource?: string;
  affectedFiles?: string[];
  branch?: string;
}

export interface ExecuteCodeFixParams {
  plan: Record<string, unknown>;
  existingFileContents: Record<string, string>;
  maintainerNotes?: string;
}

function resolveToken(token?: string | null): string | null | undefined {
  if (token !== undefined) return token;
  return typeof window !== "undefined"
    ? window.localStorage.getItem("gitami_token")
    : null;
}

export const aiApi = {
  checkHealth: (signal?: AbortSignal): Promise<HealthResponse> =>
    apiClient<HealthResponse>("/intelligence/health", { signal }),

  getConfig: (
    token?: string | null,
    signal?: AbortSignal,
  ): Promise<AIServiceConfig> =>
    apiClient<AIServiceConfig>("/intelligence/config", {
      token: resolveToken(token),
      signal,
    }),

  listPrompts: (
    token?: string | null,
    signal?: AbortSignal,
  ): Promise<PromptsResponse> =>
    apiClient<PromptsResponse>("/intelligence/prompts", {
      token: resolveToken(token),
      signal,
    }),

  getPrompt: (
    key: string,
    token?: string | null,
    signal?: AbortSignal,
  ): Promise<PromptInfo> =>
    apiClient<PromptInfo>(`/intelligence/prompts/${encodeURIComponent(key)}`, {
      token: resolveToken(token),
      signal,
    }),

  updatePrompt: (
    key: string,
    text: string,
    token?: string | null,
  ): Promise<PromptUpdateResponse> =>
    apiClient<PromptUpdateResponse>(
      `/intelligence/prompts/${encodeURIComponent(key)}`,
      {
        method: "PUT",
        token: resolveToken(token),
        body: { text },
      },
    ),

  resetPrompt: (
    key: string,
    token?: string | null,
  ): Promise<PromptUpdateResponse> =>
    apiClient<PromptUpdateResponse>(
      `/intelligence/prompts/${encodeURIComponent(key)}/reset`,
      {
        method: "POST",
        token: resolveToken(token),
      },
    ),

  listRepos: (
    token?: string | null,
    signal?: AbortSignal,
  ): Promise<ReposResponse> =>
    apiClient<ReposResponse>("/intelligence/repos", {
      token: resolveToken(token),
      signal,
    }),

  chatQuery: (
    payload: ChatRequest,
    token?: string | null,
    signal?: AbortSignal,
  ): Promise<ChatResponse> =>
    apiClient<ChatResponse>("/intelligence/chat", {
      method: "POST",
      token: resolveToken(token),
      body: payload,
      signal,
    }),

  streamChat: async (
    payload: ChatRequest,
    onEvent: (event: SSEEvent) => void,
    onError: (err: Error) => void,
    onComplete: () => void,
    signal?: AbortSignal,
    token?: string | null,
  ): Promise<void> => {
    try {
      await apiStream<SSEEvent>("/intelligence/chat/stream", {
        token: resolveToken(token),
        body: payload,
        signal,
        onEvent,
      });
      onComplete();
    } catch (err: unknown) {
      if (err instanceof Error && err.name === "AbortError") {
        onComplete();
      } else {
        onError(err instanceof Error ? err : new Error(String(err)));
      }
    }
  },

  getGraphReport: (
    repoId: string,
    branch: string = "main",
    token?: string | null,
    signal?: AbortSignal,
  ): Promise<{ status: string; repo_id: string; report_markdown: string }> => {
    const query = buildQuery({ branch });
    return apiClient<{
      status: string;
      repo_id: string;
      report_markdown: string;
    }>(`/intelligence/graph-report/${encodeURIComponent(repoId)}${query}`, {
      token: resolveToken(token),
      signal,
    });
  },

  investigate: (
    params: InvestigateParams,
    token?: string | null,
  ): Promise<Record<string, unknown>> =>
    apiClient<Record<string, unknown>>("/intelligence/investigate", {
      method: "POST",
      token: resolveToken(token),
      body: {
        query: params.query,
        repo_id: params.repoId,
        branch: params.branch || "main",
        is_incident: params.isIncident || false,
        incident_context: params.incidentContext,
        max_steps: params.maxSteps || 8,
      },
    }),

  analyzeIssue: (
    params: AnalyzeIssueParams,
    token?: string | null,
  ): Promise<Record<string, unknown>> =>
    apiClient<Record<string, unknown>>("/intelligence/issue/analyze", {
      method: "POST",
      token: resolveToken(token),
      body: {
        repo_id: params.repoId,
        issue_number: params.issueNumber,
        title: params.title,
        body: params.body || "",
        author: params.author || "unknown",
        labels: params.labels || [],
        existing_issues: params.existingIssues,
      },
    }),

  generateDoc: (
    params: GenerateDocParams,
    token?: string | null,
  ): Promise<Record<string, unknown>> =>
    apiClient<Record<string, unknown>>("/intelligence/doc/generate", {
      method: "POST",
      token: resolveToken(token),
      body: {
        repo_id: params.repoId,
        doc_type: params.docType || "workflow_guide",
        topic: params.topic,
        branch: params.branch || "main",
        feed_to_kb: params.feedToKb !== false,
        merged_prs: params.mergedPrs,
      },
    }),

  planCodeFix: (
    params: PlanCodeFixParams,
    token?: string | null,
  ): Promise<Record<string, unknown>> =>
    apiClient<Record<string, unknown>>("/intelligence/code/plan", {
      method: "POST",
      token: resolveToken(token),
      body: {
        repo_id: params.repoId,
        issue_title: params.issueTitle,
        issue_description: params.issueDescription,
        trigger_source: params.triggerSource || "review",
        affected_files: params.affectedFiles,
        branch: params.branch || "main",
      },
    }),

  executeCodeFix: (
    params: ExecuteCodeFixParams,
    token?: string | null,
  ): Promise<Record<string, unknown>> =>
    apiClient<Record<string, unknown>>("/intelligence/code/execute", {
      method: "POST",
      token: resolveToken(token),
      body: {
        plan: params.plan,
        existing_file_contents: params.existingFileContents,
        maintainer_notes: params.maintainerNotes,
      },
    }),
};

export const intelligenceApi = aiApi;
