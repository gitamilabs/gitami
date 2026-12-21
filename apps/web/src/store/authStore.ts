import { create } from "zustand";
import { User } from "../lib/types";
import { ApiClientError, authApi, registerUnauthorizedHandler } from "../lib/api";
import { useBuildStore } from "./buildStore";

const COOKIE_MAX_AGE_SECONDS = 604800; // 7 days (matches apps/api JWT TTL)

function clearSessionStorage(): void {
  if (typeof window === "undefined") return;
  localStorage.removeItem("gitami_token");
  localStorage.removeItem("sentinel_token");
  document.cookie = "gitami_token=; path=/; max-age=0; SameSite=Lax";
  document.cookie = "gitami_team=; path=/; max-age=0; SameSite=Lax";
}

interface AuthState {
  token: string | null;
  user: User | null;
  isLoading: boolean;
  isInitialized: boolean;
  error: string | null;
  setToken: (token: string | null) => void;
  setUser: (user: User | null) => void;
  initialize: () => Promise<void>;
  login: () => void;
  logout: () => Promise<void>;
  fetchUser: () => Promise<void>;
}

let initPromise: Promise<void> | null = null;

export const useAuthStore = create<AuthState>((set, get) => ({
  token: null,
  user: null,
  isLoading: false,
  isInitialized: false,
  error: null,

  setToken: (token: string | null) => {
    if (typeof window !== "undefined") {
      if (token) {
        localStorage.setItem("gitami_token", token);
        document.cookie = `gitami_token=${token}; path=/; max-age=${COOKIE_MAX_AGE_SECONDS}; SameSite=Lax`;
      } else {
        clearSessionStorage();
      }
    }
    set({ token });
  },

  setUser: (user: User | null) => {
    set({ user });
  },

  initialize: async () => {
    if (typeof window === "undefined") return;

    if (get().isInitialized && get().user) {
      return;
    }

    if (initPromise) {
      return initPromise;
    }

    initPromise = (async () => {
      const savedToken = localStorage.getItem("gitami_token");
      if (!savedToken) {
        clearSessionStorage();
        set({ isInitialized: true, token: null, user: null });
        initPromise = null;
        return;
      }

      set({ token: savedToken, isLoading: true });
      try {
        const { user } = await authApi.getMe(savedToken);
        set({ user, isLoading: false, isInitialized: true, error: null });
      } catch (err: unknown) {
        console.warn("Session token invalid or expired. Resetting session:", err);
        clearSessionStorage();
        set({ token: null, user: null, isLoading: false, isInitialized: true, error: null });
      } finally {
        initPromise = null;
      }
    })();

    return initPromise;
  },

  fetchUser: async () => {
    const { token } = get();
    if (!token) return;

    set({ isLoading: true });
    try {
      const { user } = await authApi.getMe(token);
      set({ user, isLoading: false, error: null });
    } catch (err: unknown) {
      if (err instanceof ApiClientError && err.status === 401) {
        set({ isLoading: false, error: null });
        return;
      }
      const message = err instanceof Error ? err.message : "Failed to load user";
      set({ isLoading: false, error: message });
    }
  },

  login: () => {
    if (typeof window !== "undefined") {
      window.location.href = authApi.getLoginUrl();
    }
  },

  logout: async () => {
    const { token } = get();
    if (token) {
      try {
        await authApi.logout(token);
      } catch (err: unknown) {
        console.warn("Logout error:", err);
      }
    }
    clearSessionStorage();
    useBuildStore.getState().reset();
    set({ token: null, user: null, error: null });
    if (typeof window !== "undefined") {
      window.location.href = "/";
    }
  },
}));

registerUnauthorizedHandler(() => {
  clearSessionStorage();
  useBuildStore.getState().reset();
  useAuthStore.setState({
    token: null,
    user: null,
    isLoading: false,
    isInitialized: true,
    error: null,
  });
});
