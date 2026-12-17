import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { useRepoStore } from "./repoStore";
import type { ConnectedRepository, GitHubInstallation } from "../lib/types";

const originalFetch = globalThis.fetch;

function makeRepo(overrides: Partial<ConnectedRepository> = {}): ConnectedRepository {
  return {
    id: "repo_1",
    installationId: "inst_1",
    userId: "usr_1",
    githubRepoId: "gh_1",
    name: "gitami",
    fullName: "acme/gitami",
    isPrivate: false,
    htmlUrl: "https://github.com/acme/gitami",
    defaultBranch: "main",
    isActive: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeInstallation(overrides: Partial<GitHubInstallation> = {}): GitHubInstallation {
  return {
    id: "inst_1",
    userId: "usr_1",
    installationId: "12345",
    accountLogin: "acme",
    accountType: "Organization",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

beforeEach(() => {
  useRepoStore.setState({
    connectedRepos: [],
    installations: [],
    indexedRepos: [],
    connectedReposLoaded: false,
    indexedReposLoaded: false,
    vectorCount: 0,
    graphRepos: [],
    isLoading: false,
    error: null,
  });
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("useRepoStore", () => {
  it("deduplicates concurrent fetchConnectedRepos calls and supports force refresh", async () => {
    let callCount = 0;
    const repo = makeRepo();

    globalThis.fetch = mock(async () => {
      callCount += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return new Response(
        JSON.stringify({
          success: true,
          data: { repositories: [repo] },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    await Promise.all([
      useRepoStore.getState().fetchConnectedRepos("tok_1"),
      useRepoStore.getState().fetchConnectedRepos("tok_1"),
    ]);

    expect(callCount).toBe(1);
    expect(useRepoStore.getState().connectedRepos).toEqual([repo]);
    expect(useRepoStore.getState().connectedReposLoaded).toBe(true);

    // Subsequent call uses cache
    await useRepoStore.getState().fetchConnectedRepos("tok_1");
    expect(callCount).toBe(1);

    // Force refresh bypasses cache
    await useRepoStore.getState().fetchConnectedRepos("tok_1", true);
    expect(callCount).toBe(2);
  });

  it("deduplicates concurrent fetchInstallations and fetchIndexedRepos calls", async () => {
    let instCalls = 0;
    let indexedCalls = 0;
    const inst = makeInstallation();

    globalThis.fetch = mock(async (url) => {
      const urlStr = String(url);
      await new Promise((resolve) => setTimeout(resolve, 10));
      if (urlStr.includes("/github/installations")) {
        instCalls += 1;
        return new Response(
          JSON.stringify({ success: true, data: { installations: [inst] } }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      indexedCalls += 1;
      return new Response(
        JSON.stringify({
          success: true,
          data: { repos: ["acme/gitami"], vector_count: 42 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    await Promise.all([
      useRepoStore.getState().fetchInstallations("tok_1"),
      useRepoStore.getState().fetchInstallations("tok_1"),
      useRepoStore.getState().fetchIndexedRepos("tok_1"),
      useRepoStore.getState().fetchIndexedRepos("tok_1"),
    ]);

    expect(instCalls).toBe(1);
    expect(indexedCalls).toBe(1);
    expect(useRepoStore.getState().installations).toEqual([inst]);
    expect(useRepoStore.getState().indexedRepos).toEqual(["acme/gitami"]);
    expect(useRepoStore.getState().vectorCount).toBe(42);
  });

  it("isolates AbortSignal per caller without cancelling shared fetch or marking loaded when aborted", async () => {
    const controller = new AbortController();

    globalThis.fetch = mock(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
      return new Response(
        JSON.stringify({
          success: true,
          data: { repos: ["acme/gitami"], vector_count: 10 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    controller.abort();
    await useRepoStore.getState().fetchIndexedRepos("tok_1", true, controller.signal);
    expect(useRepoStore.getState().indexedReposLoaded).toBe(false);
    expect(useRepoStore.getState().error).toBeNull();
  });

  it("records ApiClientError message in error state on failed fetchConnectedRepos", async () => {
    globalThis.fetch = mock(async () => {
      return new Response(
        JSON.stringify({
          success: false,
          error: { code: "GITHUB_ERROR", message: "GitHub API unavailable" },
        }),
        { status: 502, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    await useRepoStore.getState().fetchConnectedRepos("tok_1", true);

    expect(useRepoStore.getState().isLoading).toBe(false);
    expect(useRepoStore.getState().error).toBe("GitHub API unavailable");
  });
});
