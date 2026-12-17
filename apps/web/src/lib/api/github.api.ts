import { apiClient, buildQuery } from "./client";
import type {
  ConnectedRepository,
  IngestRepoResult,
  InstallationsResponse,
  InstallUrlResponse,
  RepositoriesResponse,
  UpdateRepoInput,
} from "../types";

export const githubApi = {
  getInstallUrl: (
    token: string,
    teamSlug?: string,
    projectSlug?: string,
  ): Promise<InstallUrlResponse> => {
    const query = buildQuery({ teamSlug, projectSlug });
    return apiClient<InstallUrlResponse>(`/github/install-url${query}`, {
      token,
    });
  },

  getInstallations: (
    token: string,
    signal?: AbortSignal,
  ): Promise<InstallationsResponse> =>
    apiClient<InstallationsResponse>("/github/installations", {
      token,
      signal,
    }),

  getRepositories: (
    token: string,
    force = false,
    signal?: AbortSignal,
  ): Promise<RepositoriesResponse> => {
    const query = buildQuery({ force: force ? "true" : undefined });
    return apiClient<RepositoriesResponse>(`/github/repositories${query}`, {
      token,
      signal,
    });
  },

  syncRepositories: (
    token: string,
  ): Promise<{ count: number; repositories: ConnectedRepository[] }> =>
    apiClient<{ count: number; repositories: ConnectedRepository[] }>(
      "/github/repositories/sync",
      {
        method: "POST",
        token,
      },
    ),

  getRepository: (
    token: string,
    repoId: string,
    signal?: AbortSignal,
  ): Promise<{ repository: ConnectedRepository }> =>
    apiClient<{ repository: ConnectedRepository }>(
      `/github/repositories/${encodeURIComponent(repoId)}`,
      { token, signal },
    ),

  getRepositoryDirectories: (
    token: string,
    repoId: string,
    branch?: string,
    signal?: AbortSignal,
  ): Promise<{ directories: string[] }> => {
    const query = buildQuery({ branch });
    return apiClient<{ directories: string[] }>(
      `/github/repositories/${encodeURIComponent(repoId)}/directories${query}`,
      { token, signal },
    );
  },

  updateRepository: (
    token: string,
    repoId: string,
    updates: UpdateRepoInput,
  ): Promise<{ repository: ConnectedRepository }> =>
    apiClient<{ repository: ConnectedRepository }>(
      `/github/repositories/${encodeURIComponent(repoId)}`,
      {
        method: "PATCH",
        token,
        body: updates,
      },
    ),

  disconnectRepository: (token: string, repoId: string): Promise<null> =>
    apiClient<null>(`/github/repositories/${encodeURIComponent(repoId)}`, {
      method: "DELETE",
      token,
    }),

  handleInstallationCallback: (
    token: string,
    installationId: string,
    setupAction?: string,
  ): Promise<unknown> => {
    const query = buildQuery({
      installation_id: installationId,
      setup_action: setupAction,
    });
    return apiClient<unknown>(`/github/callback${query}`, { token });
  },

  ingestRepository: (
    token: string,
    repoId: string,
    branch?: string,
  ): Promise<IngestRepoResult> =>
    apiClient<IngestRepoResult>(
      `/github/repositories/${encodeURIComponent(repoId)}/ingest`,
      {
        method: "POST",
        token,
        body: { branch },
      },
    ),

  ingestLocal: (
    token: string,
    payload: { repo_id: string; repo_dir: string; branch?: string },
  ): Promise<IngestRepoResult> =>
    apiClient<IngestRepoResult>("/github/ingest-local", {
      method: "POST",
      token,
      body: payload,
    }),

  listIndexedRepos: (
    token: string,
    signal?: AbortSignal,
  ): Promise<{ repos: string[]; vector_count?: number }> =>
    apiClient<{ repos: string[]; vector_count?: number }>(
      "/github/indexed-repos",
      { token, signal },
    ),

  syncInstallations: (
    token: string,
  ): Promise<{ repositories: ConnectedRepository[] }> =>
    apiClient<{ repositories: ConnectedRepository[] }>("/github/sync", {
      method: "POST",
      token,
    }),
};
