import { API_BASE_URL, apiClient } from "./client";
import type { AuthMeResponse } from "../types";

export const authApi = {
  getLoginUrl: (): string => `${API_BASE_URL}/auth/github`,

  getMe: (token: string, signal?: AbortSignal): Promise<AuthMeResponse> =>
    apiClient<AuthMeResponse>("/auth/me", { token, signal }),

  logout: (token: string): Promise<null> =>
    apiClient<null>("/auth/logout", { method: "POST", token }),
};
