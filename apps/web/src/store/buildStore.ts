import { create } from "zustand";
import { Build } from "../lib/types";
import { projectsApi } from "../lib/api";
import { awaitWithSignal, getErrorMessage, isAbortError, isCacheFresh } from "./storeUtils";

const BUILD_CACHE_TTL_MS = 15_000;

interface BuildState {
  builds: Build[];
  activeBuild: Build | null;
  loadedProjectKey: string | null;
  isLoading: boolean;
  error: string | null;
  getActiveBuilds: () => Build[];
  fetchProjectBuilds: (
    token: string,
    projectIdOrSlug: string,
    force?: boolean,
    signal?: AbortSignal,
  ) => Promise<Build[]>;
  fetchBuildDetails: (
    token: string,
    buildId: string,
    force?: boolean,
    signal?: AbortSignal,
  ) => Promise<Build | null>;
  startBuild: (
    token: string,
    projectIdOrSlug: string,
    repositoryId: string,
    branch?: string,
  ) => Promise<Build>;
  cancelBuild: (token: string, buildId: string) => Promise<Build | null>;
  deleteBuild: (token: string, buildId: string) => Promise<boolean>;
  reset: () => void;
}

const projectBuildsPromisesMap = new Map<string, Promise<Build[]>>();
const buildDetailsPromisesMap = new Map<string, Promise<Build | null>>();
const projectBuildsFetchedAt = new Map<string, number>();
const buildDetailsFetchedAt = new Map<string, number>();

export const useBuildStore = create<BuildState>((set, get) => ({
  builds: [],
  activeBuild: null,
  loadedProjectKey: null,
  isLoading: false,
  error: null,

  getActiveBuilds: () => {
    return get().builds.filter((b) => b.status === "RUNNING" || b.status === "QUEUED");
  },

  fetchProjectBuilds: async (
    token: string,
    projectIdOrSlug: string,
    force = false,
    signal?: AbortSignal,
  ) => {
    if (!token || !projectIdOrSlug || signal?.aborted) return get().builds;

    if (
      !force &&
      get().loadedProjectKey === projectIdOrSlug &&
      isCacheFresh(projectBuildsFetchedAt.get(projectIdOrSlug), BUILD_CACHE_TTL_MS)
    ) {
      return get().builds;
    }

    if (!force && projectBuildsPromisesMap.has(projectIdOrSlug)) {
      return awaitWithSignal(
        projectBuildsPromisesMap.get(projectIdOrSlug)!,
        signal,
        () => get().builds,
      );
    }

    const promise = (async () => {
      try {
        const data = await projectsApi.getBuilds(token, projectIdOrSlug);
        const builds = data.builds || [];
        projectBuildsFetchedAt.set(projectIdOrSlug, Date.now());
        set({ builds, loadedProjectKey: projectIdOrSlug, error: null });
        return builds;
      } catch (err: unknown) {
        if (isAbortError(err)) {
          return get().builds;
        }
        console.warn("Failed to fetch project builds:", err);
        set({ error: getErrorMessage(err, "Failed to fetch project builds") });
        return get().builds;
      } finally {
        projectBuildsPromisesMap.delete(projectIdOrSlug);
      }
    })();

    projectBuildsPromisesMap.set(projectIdOrSlug, promise);
    return awaitWithSignal(promise, signal, () => get().builds);
  },

  fetchBuildDetails: async (
    token: string,
    buildId: string,
    force = false,
    signal?: AbortSignal,
  ) => {
    if (!token || !buildId || signal?.aborted) return null;

    if (!force && isCacheFresh(buildDetailsFetchedAt.get(buildId), BUILD_CACHE_TTL_MS)) {
      const existing =
        (get().activeBuild?.id === buildId ? get().activeBuild : null) ||
        get().builds.find((b) => b.id === buildId) ||
        null;
      if (existing) {
        if (get().activeBuild?.id !== buildId) {
          set({ activeBuild: existing });
        }
        return existing;
      }
    }

    if (!force && buildDetailsPromisesMap.has(buildId)) {
      return awaitWithSignal(
        buildDetailsPromisesMap.get(buildId)!,
        signal,
        () => null,
      );
    }

    const promise = (async () => {
      try {
        const data = await projectsApi.getBuild(token, buildId);
        const build = data.build;
        if (build) {
          buildDetailsFetchedAt.set(buildId, Date.now());
          set((state) => ({
            activeBuild: build,
            error: null,
            builds: state.builds.some((b) => b.id === build.id)
              ? state.builds.map((b) => (b.id === build.id ? build : b))
              : [build, ...state.builds],
          }));
        }
        return build || null;
      } catch (err: unknown) {
        if (isAbortError(err)) {
          return null;
        }
        console.warn("Failed to fetch build details:", err);
        set({ error: getErrorMessage(err, "Failed to fetch build details") });
        return null;
      } finally {
        buildDetailsPromisesMap.delete(buildId);
      }
    })();

    buildDetailsPromisesMap.set(buildId, promise);
    return awaitWithSignal(promise, signal, () => null);
  },

  startBuild: async (
    token: string,
    projectIdOrSlug: string,
    repositoryId: string,
    branch = "main",
  ) => {
    set({ isLoading: true, error: null });
    try {
      const res = await projectsApi.startBuild(token, projectIdOrSlug, repositoryId, branch);
      const newBuild = res.build;
      const updated = [newBuild, ...get().builds.filter((b) => b.id !== newBuild.id)];
      projectBuildsFetchedAt.set(projectIdOrSlug, Date.now());
      buildDetailsFetchedAt.set(newBuild.id, Date.now());
      set({ builds: updated, activeBuild: newBuild, isLoading: false });
      return newBuild;
    } catch (err: unknown) {
      set({ error: getErrorMessage(err, "Failed to start build"), isLoading: false });
      throw err;
    }
  },

  cancelBuild: async (token: string, buildId: string) => {
    try {
      const res = await projectsApi.cancelBuild(token, buildId);
      const updatedBuild = res.build;
      if (updatedBuild) {
        buildDetailsFetchedAt.set(buildId, Date.now());
        set((state) => ({
          builds: state.builds.map((b) => (b.id === updatedBuild.id ? updatedBuild : b)),
          activeBuild: state.activeBuild?.id === updatedBuild.id ? updatedBuild : state.activeBuild,
        }));
      }
      return updatedBuild || null;
    } catch (err: unknown) {
      console.warn("Failed to cancel build:", err);
      set({ error: getErrorMessage(err, "Failed to cancel build") });
      return null;
    }
  },

  deleteBuild: async (token: string, buildId: string) => {
    try {
      await projectsApi.deleteBuild(token, buildId);
      buildDetailsFetchedAt.delete(buildId);
      set((state) => ({
        builds: state.builds.filter((b) => b.id !== buildId),
        activeBuild: state.activeBuild?.id === buildId ? null : state.activeBuild,
      }));
      return true;
    } catch (err: unknown) {
      console.warn("Failed to delete build:", err);
      set({ error: getErrorMessage(err, "Failed to delete build") });
      return false;
    }
  },

  reset: () => {
    projectBuildsPromisesMap.clear();
    buildDetailsPromisesMap.clear();
    projectBuildsFetchedAt.clear();
    buildDetailsFetchedAt.clear();
    set({
      builds: [],
      activeBuild: null,
      loadedProjectKey: null,
      isLoading: false,
      error: null,
    });
  },
}));
