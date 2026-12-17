import { create } from "zustand";
import {
  ConnectedRepository,
  GitHubInstallation,
  IngestResponse,
  UpdateRepoInput,
} from "../lib/types";
import { githubApi } from "../lib/api";
import { awaitWithSignal, getErrorMessage, isAbortError, isCacheFresh } from "./storeUtils";

interface RepoState {
  connectedRepos: ConnectedRepository[];
  installations: GitHubInstallation[];
  indexedRepos: string[];
  connectedReposLoaded: boolean;
  indexedReposLoaded: boolean;
  installationsLoaded: boolean;
  vectorCount: number;
  graphRepos: string[];
  isLoading: boolean;
  error: string | null;

  fetchConnectedRepos: (
    token: string,
    force?: boolean,
    signal?: AbortSignal,
  ) => Promise<void>;
  syncConnectedRepos: (token: string) => Promise<void>;
  fetchInstallations: (
    token: string,
    force?: boolean,
    signal?: AbortSignal,
  ) => Promise<void>;
  syncInstallations: (token: string) => Promise<void>;
  fetchIndexedRepos: (
    token: string,
    force?: boolean,
    signal?: AbortSignal,
  ) => Promise<void>;
  disconnectRepo: (token: string, repoId: string) => Promise<boolean>;
  updateRepo: (
    token: string,
    repoId: string,
    updates: UpdateRepoInput,
  ) => Promise<ConnectedRepository | null>;
  ingestConnectedRepo: (
    token: string,
    repoId: string,
    branch?: string,
  ) => Promise<IngestResponse | undefined>;
  getInstallUrl: (token: string) => Promise<string>;
}

// Module-level (not store state, so they never trigger re-renders) in-flight
// promise and timestamp trackers to deduplicate concurrent mounts and enforce TTL.
let connectedReposInFlight: Promise<void> | null = null;
let indexedReposInFlight: Promise<void> | null = null;
let installationsInFlight: Promise<void> | null = null;
let connectedReposFetchedAt: number | null = null;
let indexedReposFetchedAt: number | null = null;
let installationsFetchedAt: number | null = null;

export const useRepoStore = create<RepoState>((set, get) => ({
  connectedRepos: [],
  installations: [],
  indexedRepos: [],
  connectedReposLoaded: false,
  indexedReposLoaded: false,
  installationsLoaded: false,
  vectorCount: 0,
  graphRepos: [],
  isLoading: false,
  error: null,

  fetchConnectedRepos: async (token: string, force = false, signal?: AbortSignal) => {
    if (!token || signal?.aborted) return;
    if (!force && get().connectedReposLoaded && isCacheFresh(connectedReposFetchedAt)) return;
    if (!force && connectedReposInFlight) {
      return awaitWithSignal(connectedReposInFlight, signal, () => undefined);
    }

    connectedReposInFlight = (async () => {
      set({ isLoading: true, error: null });
      try {
        const data = await githubApi.getRepositories(token, force);
        connectedReposFetchedAt = Date.now();
        set({
          connectedRepos: data.repositories || [],
          connectedReposLoaded: true,
          isLoading: false,
        });
      } catch (err: unknown) {
        if (isAbortError(err)) {
          set({ isLoading: false });
          return;
        }
        console.warn("Failed to fetch connected repositories:", err);
        set({
          isLoading: false,
          error: getErrorMessage(err, "Failed to fetch connected repositories"),
        });
      } finally {
        connectedReposInFlight = null;
      }
    })();
    return awaitWithSignal(connectedReposInFlight, signal, () => undefined);
  },

  syncConnectedRepos: async (token: string) => {
    if (!token) return;
    set({ isLoading: true, error: null });
    try {
      const data = await githubApi.syncRepositories(token);
      connectedReposFetchedAt = Date.now();
      set({
        connectedRepos: data.repositories || [],
        connectedReposLoaded: true,
        isLoading: false,
      });
    } catch (err: unknown) {
      console.warn("Failed to sync connected repositories:", err);
      set({
        isLoading: false,
        error: getErrorMessage(err, "Failed to sync connected repositories"),
      });
    }
  },

  fetchInstallations: async (token: string, force = false, signal?: AbortSignal) => {
    if (!token || signal?.aborted) return;
    if (!force && get().installationsLoaded && isCacheFresh(installationsFetchedAt)) return;
    if (!force && installationsInFlight) {
      return awaitWithSignal(installationsInFlight, signal, () => undefined);
    }

    installationsInFlight = (async () => {
      try {
        const data = await githubApi.getInstallations(token);
        installationsFetchedAt = Date.now();
        set({
          installations: data.installations || [],
          installationsLoaded: true,
        });
      } catch (err: unknown) {
        if (isAbortError(err)) {
          return;
        }
        console.warn("Failed to fetch installations:", err);
        set({ error: getErrorMessage(err, "Failed to fetch installations") });
      } finally {
        installationsInFlight = null;
      }
    })();
    return awaitWithSignal(installationsInFlight, signal, () => undefined);
  },

  // Scoped to the current user's own repos only — never a global list.
  fetchIndexedRepos: async (token: string, force = false, signal?: AbortSignal) => {
    if (!token || signal?.aborted) return;
    if (!force && get().indexedReposLoaded && isCacheFresh(indexedReposFetchedAt)) return;
    if (!force && indexedReposInFlight) {
      return awaitWithSignal(indexedReposInFlight, signal, () => undefined);
    }

    indexedReposInFlight = (async () => {
      try {
        const data = await githubApi.listIndexedRepos(token);
        indexedReposFetchedAt = Date.now();
        set({
          indexedRepos: data.repos || [],
          vectorCount: data.vector_count || 0,
          indexedReposLoaded: true,
        });
      } catch (err: unknown) {
        if (isAbortError(err)) {
          return;
        }
        console.warn("Failed to fetch indexed repos:", err);
        set({
          indexedReposLoaded: true,
          error: getErrorMessage(err, "Failed to fetch indexed repositories"),
        });
      } finally {
        indexedReposInFlight = null;
      }
    })();
    return awaitWithSignal(indexedReposInFlight, signal, () => undefined);
  },

  // Forces a live GitHub re-sync (not just a re-read of cached DB rows) —
  // catches repos added to an existing installation that never triggered a
  // redirect or webhook back to the app.
  syncInstallations: async (token: string) => {
    set({ isLoading: true, error: null });
    try {
      const data = await githubApi.syncInstallations(token);
      connectedReposFetchedAt = Date.now();
      set({
        connectedRepos: data.repositories || [],
        connectedReposLoaded: true,
        isLoading: false,
      });
    } catch (err: unknown) {
      console.warn("Failed to sync GitHub installations:", err);
      set({
        isLoading: false,
        error: getErrorMessage(err, "Failed to sync GitHub installations"),
      });
    }
  },

  disconnectRepo: async (token: string, repoId: string): Promise<boolean> => {
    try {
      await githubApi.disconnectRepository(token, repoId);
      set((state) => ({
        connectedRepos: state.connectedRepos.filter((r) => r.id !== repoId),
      }));
      return true;
    } catch (err: unknown) {
      set({ error: getErrorMessage(err, "Failed to disconnect repository") });
      return false;
    }
  },

  updateRepo: async (token: string, repoId: string, updates: UpdateRepoInput) => {
    try {
      const res = await githubApi.updateRepository(token, repoId, updates);
      const updated = res.repository;
      set((state) => ({
        connectedRepos: state.connectedRepos.map((r) => (r.id === repoId ? { ...r, ...updated } : r)),
      }));
      return updated;
    } catch (err: unknown) {
      set({ error: getErrorMessage(err, "Failed to update repository") });
      return null;
    }
  },

  ingestConnectedRepo: async (
    token: string,
    repoId: string,
    branch?: string,
  ): Promise<IngestResponse | undefined> => {
    const res = await githubApi.ingestRepository(token, repoId, branch);
    await get().fetchIndexedRepos(token, true);
    return res.ingestResult;
  },

  getInstallUrl: async (token: string): Promise<string> => {
    const data = await githubApi.getInstallUrl(token);
    return data.installUrl;
  },
}));
