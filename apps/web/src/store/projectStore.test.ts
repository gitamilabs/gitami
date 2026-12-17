import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { useProjectStore } from "./projectStore";
import type { Project } from "../lib/types";

const originalFetch = globalThis.fetch;

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: "proj_1",
    organizationId: "team_1",
    name: "Gitami Core",
    slug: "gitami-core",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function resetProjectStore() {
  useProjectStore.setState({
    projects: [],
    activeProject: null,
    loadedTeamSlug: null,
    isLoading: false,
    error: null,
  });
}

beforeEach(() => {
  resetProjectStore();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("useProjectStore", () => {
  it("deduplicates concurrent fetchTeamProjects calls and caches empty/non-empty responses until force=true", async () => {
    let callCount = 0;
    const project = makeProject();

    globalThis.fetch = mock(async () => {
      callCount += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            projects: callCount === 1 ? [] : [project],
            team: { id: "team_1", name: "Core", slug: "core" },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const [first, second] = await Promise.all([
      useProjectStore.getState().fetchTeamProjects("tok_1", "core"),
      useProjectStore.getState().fetchTeamProjects("tok_1", "core"),
    ]);

    expect(callCount).toBe(1);
    expect(first).toEqual([]);
    expect(second).toEqual([]);

    // Cached even when projects list is empty
    const cached = await useProjectStore.getState().fetchTeamProjects("tok_1", "core");
    expect(callCount).toBe(1);
    expect(cached).toEqual([]);

    // Force refresh bypasses cache
    const forced = await useProjectStore.getState().fetchTeamProjects("tok_1", "core", true);
    expect(callCount).toBe(2);
    expect(forced).toEqual([project]);
  });

  it("deduplicates concurrent fetchProjectDetails calls and caches by slug and id", async () => {
    let callCount = 0;
    const project = makeProject({ id: "proj_2", slug: "alpha" });

    globalThis.fetch = mock(async () => {
      callCount += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            project,
            organization: { id: "team_1", name: "Core", slug: "core" },
            repositories: [],
            builds: [],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const [a, b] = await Promise.all([
      useProjectStore.getState().fetchProjectDetails("tok_1", "alpha"),
      useProjectStore.getState().fetchProjectDetails("tok_1", "alpha"),
    ]);

    expect(callCount).toBe(1);
    expect(a?.slug).toBe("alpha");
    expect(b?.slug).toBe("alpha");

    // Cached by id as well
    const byId = await useProjectStore.getState().fetchProjectDetails("tok_1", "proj_2");
    expect(callCount).toBe(1);
    expect(byId?.id).toBe("proj_2");

    // Force refresh bypasses cache
    await useProjectStore.getState().fetchProjectDetails("tok_1", "alpha", true);
    expect(callCount).toBe(2);
  });

  it("isolates AbortSignal per caller so aborting one caller does not cancel shared in-flight fetch", async () => {
    const controller = new AbortController();

    globalThis.fetch = mock(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            project: makeProject({ id: "proj_9", slug: "alpha" }),
            repositories: [],
            builds: [],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const pA = useProjectStore
      .getState()
      .fetchProjectDetails("tok_1", "alpha", true, controller.signal);
    const pB = useProjectStore.getState().fetchProjectDetails("tok_1", "alpha");

    controller.abort();
    const [resA, resB] = await Promise.all([pA, pB]);

    expect(resA).toBeNull();
    expect(resB?.slug).toBe("alpha");
    expect(useProjectStore.getState().error).toBeNull();
    expect(useProjectStore.getState().isLoading).toBe(false);
  });

  it("sets error state from ApiClientError on failed fetchProjectDetails", async () => {
    globalThis.fetch = mock(async () => {
      return new Response(
        JSON.stringify({
          success: false,
          error: { code: "NOT_FOUND", message: "Project not found" },
        }),
        { status: 404, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const res = await useProjectStore.getState().fetchProjectDetails("tok_1", "missing", true);

    expect(res).toBeNull();
    expect(useProjectStore.getState().error).toBe("Project not found");
  });
});
