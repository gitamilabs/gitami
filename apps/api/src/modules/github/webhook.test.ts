import { describe, expect, it } from "bun:test";
import type {
  FetchAIServiceFn,
  GitHubDatabase,
} from "@/modules/github/github.types";
import { WebhookService } from "@/modules/github/webhook.service";

function createMockWebhookDb(options: {
  updateCalls?: Array<Record<string, unknown>>;
  insertedJobs?: Array<Record<string, unknown>>;
  insertedPRs?: Array<Record<string, unknown>>;
  selectQueue?: unknown[][];
} = {}): GitHubDatabase {
  const updateCalls = options.updateCalls ?? [];
  const insertedJobs = options.insertedJobs ?? [];
  const insertedPRs = options.insertedPRs ?? [];
  const selectQueue = [...(options.selectQueue ?? [])];

  return {
    update: () => ({
      set: (vals: Record<string, unknown>) => ({
        where: () => {
          updateCalls.push(vals);
          return Promise.resolve();
        },
      }),
    }),
    select: () => {
      const result = selectQueue.shift() ?? [];
      const chain = {
        from: () => chain,
        where: () => chain,
        limit: () => Promise.resolve(result),
      };
      return chain;
    },
    insert: () => ({
      values: (vals: Record<string, unknown>) => {
        const target = "prNumber" in vals ? insertedPRs : insertedJobs;
        target.push(vals);
        return {
          onConflictDoUpdate: () => ({
            returning: () => Promise.resolve([{ id: "record-created-1", ...vals }]),
          }),
          returning: () => Promise.resolve([{ id: "job-created-1", ...vals }]),
        };
      },
    }),
    delete: () => ({
      where: () => Promise.resolve(),
    }),
  } as unknown as GitHubDatabase;
}

describe("Webhook Incremental Ingestion & Task Persistence", () => {
  it("consumes NDJSON stream and transitions task record to COMPLETED", async () => {
    const updateCalls: Array<Record<string, unknown>> = [];
    const db = createMockWebhookDb({ updateCalls });

    const ndjsonChunks = [
      JSON.stringify({ stage: "DIFF", status: "RUNNING", stats: { files_discovered: 2 } }) + "\n",
      JSON.stringify({ stage: "AST_ANALYSIS", status: "RUNNING", stats: { files_parsed: 2 } }) + "\n",
      JSON.stringify({ stage: "GRAPH_SYNC", status: "RUNNING", stats: { entities_created: 4 } }) + "\n",
      JSON.stringify({ stage: "COMPLETED", status: "COMPLETED", stats: { entities_created: 4 } }) + "\n",
    ];

    const stream = new ReadableStream({
      start(controller) {
        for (const chunk of ndjsonChunks) {
          controller.enqueue(new TextEncoder().encode(chunk));
        }
        controller.close();
      },
    });

    const fetchAIService: FetchAIServiceFn = async () =>
      new Response(stream, {
        status: 200,
        headers: { "Content-Type": "application/x-ndjson" },
      });

    const service = new WebhookService({ db, fetchAIService });

    await service.triggerTrackedIncrementalReindex({
      jobId: "job-123",
      repoId: "owner/repo",
      baseSha: "sha1",
      headSha: "sha2",
      branch: "main",
      projectId: "proj-1",
      accessToken: "token-abc",
    });

    expect(updateCalls.length).toBeGreaterThanOrEqual(4);
    const lastUpdate = updateCalls[updateCalls.length - 1]!;
    expect(lastUpdate.stage).toBe("COMPLETED");
    expect(lastUpdate.status).toBe("COMPLETED");
    expect((lastUpdate.stats as { entities_created: number }).entities_created).toBe(4);
  });

  it("handles unexpected stream disconnection and marks task as FAILED", async () => {
    const updateCalls: Array<Record<string, unknown>> = [];
    const db = createMockWebhookDb({ updateCalls });

    const ndjsonChunks = [
      JSON.stringify({ stage: "DIFF", status: "RUNNING" }) + "\n",
    ];

    const stream = new ReadableStream({
      start(controller) {
        for (const chunk of ndjsonChunks) {
          controller.enqueue(new TextEncoder().encode(chunk));
        }
        controller.close();
      },
    });

    const fetchAIService: FetchAIServiceFn = async () =>
      new Response(stream, {
        status: 200,
        headers: { "Content-Type": "application/x-ndjson" },
      });

    const service = new WebhookService({ db, fetchAIService });

    await service.triggerTrackedIncrementalReindex({
      jobId: "job-456",
      repoId: "owner/repo",
      baseSha: "sha1",
      headSha: "sha2",
      branch: "main",
      projectId: "proj-1",
    });

    const lastUpdate = updateCalls[updateCalls.length - 1]!;
    expect(lastUpdate.status).toBe("FAILED");
    expect(String(lastUpdate.error)).toContain("disconnected unexpectedly");
  });

  it("handles pull_request.closed merged webhook by creating QUEUED incremental job and enqueueing INDEX_INCREMENTAL", async () => {
    const insertedJobs: Array<Record<string, unknown>> = [];
    const enqueuedJobs: Array<{ type: string; payload: unknown }> = [];
    const db = createMockWebhookDb({
      insertedJobs,
      selectQueue: [[{ projectId: "proj-999", rootDirectory: "packages/core" }]],
    });

    const service = new WebhookService({
      db,
      jobsService: {
        enqueue: async (type, payload) => {
          enqueuedJobs.push({ type, payload });
          return { id: "bg-inc-1" } as never;
        },
      },
      getIngestedRepoNames: async () => new Set(["owner/repo"]),
      isRepoIngested: () => true,
      getInstallationTokenForRepo: async () => "mock-token",
    });

    const result = await service.handleEvent("pull_request", {
      action: "closed",
      pull_request: {
        number: 42,
        title: "Feature PR",
        merged: true,
        head: { sha: "headSha123" },
        base: { sha: "baseSha123", ref: "main" },
      },
      repository: {
        full_name: "owner/repo",
      },
    });

    expect(result.handled).toBe(true);
    expect(result.action).toBe("pr_closed_merged");
    expect(insertedJobs.length).toBe(1);
    expect(insertedJobs[0]!.type).toBe("INCREMENTAL");
    expect(insertedJobs[0]!.status).toBe("QUEUED");
    expect(insertedJobs[0]!.baseCommitSha).toBe("baseSha123");
    expect(insertedJobs[0]!.targetCommitSha).toBe("headSha123");
    expect(enqueuedJobs).toEqual([
      {
        type: "INDEX_INCREMENTAL",
        payload: {
          indexJobId: "job-created-1",
          repoId: "owner/repo",
          baseSha: "baseSha123",
          headSha: "headSha123",
          branch: "main",
          projectId: "proj-999",
          rootDirectory: "packages/core",
        },
      },
    ]);
  });

  it("runIndexIncrementalJob streams NDJSON stages, renews lease, and throws on HTTP error or stream disconnect", async () => {
    const updateCalls: Array<Record<string, unknown>> = [];
    const db = createMockWebhookDb({ updateCalls });

    const ndjsonChunks = [
      JSON.stringify({ stage: "DIFF", status: "RUNNING", stats: { files_discovered: 1 } }) + "\n",
      JSON.stringify({ stage: "COMPLETED", status: "COMPLETED", stats: { entities_created: 2 } }) + "\n",
    ];
    const stream = new ReadableStream({
      start(controller) {
        for (const chunk of ndjsonChunks) {
          controller.enqueue(new TextEncoder().encode(chunk));
        }
        controller.close();
      },
    });

    let capturedBody: Record<string, unknown> | null = null;
    const fetchAIService: FetchAIServiceFn = async (_path, init) => {
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "application/x-ndjson" },
      });
    };

    let renewCalls = 0;
    const service = new WebhookService({
      db,
      fetchAIService,
      getInstallationTokenForRepo: async () => "fresh-install-token",
    });

    await service.runIndexIncrementalJob(
      {
        indexJobId: "job-inc-1",
        repoId: "owner/repo",
        baseSha: "sha1",
        headSha: "sha2",
        branch: "main",
        projectId: "proj-1",
        rootDirectory: null,
      },
      {
        renewLease: async () => {
          renewCalls += 1;
          return true;
        },
        signal: new AbortController().signal,
      },
    );

    expect(renewCalls).toBe(2);
    expect(capturedBody).toMatchObject({
      repo_id: "owner/repo",
      access_token: "fresh-install-token",
    });
    const lastUpdate = updateCalls[updateCalls.length - 1]!;
    expect(lastUpdate.status).toBe("COMPLETED");

    // Verify failure throws so JobsWorker can retry
    const failingService = new WebhookService({
      db,
      fetchAIService: async () =>
        new Response(JSON.stringify({ detail: "Reindex failed" }), {
          status: 500,
          headers: { "Content-Type": "application/json" },
        }),
      getInstallationTokenForRepo: async () => "fresh-install-token",
    });

    await expect(
      failingService.runIndexIncrementalJob(
        {
          indexJobId: "job-inc-2",
          repoId: "owner/repo",
          baseSha: "sha1",
          headSha: "sha2",
          branch: "main",
          projectId: "proj-1",
        },
        {
          renewLease: async () => true,
          signal: new AbortController().signal,
        },
      ),
    ).rejects.toThrow("Reindex failed");

    const disconnectedStream = new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            JSON.stringify({ stage: "DIFF", status: "RUNNING" }) + "\n",
          ),
        );
        controller.close();
      },
    });
    const disconnectService = new WebhookService({
      db,
      fetchAIService: async () =>
        new Response(disconnectedStream, {
          status: 200,
          headers: { "Content-Type": "application/x-ndjson" },
        }),
      getInstallationTokenForRepo: async () => "fresh-install-token",
    });

    await expect(
      disconnectService.runIndexIncrementalJob(
        {
          indexJobId: "job-inc-3",
          repoId: "owner/repo",
          baseSha: "sha1",
          headSha: "sha2",
          branch: "main",
          projectId: "proj-1",
        },
        {
          renewLease: async () => true,
          signal: new AbortController().signal,
        },
      ),
    ).rejects.toThrow("Reindex stream disconnected unexpectedly");
  });

  it("verifies HMAC-SHA256 webhook signatures and rejects invalid ones", async () => {
    const secret = "test-webhook-secret-1234567890";
    const service = new WebhookService({ webhookSecret: secret });
    const rawBody = JSON.stringify({ action: "opened", number: 1 });

    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sigBuf = await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(rawBody),
    );
    const validSig =
      "sha256=" +
      Array.from(new Uint8Array(sigBuf))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");

    expect(await service.verifySignature(rawBody, validSig)).toBe(true);
    expect(await service.verifySignature(rawBody, "sha256=deadbeef")).toBe(false);
    expect(await service.verifySignature(rawBody, "")).toBe(false);
  });

  it("skips AI-fix pull requests and enqueues PR_REVIEW for standard PRs", async () => {
    const enqueuedJobs: Array<{ type: string; payload: unknown }> = [];
    const insertedPRs: Array<Record<string, unknown>> = [];
    const db = createMockWebhookDb({ insertedPRs });

    const service = new WebhookService({
      db,
      jobsService: {
        enqueue: async (type, payload) => {
          enqueuedJobs.push({ type, payload });
          return { id: "bg-pr-1" } as never;
        },
      },
      getIngestedRepoNames: async () => new Set(["owner/repo"]),
      isRepoIngested: () => true,
    });

    const skipped = await service.handleEvent("pull_request", {
      action: "opened",
      pull_request: {
        number: 10,
        title: "[AI Fix] Resolve bug",
        head: { ref: "ai-fix/bug-10", sha: "sha-a" },
        base: { ref: "main", sha: "sha-b" },
      },
      repository: { full_name: "owner/repo" },
    });
    expect(skipped.action).toBe("pr_skipped_ai_fix");
    expect(enqueuedJobs).toEqual([]);

    const evaluated = await service.handleEvent("pull_request", {
      action: "opened",
      pull_request: {
        number: 11,
        title: "Add feature",
        head: { ref: "feat/new", sha: "sha-c" },
        base: { ref: "main", sha: "sha-b" },
      },
      repository: { full_name: "owner/repo" },
    });
    expect(evaluated.action).toBe("pr_opened_evaluating");
    expect(enqueuedJobs).toEqual([
      {
        type: "PR_REVIEW",
        payload: { prId: "record-created-1", headSha: "sha-c" },
      },
    ]);
  });

  it("prefers merge_commit_sha over head.sha on merged pull_request.closed and falls back safely", async () => {
    const insertedJobs: Array<Record<string, unknown>> = [];
    const enqueuedJobs: Array<{ type: string; payload: unknown }> = [];
    const db = createMockWebhookDb({
      insertedJobs,
      selectQueue: [
        [{ projectId: "proj-1", rootDirectory: null }],
        [{ projectId: "proj-1", rootDirectory: null }],
      ],
    });

    const service = new WebhookService({
      db,
      jobsService: {
        enqueue: async (type, payload) => {
          enqueuedJobs.push({ type, payload });
          return { id: "bg-inc-merge" } as never;
        },
      },
      getIngestedRepoNames: async () => new Set(["owner/repo"]),
      isRepoIngested: () => true,
    });

    await service.handleEvent("pull_request", {
      action: "closed",
      pull_request: {
        number: 50,
        title: "Merged PR with merge_commit_sha",
        merged: true,
        merge_commit_sha: "mergeSha999",
        head: { sha: "featureHeadSha111" },
        base: { sha: "baseSha000", ref: "main" },
      },
      repository: { full_name: "owner/repo" },
    });

    await service.handleEvent("pull_request", {
      action: "closed",
      pull_request: {
        number: 51,
        title: "Merged PR without merge_commit_sha",
        merged: true,
        head: { sha: "fallbackHeadSha222" },
        base: { sha: "baseSha000", ref: "main" },
      },
      repository: { full_name: "owner/repo" },
    });

    expect(insertedJobs[0]!.targetCommitSha).toBe("mergeSha999");
    expect((enqueuedJobs[0]!.payload as { headSha: string }).headSha).toBe("mergeSha999");
    expect(insertedJobs[1]!.targetCommitSha).toBe("fallbackHeadSha222");
    expect((enqueuedJobs[1]!.payload as { headSha: string }).headSha).toBe("fallbackHeadSha222");
  });

  it("rejects tampered same-length signatures cleanly via constant-time comparison", async () => {
    const secret = "test-webhook-secret-1234567890";
    const service = new WebhookService({ webhookSecret: secret });
    const rawBody = JSON.stringify({ action: "opened", number: 2 });

    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sigBuf = await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(rawBody),
    );
    const validHex = Array.from(new Uint8Array(sigBuf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    const tamperedHex =
      (validHex[0] === "0" ? "1" : "0") + validHex.slice(1);

    expect(await service.verifySignature(rawBody, `sha256=${validHex}`)).toBe(true);
    expect(await service.verifySignature(rawBody, `sha256=${tamperedHex}`)).toBe(false);
    expect(await service.verifySignature(rawBody, `sha256=${validHex}00`)).toBe(false);
  });

  it("skips installation.created without inserting nil UUID when sender is unmapped", async () => {
    const insertedJobs: Array<Record<string, unknown>> = [];
    const db = createMockWebhookDb({ insertedJobs });

    const service = new WebhookService({
      db,
      getUserByGithubId: async () => undefined,
    });

    const result = await service.handleEvent("installation", {
      action: "created",
      installation: {
        id: 12345,
        account: { login: "unknown-org", id: 99 },
        target_type: "Organization",
      },
      sender: { id: 77777 },
      repositories: [
        { id: 1, name: "repo", full_name: "unknown-org/repo", private: true },
      ],
    });

    expect(result).toEqual({
      handled: false,
      action: "installation_unmapped_sender",
    });
    expect(insertedJobs).toHaveLength(0);
  });

  it("deduplicates PR_REVIEW enqueue on synchronize when pending/running job exists for (prId, headSha)", async () => {
    const enqueuedJobs: Array<{ type: string; payload: unknown }> = [];
    const db = createMockWebhookDb({
      selectQueue: [
        [{ id: "existing-bg-job-1" }],
        [],
      ],
    });

    const service = new WebhookService({
      db,
      jobsService: {
        enqueue: async (type, payload) => {
          enqueuedJobs.push({ type, payload });
          return { id: "bg-pr-sync-2" } as never;
        },
      },
      getIngestedRepoNames: async () => new Set(["owner/repo"]),
      isRepoIngested: () => true,
    });

    const deduped = await service.handleEvent("pull_request", {
      action: "synchronize",
      pull_request: {
        number: 12,
        title: "Sync PR",
        head: { ref: "feat/sync", sha: "sha-dup" },
        base: { ref: "main", sha: "sha-base" },
      },
      repository: { full_name: "owner/repo" },
    });

    expect(deduped).toEqual({
      handled: true,
      action: "pr_synchronize_deduped",
    });
    expect(enqueuedJobs).toHaveLength(0);

    const fresh = await service.handleEvent("pull_request", {
      action: "synchronize",
      pull_request: {
        number: 12,
        title: "Sync PR",
        head: { ref: "feat/sync", sha: "sha-new" },
        base: { ref: "main", sha: "sha-base" },
      },
      repository: { full_name: "owner/repo" },
    });

    expect(fresh).toEqual({
      handled: true,
      action: "pr_synchronize_evaluating",
    });
    expect(enqueuedJobs).toEqual([
      {
        type: "PR_REVIEW",
        payload: { prId: "record-created-1", headSha: "sha-new" },
      },
    ]);
  });
});
