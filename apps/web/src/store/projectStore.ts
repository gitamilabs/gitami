import { create } from "zustand";
import { Project, ConnectedRepository, UpdateProjectInput } from "../lib/types";
import { teamsApi, projectsApi } from "../lib/api";
import { awaitWithSignal, getErrorMessage, isAbortError, isCacheFresh } from "./storeUtils";

interface ProjectState {
  projects: Project[];
  activeProject: Project | null;
  loadedTeamSlug: string | null;
  isLoading: boolean;
  error: string | null;
  getActiveProject: () => Project | null;
  setActiveProject: (projectOrSlug: Project | string) => void;
  fetchTeamProjects: (
    token: string,
    teamSlug: string,
    force?: boolean,
    signal?: AbortSignal,
  ) => Promise<Project[]>;
  createProject: (
    token: string,
    teamSlug: string,
    name: string,
    description?: string,
  ) => Promise<Project>;
  updateProject: (
    token: string,
    projectIdOrSlug: string,
    updates: UpdateProjectInput,
  ) => Promise<Project>;
  deleteProject: (token: string, projectIdOrSlug: string) => Promise<boolean>;
  fetchProjectDetails: (
    token: string,
    projectIdOrSlug: string,
    force?: boolean,
    signal?: AbortSignal,
  ) => Promise<Project | null>;
  attachRepository: (
    token: string,
    projectIdOrSlug: string,
    repositoryId: string,
    rootDirectory?: string,
  ) => Promise<ConnectedRepository | null>;
  detachRepository: (
    token: string,
    projectIdOrSlug: string,
    repositoryId: string,
  ) => Promise<boolean>;
}

const teamProjectsPromisesMap = new Map<string, Promise<Project[]>>();
const projectDetailsPromisesMap = new Map<string, Promise<Project | null>>();
const teamProjectsFetchedAt = new Map<string, number>();
const projectDetailsFetchedAt = new Map<string, number>();

export const useProjectStore = create<ProjectState>((set, get) => ({
  projects: [],
  activeProject: null,
  loadedTeamSlug: null,
  isLoading: false,
  error: null,

  getActiveProject: () => {
    return get().activeProject || get().projects[0] || null;
  },

  setActiveProject: (projectOrSlug: Project | string) => {
    const { projects } = get();
    if (typeof projectOrSlug === "string") {
      const found = projects.find((p) => p.slug === projectOrSlug || p.id === projectOrSlug);
      if (found) {
        set({ activeProject: found });
      }
    } else {
      set({ activeProject: projectOrSlug });
    }
  },

  fetchTeamProjects: async (
    token: string,
    teamSlug: string,
    force = false,
    signal?: AbortSignal,
  ) => {
    if (!token || !teamSlug || signal?.aborted) return get().projects;

    if (
      !force &&
      get().loadedTeamSlug === teamSlug &&
      isCacheFresh(teamProjectsFetchedAt.get(teamSlug))
    ) {
      return get().projects;
    }

    if (!force && teamProjectsPromisesMap.has(teamSlug)) {
      return awaitWithSignal(
        teamProjectsPromisesMap.get(teamSlug)!,
        signal,
        () => get().projects,
      );
    }

    const promise = (async () => {
      set({ isLoading: true, error: null });
      try {
        const data = await teamsApi.getTeamProjects(token, teamSlug);
        const projects = data.projects || [];
        const currentActive = get().activeProject;

        const nextActive = currentActive
          ? projects.find((p) => p.id === currentActive.id || p.slug === currentActive.slug) ||
            projects[0] ||
            null
          : projects[0] || null;

        teamProjectsFetchedAt.set(teamSlug, Date.now());
        set({ projects, activeProject: nextActive, loadedTeamSlug: teamSlug, isLoading: false });
        return projects;
      } catch (err: unknown) {
        if (isAbortError(err)) {
          set({ isLoading: false });
          return get().projects;
        }
        set({ error: getErrorMessage(err, "Failed to fetch projects"), isLoading: false });
        return get().projects;
      } finally {
        teamProjectsPromisesMap.delete(teamSlug);
      }
    })();

    teamProjectsPromisesMap.set(teamSlug, promise);
    return awaitWithSignal(promise, signal, () => get().projects);
  },

  createProject: async (
    token: string,
    teamSlug: string,
    name: string,
    description?: string,
  ) => {
    set({ isLoading: true, error: null });
    try {
      const data = await teamsApi.createTeamProject(token, teamSlug, name, description);
      const newProj = data.project;
      const updated = [newProj, ...get().projects];
      teamProjectsFetchedAt.set(teamSlug, Date.now());
      set({ projects: updated, activeProject: newProj, isLoading: false });
      return newProj;
    } catch (err: unknown) {
      set({ error: getErrorMessage(err, "Failed to create project"), isLoading: false });
      throw err;
    }
  },

  updateProject: async (
    token: string,
    projectIdOrSlug: string,
    updates: UpdateProjectInput,
  ) => {
    set({ isLoading: true, error: null });
    try {
      const data = await projectsApi.updateProject(token, projectIdOrSlug, updates);
      const updatedProj = data.project;
      const updatedList = get().projects.map((p) =>
        p.id === updatedProj.id || p.slug === projectIdOrSlug ? { ...p, ...updatedProj } : p,
      );
      const currentActive = get().activeProject;
      const nextActive =
        currentActive &&
        (currentActive.id === updatedProj.id || currentActive.slug === projectIdOrSlug)
          ? { ...currentActive, ...updatedProj }
          : currentActive;

      const now = Date.now();
      projectDetailsFetchedAt.set(updatedProj.id, now);
      if (updatedProj.slug) {
        projectDetailsFetchedAt.set(updatedProj.slug, now);
      }

      set({
        projects: updatedList,
        activeProject: nextActive,
        isLoading: false,
      });
      return updatedProj;
    } catch (err: unknown) {
      set({ error: getErrorMessage(err, "Failed to update project"), isLoading: false });
      throw err;
    }
  },

  deleteProject: async (token: string, projectIdOrSlug: string) => {
    set({ isLoading: true, error: null });
    try {
      await projectsApi.deleteProject(token, projectIdOrSlug);
      const target = get().projects.find(
        (p) => p.id === projectIdOrSlug || p.slug === projectIdOrSlug,
      );
      const remaining = get().projects.filter(
        (p) => p.id !== projectIdOrSlug && p.slug !== projectIdOrSlug,
      );
      projectDetailsFetchedAt.delete(projectIdOrSlug);
      if (target) {
        projectDetailsFetchedAt.delete(target.id);
        if (target.slug) {
          projectDetailsFetchedAt.delete(target.slug);
        }
      }
      set({
        projects: remaining,
        activeProject: remaining[0] || null,
        isLoading: false,
      });
      return true;
    } catch (err: unknown) {
      set({ error: getErrorMessage(err, "Failed to delete project"), isLoading: false });
      throw err;
    }
  },

  fetchProjectDetails: async (
    token: string,
    projectIdOrSlug: string,
    force = false,
    signal?: AbortSignal,
  ) => {
    if (!token || !projectIdOrSlug || signal?.aborted) return null;

    const currentActive = get().activeProject;
    if (
      !force &&
      currentActive &&
      (currentActive.id === projectIdOrSlug || currentActive.slug === projectIdOrSlug) &&
      currentActive.repositories !== undefined &&
      isCacheFresh(projectDetailsFetchedAt.get(projectIdOrSlug))
    ) {
      return currentActive;
    }

    if (!force && projectDetailsPromisesMap.has(projectIdOrSlug)) {
      return awaitWithSignal(
        projectDetailsPromisesMap.get(projectIdOrSlug)!,
        signal,
        () => null,
      );
    }

    const promise = (async () => {
      try {
        const data = await projectsApi.getProject(token, projectIdOrSlug);
        const projectWithDetails: Project = {
          ...data.project,
          repositories: data.repositories || [],
          latestBuild: data.builds?.[0] || null,
          repositoryCount: (data.repositories || []).length,
        };

        const now = Date.now();
        projectDetailsFetchedAt.set(projectIdOrSlug, now);
        projectDetailsFetchedAt.set(projectWithDetails.id, now);
        if (projectWithDetails.slug) {
          projectDetailsFetchedAt.set(projectWithDetails.slug, now);
        }

        set((state) => ({
          activeProject: projectWithDetails,
          error: null,
          projects: state.projects.some((p) => p.id === projectWithDetails.id)
            ? state.projects.map((p) => (p.id === projectWithDetails.id ? projectWithDetails : p))
            : [projectWithDetails, ...state.projects],
        }));

        return projectWithDetails;
      } catch (err: unknown) {
        if (isAbortError(err)) {
          return null;
        }
        console.warn("Could not fetch project details:", err);
        set({ error: getErrorMessage(err, "Failed to fetch project details") });
        return null;
      } finally {
        projectDetailsPromisesMap.delete(projectIdOrSlug);
      }
    })();

    projectDetailsPromisesMap.set(projectIdOrSlug, promise);
    return awaitWithSignal(promise, signal, () => null);
  },

  attachRepository: async (
    token: string,
    projectIdOrSlug: string,
    repositoryId: string,
    rootDirectory?: string,
  ) => {
    try {
      const res = await projectsApi.attachRepository(
        token,
        projectIdOrSlug,
        repositoryId,
        rootDirectory,
      );
      if (res.repository) {
        await get().fetchProjectDetails(token, projectIdOrSlug, true);
        return res.repository;
      }
      return null;
    } catch (err: unknown) {
      console.error("Failed to attach repository:", err);
      set({ error: getErrorMessage(err, "Failed to attach repository") });
      throw err;
    }
  },

  detachRepository: async (
    token: string,
    projectIdOrSlug: string,
    repositoryId: string,
  ) => {
    try {
      await projectsApi.detachRepository(token, projectIdOrSlug, repositoryId);
      set((state) => {
        const currentActive = state.activeProject;
        if (
          currentActive &&
          (currentActive.id === projectIdOrSlug || currentActive.slug === projectIdOrSlug)
        ) {
          const updatedRepos = (currentActive.repositories || []).filter(
            (r) => r.id !== repositoryId,
          );
          const updatedActive = {
            ...currentActive,
            repositories: updatedRepos,
            repositoryCount: updatedRepos.length,
          };
          return {
            activeProject: updatedActive,
            projects: state.projects.map((p) =>
              p.id === updatedActive.id ? updatedActive : p,
            ),
          };
        }
        return {};
      });

      await get().fetchProjectDetails(token, projectIdOrSlug, true);
      return true;
    } catch (err: unknown) {
      console.error("Failed to detach repository:", err);
      set({ error: getErrorMessage(err, "Failed to detach repository") });
      return false;
    }
  },
}));
