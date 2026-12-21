import { apiClient, buildQuery } from "./client";
import type {
  CreatePRInput,
  PRData,
  PRIssueItem,
  UpdatePRInput,
} from "../types";

export interface UpdatePRIssueInput {
  isFixed?: boolean;
  title?: string;
  severity?: PRIssueItem["severity"];
}

export interface IngestLinkInput {
  repoUrl?: string;
  repoFullName?: string;
  branch?: string;
}

export const prApi = {
  listPullRequests: (
    repoFullName?: string,
    token?: string,
    projectId?: string,
    signal?: AbortSignal,
    projectSlug?: string,
  ): Promise<{ pullRequests: PRData[] }> => {
    const query = buildQuery({ repoFullName, projectId, projectSlug });
    return apiClient<{ pullRequests: PRData[] }>(`/prs${query}`, {
      token,
      signal,
    });
  },

  ingestLink: (
    token: string,
    payload: IngestLinkInput,
  ): Promise<Record<string, unknown>> =>
    apiClient<Record<string, unknown>>("/prs/ingest-link", {
      method: "POST",
      token,
      body: payload,
    }),

  syncPullRequests: (
    token?: string,
    repoFullName?: string,
  ): Promise<{ pullRequests: PRData[] }> => {
    const query = buildQuery({ repoFullName });
    return apiClient<{ pullRequests: PRData[] }>(`/prs/sync${query}`, {
      method: "POST",
      token,
    });
  },

  getPullRequest: (
    id: string,
    token?: string,
    signal?: AbortSignal,
  ): Promise<{ pullRequest: PRData }> =>
    apiClient<{ pullRequest: PRData }>(`/prs/${encodeURIComponent(id)}`, {
      token,
      signal,
    }),

  reviewPullRequest: (
    id: string,
    token?: string,
  ): Promise<{ pullRequest?: PRData; status?: string; reason?: string }> =>
    apiClient<{ pullRequest?: PRData; status?: string; reason?: string }>(
      `/prs/${encodeURIComponent(id)}/review`,
      {
        method: "POST",
        token,
      },
    ),

  fixSelectedIssues: (
    id: string,
    issueIds: string[],
    token?: string,
  ): Promise<{ fixPrUrl?: string; message?: string }> =>
    apiClient<{ fixPrUrl?: string; message?: string }>(
      `/prs/${encodeURIComponent(id)}/fix`,
      {
        method: "POST",
        token,
        body: { issueIds },
      },
    ),

  createPullRequest: (
    token: string,
    payload: CreatePRInput,
  ): Promise<{ pullRequest: PRData }> =>
    apiClient<{ pullRequest: PRData }>("/prs", {
      method: "POST",
      token,
      body: payload,
    }),

  updatePullRequest: (
    token: string,
    id: string,
    updates: UpdatePRInput,
  ): Promise<{ pullRequest: PRData }> =>
    apiClient<{ pullRequest: PRData }>(`/prs/${encodeURIComponent(id)}`, {
      method: "PATCH",
      token,
      body: updates,
    }),

  deletePullRequest: (token: string, id: string): Promise<null> =>
    apiClient<null>(`/prs/${encodeURIComponent(id)}`, {
      method: "DELETE",
      token,
    }),

  updateIssue: (
    token: string,
    issueId: string,
    updates: UpdatePRIssueInput,
  ): Promise<{ issue: PRIssueItem }> =>
    apiClient<{ issue: PRIssueItem }>(
      `/prs/issues/${encodeURIComponent(issueId)}`,
      {
        method: "PATCH",
        token,
        body: updates,
      },
    ),
};

export const prsApi = prApi;
