import { afterEach, describe, expect, it } from "bun:test";
import {
  aiApi,
  authApi,
  buildsApi,
  githubApi,
  prApi,
  projectsApi,
  teamsApi,
} from "./index";

const originalFetch = globalThis.fetch;

type CapturedRequest = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: unknown;
};

function mockSuccessFetch<T>(data: T): CapturedRequest[] {
  const captured: CapturedRequest[] = [];

  globalThis.fetch = (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = typeof input === "string" ? input : input.toString();
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const body =
      typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;

    captured.push({
      url,
      method: init?.method ?? "GET",
      headers,
      body,
    });

    return new Response(JSON.stringify({ success: true, data }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as unknown as typeof fetch;

  return captured;
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("domain API clients", () => {
  it("authApi builds login URL, fetches /auth/me, and posts /auth/logout", async () => {
    expect(authApi.getLoginUrl()).toMatch(/\/api\/v1\/auth\/github$/);

    const captured = mockSuccessFetch({
      user: {
        id: "u1",
        githubId: "gh1",
        username: "octocat",
        avatarUrl: "https://example.com/a.png",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      },
    });

    const me = await authApi.getMe("tok-auth");
    expect(me.user.username).toBe("octocat");
    expect(captured[0]?.url).toMatch(/\/auth\/me$/);
    expect(captured[0]?.method).toBe("GET");
    expect(captured[0]?.headers["Authorization"]).toBe("Bearer tok-auth");

    mockSuccessFetch(null);
    const logoutRes = await authApi.logout("tok-auth");
    expect(logoutRes).toBeNull();
  });

  it("teamsApi encodes teamSlug and memberId and unwraps team responses", async () => {
    const captured = mockSuccessFetch({
      teams: [{ id: "t1", name: "Core", slug: "core", createdAt: "", updatedAt: "" }],
    });

    const teamsRes = await teamsApi.getTeams("tok-team");
    expect(teamsRes.teams).toHaveLength(1);
    expect(captured[0]?.url).toMatch(/\/teams$/);
    expect(captured[0]?.method).toBe("GET");

    const memberCaptured = mockSuccessFetch({
      member: {
        id: "m1",
        organizationId: "t1",
        userId: "u2",
        role: "MEMBER",
        createdAt: "",
        user: { id: "u2", username: "dev", email: null, avatarUrl: "" },
      },
    });

    await teamsApi.updateTeamMemberRole("tok-team", "my team", "mem/1", "OWNER");
    expect(memberCaptured[0]?.url).toMatch(/\/teams\/my%20team\/members\/mem%2F1$/);
    expect(memberCaptured[0]?.method).toBe("PATCH");
    expect(memberCaptured[0]?.body).toEqual({ role: "OWNER" });
  });

  it("projectsApi encodes query parameters for getGraph and unwraps GraphData", async () => {
    const captured = mockSuccessFetch({
      status: "READY",
      nodes: [],
      edges: [],
    });

    const graph = await projectsApi.getGraph(
      "tok-proj",
      "proj slug",
      "repo-1",
      "feat/v2",
      250,
    );

    expect(graph.status).toBe("READY");
    expect(captured[0]?.method).toBe("GET");
    expect(captured[0]?.url).toContain("/projects/proj%20slug/graph?");
    expect(captured[0]?.url).toContain("repoId=repo-1");
    expect(captured[0]?.url).toContain("branch=feat%2Fv2");
    expect(captured[0]?.url).toContain("maxNodes=250");
  });

  it("buildsApi targets /builds/:buildId endpoints with expected HTTP methods", async () => {
    const captured = mockSuccessFetch({
      build: {
        id: "b1",
        projectId: "p1",
        repositoryId: "r1",
        type: "FULL",
        targetCommitSha: "abc",
        branch: "main",
        status: "CANCELLED",
        progress: 50,
        stage: "INDEXING",
        createdAt: "",
      },
    });

    const res = await buildsApi.cancelBuild("tok-build", "build/1");
    expect(res.build.status).toBe("CANCELLED");
    expect(captured[0]?.url).toMatch(/\/builds\/build%2F1\/cancel$/);
    expect(captured[0]?.method).toBe("POST");
    expect(captured[0]?.headers["Authorization"]).toBe("Bearer tok-build");
  });

  it("githubApi encodes install-url and repository directory query params", async () => {
    const captured = mockSuccessFetch({ installUrl: "https://github.com/apps/gitami" });

    const installRes = await githubApi.getInstallUrl("tok-gh", "acme", "web app");
    expect(installRes.installUrl).toBe("https://github.com/apps/gitami");
    expect(captured[0]?.url).toContain("/github/install-url?");
    expect(captured[0]?.url).toContain("teamSlug=acme");
    expect(captured[0]?.url).toContain("projectSlug=web+app");

    const dirCaptured = mockSuccessFetch({ directories: ["apps/web", "apps/api"] });
    const dirs = await githubApi.getRepositoryDirectories("tok-gh", "repo/1", "feat/ui");
    expect(dirs.directories).toEqual(["apps/web", "apps/api"]);
    expect(dirCaptured[0]?.url).toMatch(
      /\/github\/repositories\/repo%2F1\/directories\?branch=feat%2Fui$/,
    );
  });

  it("prApi uses POST /prs/sync and encodes listPullRequests query params", async () => {
    const listCaptured = mockSuccessFetch({ pullRequests: [] });
    await prApi.listPullRequests("acme/repo", "tok-pr", "proj-1");
    expect(listCaptured[0]?.method).toBe("GET");
    expect(listCaptured[0]?.url).toContain("/prs?");
    expect(listCaptured[0]?.url).toContain("repoFullName=acme%2Frepo");
    expect(listCaptured[0]?.url).toContain("projectId=proj-1");
    expect(listCaptured[0]?.headers["Authorization"]).toBe("Bearer tok-pr");

    const syncCaptured = mockSuccessFetch({ pullRequests: [] });
    await prApi.syncPullRequests("tok-pr", "acme/repo");
    expect(syncCaptured[0]?.method).toBe("POST");
    expect(syncCaptured[0]?.url).toMatch(/\/prs\/sync\?repoFullName=acme%2Frepo$/);
    expect(syncCaptured[0]?.headers["Authorization"]).toBe("Bearer tok-pr");
  });

  it("aiApi routes intelligence endpoints through /intelligence/* with Bearer auth", async () => {
    const captured = mockSuccessFetch({
      status: "ok",
      repo_id: "acme/repo",
      report_markdown: "# Architecture",
    });

    const report = await aiApi.getGraphReport("acme/repo", "feat/graph", "tok-ai");
    expect(report.report_markdown).toBe("# Architecture");
    expect(captured[0]?.method).toBe("GET");
    expect(captured[0]?.url).toMatch(
      /\/intelligence\/graph-report\/acme%2Frepo\?branch=feat%2Fgraph$/,
    );
    expect(captured[0]?.headers["Authorization"]).toBe("Bearer tok-ai");

    const promptCaptured = mockSuccessFetch({
      status: "updated",
      prompt: {
        key: "pr review",
        title: "PR Review",
        description: "",
        prompt: "custom",
        default_prompt: "default",
        is_customized: true,
      },
    });
    await aiApi.updatePrompt("pr review", "custom", "tok-ai");
    expect(promptCaptured[0]?.method).toBe("PUT");
    expect(promptCaptured[0]?.url).toMatch(/\/intelligence\/prompts\/pr%20review$/);
    expect(promptCaptured[0]?.body).toEqual({ text: "custom" });
  });

  it("covers mutations, ingest, PR fix/issue updates, and streamChat", async () => {
    const projCaptured = mockSuccessFetch({
      build: {
        id: "b2",
        projectId: "p1",
        repositoryId: "r1",
        type: "FULL",
        targetCommitSha: "def",
        branch: "main",
        status: "QUEUED",
        progress: 0,
        stage: "QUEUED",
        createdAt: "",
      },
    });
    const started = await projectsApi.startBuild("tok-p", "p1", "r1", "main");
    expect(started.build.id).toBe("b2");
    expect(projCaptured[0]?.method).toBe("POST");
    expect(projCaptured[0]?.url).toMatch(/\/projects\/p1\/builds$/);

    const buildDelCaptured = mockSuccessFetch(null);
    expect(await buildsApi.deleteBuild("tok-b", "b2")).toBeNull();
    expect(buildDelCaptured[0]?.method).toBe("DELETE");
    expect(buildDelCaptured[0]?.url).toMatch(/\/builds\/b2$/);

    const ghCaptured = mockSuccessFetch({ count: 1, repositories: [] });
    const synced = await githubApi.syncRepositories("tok-gh");
    expect(synced.count).toBe(1);
    expect(ghCaptured[0]?.method).toBe("POST");
    expect(ghCaptured[0]?.url).toMatch(/\/github\/repositories\/sync$/);

    const prFixCaptured = mockSuccessFetch({ fixPrUrl: "https://github.com/a/b/pull/2" });
    const fixed = await prApi.fixSelectedIssues("pr-1", ["i1", "i2"], "tok-pr");
    expect(fixed.fixPrUrl).toBe("https://github.com/a/b/pull/2");
    expect(prFixCaptured[0]?.method).toBe("POST");
    expect(prFixCaptured[0]?.body).toEqual({ issueIds: ["i1", "i2"] });

    const prLinkCaptured = mockSuccessFetch({ status: "ok" });
    await prApi.ingestLink("tok-pr", { repoFullName: "acme/repo" });
    expect(prLinkCaptured[0]?.method).toBe("POST");
    expect(prLinkCaptured[0]?.url).toMatch(/\/prs\/ingest-link$/);

    // streamChat via SSE
    const encoder = new TextEncoder();
    globalThis.fetch = (async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              encoder.encode('data: {"type":"answer_delta","delta":"hi"}\n\n'),
            );
            controller.close();
          },
        }),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      )) as unknown as typeof fetch;

    const events: string[] = [];
    let completed = false;
    await aiApi.streamChat(
      { repo_id: "acme/repo", message: "hello" },
      (ev) => {
        if (ev.type === "answer_delta") events.push(ev.delta);
      },
      (err) => {
        throw err;
      },
      () => {
        completed = true;
      },
      undefined,
      "tok-ai",
    );
    expect(events).toEqual(["hi"]);
    expect(completed).toBe(true);
  });
});
