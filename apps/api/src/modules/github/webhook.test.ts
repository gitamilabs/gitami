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

  it("handles pull_request.closed merged webhook by creating QUEUED incremental job", async () => {
    const insertedJobs: Array<Record<string, unknown>> = [];
    const db = createMockWebhookDb({
      insertedJobs,
      selectQueue: [[{ projectId: "proj-999" }]],
    });

    const fetchAIService: FetchAIServiceFn = async () =>
      new Response("", {
        status: 200,
        headers: { "Content-Type": "application/x-ndjson" },
      });

    const service = new WebhookService({
      db,
      fetchAIService,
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

  it("skips AI-fix pull requests and triggers evaluation for standard PRs", async () => {
    const evaluatedIds: string[] = [];
    const insertedPRs: Array<Record<string, unknown>> = [];
    const db = createMockWebhookDb({ insertedPRs });

    const service = new WebhookService({
      db,
      getIngestedRepoNames: async () => new Set(["owner/repo"]),
      isRepoIngested: () => true,
      evaluatePRWithAIService: async (prId) => {
        evaluatedIds.push(prId);
        return null;
      },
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
    expect(evaluatedIds).toEqual([]);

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
    expect(evaluatedIds).toEqual(["record-created-1"]);
  });
});
