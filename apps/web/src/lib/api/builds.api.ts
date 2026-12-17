import { apiClient } from "./client";
import type { Build } from "../types";

export interface UpdateBuildInput {
  status?: Build["status"];
  stage?: string;
  error?: string;
}

export const buildsApi = {
  getBuild: (
    token: string,
    buildId: string,
    signal?: AbortSignal,
  ): Promise<{ build: Build }> =>
    apiClient<{ build: Build }>(`/builds/${encodeURIComponent(buildId)}`, {
      token,
      signal,
    }),

  cancelBuild: (token: string, buildId: string): Promise<{ build: Build }> =>
    apiClient<{ build: Build }>(
      `/builds/${encodeURIComponent(buildId)}/cancel`,
      {
        method: "POST",
        token,
      },
    ),

  updateBuild: (
    token: string,
    buildId: string,
    updates: UpdateBuildInput,
  ): Promise<{ build: Build }> =>
    apiClient<{ build: Build }>(`/builds/${encodeURIComponent(buildId)}`, {
      method: "PATCH",
      token,
      body: updates,
    }),

  deleteBuild: (token: string, buildId: string): Promise<null> =>
    apiClient<null>(`/builds/${encodeURIComponent(buildId)}`, {
      method: "DELETE",
      token,
    }),
};
