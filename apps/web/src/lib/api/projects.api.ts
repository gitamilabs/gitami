import { buildsApi } from "./builds.api";
import { apiClient, buildQuery } from "./client";
import type {
  Build,
  ConnectedRepository,
  GraphData,
  PRData,
  Project,
  Team,
  UpdateProjectInput,
} from "../types";

export interface ProjectDetailsResponse {
  project: Project;
  organization: Team;
  repositories: ConnectedRepository[];
  builds: Build[];
}

export const projectsApi = {
  getProject: (
    token: string,
    projectIdOrSlug: string,
    signal?: AbortSignal,
  ): Promise<ProjectDetailsResponse> =>
    apiClient<ProjectDetailsResponse>(
      `/projects/${encodeURIComponent(projectIdOrSlug)}`,
      { token, signal },
    ),

  attachRepository: (
    token: string,
    projectIdOrSlug: string,
    repositoryId: string,
    rootDirectory?: string,
  ): Promise<{ repository: ConnectedRepository }> =>
    apiClient<{ repository: ConnectedRepository }>(
      `/projects/${encodeURIComponent(projectIdOrSlug)}/repositories`,
      {
        method: "POST",
        token,
        body: {
          repositoryId,
          rootDirectory: rootDirectory?.trim() || undefined,
        },
      },
    ),

  detachRepository: (
    token: string,
    projectIdOrSlug: string,
    repositoryId: string,
  ): Promise<null> =>
    apiClient<null>(
      `/projects/${encodeURIComponent(projectIdOrSlug)}/repositories/${encodeURIComponent(repositoryId)}`,
      {
        method: "DELETE",
        token,
      },
    ),

  getBuilds: (
    token: string,
    projectIdOrSlug: string,
    signal?: AbortSignal,
  ): Promise<{ builds: Build[] }> =>
    apiClient<{ builds: Build[] }>(
      `/projects/${encodeURIComponent(projectIdOrSlug)}/builds`,
      { token, signal },
    ),

  startBuild: (
    token: string,
    projectIdOrSlug: string,
    repositoryId: string,
    branch?: string,
  ): Promise<{ build: Build }> =>
    apiClient<{ build: Build }>(
      `/projects/${encodeURIComponent(projectIdOrSlug)}/builds`,
      {
        method: "POST",
        token,
        body: { repositoryId, branch },
      },
    ),

  getGraph: (
    token: string,
    projectIdOrSlug: string,
    repoId?: string,
    branch?: string,
    maxNodes?: number,
    signal?: AbortSignal,
  ): Promise<GraphData> => {
    const query = buildQuery({ repoId, branch, maxNodes });
    return apiClient<GraphData>(
      `/projects/${encodeURIComponent(projectIdOrSlug)}/graph${query}`,
      { token, signal },
    );
  },

  listProjectPullRequests: (
    token: string,
    projectIdOrSlug: string,
    repoFullName?: string,
    signal?: AbortSignal,
  ): Promise<{ pullRequests: PRData[] }> => {
    const query = buildQuery({ repoFullName });
    return apiClient<{ pullRequests: PRData[] }>(
      `/projects/${encodeURIComponent(projectIdOrSlug)}/prs${query}`,
      { token, signal },
    );
  },

  updateProject: (
    token: string,
    projectIdOrSlug: string,
    updates: UpdateProjectInput,
  ): Promise<{ project: Project }> =>
    apiClient<{ project: Project }>(
      `/projects/${encodeURIComponent(projectIdOrSlug)}`,
      {
        method: "PATCH",
        token,
        body: updates,
      },
    ),

  deleteProject: (token: string, projectIdOrSlug: string): Promise<null> =>
    apiClient<null>(`/projects/${encodeURIComponent(projectIdOrSlug)}`, {
      method: "DELETE",
      token,
    }),

  // Build delegates preserved for callers importing build operations from projectsApi
  getBuild: buildsApi.getBuild,
  cancelBuild: buildsApi.cancelBuild,
  updateBuild: buildsApi.updateBuild,
  deleteBuild: buildsApi.deleteBuild,
};
