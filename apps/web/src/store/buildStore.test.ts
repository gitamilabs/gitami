import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { useBuildStore } from "./buildStore";
import type { Build } from "../lib/types";

const originalFetch = globalThis.fetch;

function makeBuild(overrides: Partial<Build> = {}): Build {
  return {
    id: "bld_1",
    projectId: "proj_1",
    repositoryId: "repo_1",
    type: "FULL",
    targetCommitSha: "abc123",
    branch: "main",
    status: "COMPLETED",
    progress: 100,
    stage: "VALIDATION",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

beforeEach(() => {
  useBuildStore.setState({
    builds: [],
    activeBuild: null,
    loadedProjectKey: null,
    isLoading: false,
    error: null,
  });
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("useBuildStore", () => {
  it("deduplicates concurrent fetchProjectBuilds calls and caches until force=true", async () => {
    let callCount = 0;
    const build = makeBuild();

    globalThis.fetch = mock(async () => {
      callCount += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return new Response(
        JSON.stringify({
          success: true,
          data: { builds: [build] },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const [a, b] = await Promise.all([
      useBuildStore.getState().fetchProjectBuilds("tok_1", "proj_1"),
      useBuildStore.getState().fetchProjectBuilds("tok_1", "proj_1"),
    ]);

    expect(callCount).toBe(1);
    expect(a).toEqual([build]);
    expect(b).toEqual([build]);

    // Cached on subsequent call
    await useBuildStore.getState().fetchProjectBuilds("tok_1", "proj_1");
    expect(callCount).toBe(1);

    // Force refresh bypasses cache
    await useBuildStore.getState().fetchProjectBuilds("tok_1", "proj_1", true);
    expect(callCount).toBe(2);
  });

  it("deduplicates concurrent fetchBuildDetails calls and caches by buildId", async () => {
    let callCount = 0;
    const build = makeBuild({ id: "bld_99" });

    globalThis.fetch = mock(async () => {
      callCount += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return new Response(
        JSON.stringify({
          success: true,
          data: { build },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const [a, b] = await Promise.all([
      useBuildStore.getState().fetchBuildDetails("tok_1", "bld_99"),
      useBuildStore.getState().fetchBuildDetails("tok_1", "bld_99"),
    ]);

    expect(callCount).toBe(1);
    expect(a?.id).toBe("bld_99");
    expect(b?.id).toBe("bld_99");

    // Cached
    const cached = await useBuildStore.getState().fetchBuildDetails("tok_1", "bld_99");
    expect(callCount).toBe(1);
    expect(cached?.id).toBe("bld_99");

    // Force refresh
    await useBuildStore.getState().fetchBuildDetails("tok_1", "bld_99", true);
    expect(callCount).toBe(2);
  });

  it("isolates AbortSignal per caller and does not record error state on AbortError", async () => {
    const controller = new AbortController();

    globalThis.fetch = mock(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
      return new Response(
        JSON.stringify({
          success: true,
          data: { builds: [makeBuild({ id: "bld_shared" })] },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const pA = useBuildStore
      .getState()
      .fetchProjectBuilds("tok_1", "proj_1", true, controller.signal);
    const pB = useBuildStore.getState().fetchProjectBuilds("tok_1", "proj_1");

    controller.abort();
    const [buildsA, buildsB] = await Promise.all([pA, pB]);

    expect(buildsA).toEqual([]);
    expect(buildsB.map((b) => b.id)).toEqual(["bld_shared"]);
    expect(useBuildStore.getState().error).toBeNull();
  });

  it("sets error state from ApiClientError on failed fetchProjectBuilds", async () => {
    globalThis.fetch = mock(async () => {
      return new Response(
        JSON.stringify({
          success: false,
          error: { code: "FORBIDDEN", message: "Access denied to builds" },
        }),
        { status: 403, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    await useBuildStore.getState().fetchProjectBuilds("tok_1", "proj_1", true);

    expect(useBuildStore.getState().error).toBe("Access denied to builds");
  });

  it("reset clears state and cached project build timestamps", async () => {
    let callCount = 0;
    globalThis.fetch = mock(async () => {
      callCount += 1;
      return new Response(
        JSON.stringify({
          success: true,
          data: { builds: [makeBuild({ id: `bld_${callCount}` })] },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    await useBuildStore.getState().fetchProjectBuilds("tok_1", "proj_1");
    expect(callCount).toBe(1);
    expect(useBuildStore.getState().builds).toHaveLength(1);

    useBuildStore.getState().reset();
    expect(useBuildStore.getState().builds).toEqual([]);
    expect(useBuildStore.getState().activeBuild).toBeNull();
    expect(useBuildStore.getState().loadedProjectKey).toBeNull();

    // Next fetch must hit the network because caches were cleared
    await useBuildStore.getState().fetchProjectBuilds("tok_1", "proj_1");
    expect(callCount).toBe(2);
  });
});
