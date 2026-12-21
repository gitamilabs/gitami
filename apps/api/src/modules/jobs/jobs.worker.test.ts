import { describe, expect, it } from "bun:test";
import { PgDialect } from "drizzle-orm/pg-core";
import { streamIndexJobNdjson } from "@/modules/jobs/index-stream";
import {
  JobsWorker,
  attachWorkerLifecycle,
  jobsWorker as sharedJobsWorker,
} from "@/modules/jobs/jobs.worker";
import type {
  JobsWorkerQueue,
  JobsWorkerTimers,
  TypedBackgroundJob,
} from "@/modules/jobs/jobs.types";

interface FakeTimerEntry {
  id: number;
  kind: "interval" | "timeout";
  fn: () => void;
  ms: number;
  nextRunAt: number;
  cleared: boolean;
}

function createFakeTimers() {
  let nowMs = 0;
  let nextId = 1;
  const entries = new Map<number, FakeTimerEntry>();

  const schedule = (kind: "interval" | "timeout", fn: () => void, ms: number) => {
    const id = nextId++;
    entries.set(id, {
      id,
      kind,
      fn,
      ms,
      nextRunAt: nowMs + ms,
      cleared: false,
    });
    return id;
  };

  const clear = (id: unknown) => {
    const entry = entries.get(Number(id));
    if (entry) {
      entry.cleared = true;
      entries.delete(entry.id);
    }
  };

  const timers: JobsWorkerTimers = {
    setInterval: (fn, ms) => schedule("interval", fn, ms),
    clearInterval: clear,
    setTimeout: (fn, ms) => schedule("timeout", fn, ms),
    clearTimeout: clear,
  };

  async function advanceBy(ms: number): Promise<void> {
    const target = nowMs + ms;
    while (true) {
      let earliest: FakeTimerEntry | null = null;
      for (const entry of entries.values()) {
        if (entry.cleared) continue;
        if (entry.nextRunAt <= target) {
          if (!earliest || entry.nextRunAt < earliest.nextRunAt) {
            earliest = entry;
          }
        }
      }
      if (!earliest) break;

      nowMs = earliest.nextRunAt;
      if (earliest.kind === "timeout") {
        entries.delete(earliest.id);
      } else {
        earliest.nextRunAt = nowMs + earliest.ms;
      }
      earliest.fn();
      for (let i = 0; i < 5; i++) {
        await Promise.resolve();
      }
    }
    nowMs = target;
  }

  return {
    timers,
    advanceBy,
    activeCount: () => entries.size,
  };
}

function makeJob(
  overrides: Partial<TypedBackgroundJob<"INDEX_FULL">> = {},
): TypedBackgroundJob<"INDEX_FULL"> {
  const now = new Date("2026-12-17T00:00:00.000Z");
  return {
    id: "job-1",
    type: "INDEX_FULL",
    payload: {
      indexJobId: "idx-1",
      connectedRepoId: "repo-1",
      branch: "main",
    },
    status: "RUNNING",
    attempts: 1,
    maxAttempts: 3,
    runAfter: now,
    lockedBy: "worker-test",
    leaseExpiresAt: new Date(now.getTime() + 60_000),
    lastError: null,
    createdAt: now,
    startedAt: now,
    completedAt: null,
    ...overrides,
  };
}

function createFakeQueue(queued: TypedBackgroundJob[] = []) {
  const calls = {
    claimNextJob: [] as Array<{ workerId: string; leaseMs: number }>,
    renewLease: [] as Array<{ jobId: string; workerId: string; leaseMs: number }>,
    completeJob: [] as Array<{ jobId: string; workerId: string }>,
    failJob: [] as Array<{ jobId: string; workerId: string; errorMessage: string }>,
    releaseLease: [] as Array<{ jobId: string; workerId: string }>,
  };

  const queue: JobsWorkerQueue = {
    async claimNextJob(workerId, leaseMs) {
      calls.claimNextJob.push({ workerId, leaseMs });
      return queued.shift() ?? null;
    },
    async renewLease(jobId, workerId, leaseMs) {
      calls.renewLease.push({ jobId, workerId, leaseMs });
      return true;
    },
    async completeJob(jobId, workerId) {
      calls.completeJob.push({ jobId, workerId });
      return null;
    },
    async failJob(jobId, workerId, errorMessage) {
      calls.failJob.push({ jobId, workerId, errorMessage });
      return null;
    },
    async releaseLease(jobId, workerId) {
      calls.releaseLease.push({ jobId, workerId });
      return true;
    },
  };

  return { queue, calls };
}

const silentLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
};

describe("JobsWorker", () => {
  describe("processOnce", () => {
    it("returns false when no job is available", async () => {
      const { queue, calls } = createFakeQueue([]);
      const { timers } = createFakeTimers();
      const worker = new JobsWorker({
        jobsService: queue,
        workerId: "w-1",
        leaseMs: 30_000,
        timers,
        logger: silentLogger,
      });

      const processed = await worker.processOnce();

      expect(processed).toBe(false);
      expect(calls.claimNextJob).toEqual([{ workerId: "w-1", leaseMs: 30_000 }]);
    });

    it("dispatches a claimed job to its registered typed handler and marks it complete", async () => {
      const job = makeJob({ id: "job-42" });
      const { queue, calls } = createFakeQueue([job]);
      const { timers } = createFakeTimers();
      const worker = new JobsWorker({
        jobsService: queue,
        workerId: "w-1",
        leaseMs: 30_000,
        timers,
        logger: silentLogger,
      });

      const handledIds: string[] = [];
      worker.register("INDEX_FULL", async (claimed) => {
        handledIds.push(claimed.id);
      });

      const processed = await worker.processOnce();

      expect(processed).toBe(true);
      expect(handledIds).toEqual(["job-42"]);
      expect(calls.completeJob).toEqual([{ jobId: "job-42", workerId: "w-1" }]);
      expect(calls.failJob).toEqual([]);
    });

    it("fails the job when no handler is registered for its type", async () => {
      const job = makeJob({ id: "job-unhandled", type: "INDEX_FULL" });
      const { queue, calls } = createFakeQueue([job]);
      const { timers } = createFakeTimers();
      const worker = new JobsWorker({
        jobsService: queue,
        workerId: "w-1",
        leaseMs: 30_000,
        timers,
        logger: silentLogger,
      });

      const processed = await worker.processOnce();

      expect(processed).toBe(true);
      expect(calls.failJob).toEqual([
        {
          jobId: "job-unhandled",
          workerId: "w-1",
          errorMessage: "No handler registered for job type INDEX_FULL",
        },
      ]);
      expect(calls.completeJob).toEqual([]);
    });

    it("periodically renews the lease via heartbeat while handler runs and clears timer on completion", async () => {
      const job = makeJob({ id: "job-hb" });
      const { queue, calls } = createFakeQueue([job]);
      const fakeTimers = createFakeTimers();
      const worker = new JobsWorker({
        jobsService: queue,
        workerId: "w-1",
        leaseMs: 30_000,
        heartbeatIntervalMs: 10_000,
        timers: fakeTimers.timers,
        logger: silentLogger,
      });

      let resolveHandler!: () => void;
      const handlerGate = new Promise<void>((resolve) => {
        resolveHandler = resolve;
      });

      worker.register("INDEX_FULL", async () => {
        await handlerGate;
      });

      const runPromise = worker.processOnce();
      await Promise.resolve();
      await Promise.resolve();

      await fakeTimers.advanceBy(25_000);
      expect(calls.renewLease).toEqual([
        { jobId: "job-hb", workerId: "w-1", leaseMs: 30_000 },
        { jobId: "job-hb", workerId: "w-1", leaseMs: 30_000 },
      ]);

      resolveHandler();
      await runPromise;

      expect(fakeTimers.activeCount()).toBe(0);
      expect(calls.completeJob).toEqual([{ jobId: "job-hb", workerId: "w-1" }]);
    });

    it("calls failJob with diagnostic error message when handler throws and clears heartbeat timer", async () => {
      const job = makeJob({ id: "job-err" });
      const { queue, calls } = createFakeQueue([job]);
      const fakeTimers = createFakeTimers();
      const worker = new JobsWorker({
        jobsService: queue,
        workerId: "w-1",
        leaseMs: 30_000,
        heartbeatIntervalMs: 10_000,
        timers: fakeTimers.timers,
        logger: silentLogger,
      });

      worker.register("INDEX_FULL", async () => {
        throw new Error("AI service 503 unavailable");
      });

      const processed = await worker.processOnce();

      expect(processed).toBe(true);
      expect(fakeTimers.activeCount()).toBe(0);
      expect(calls.completeJob).toEqual([]);
      expect(calls.failJob).toEqual([
        {
          jobId: "job-err",
          workerId: "w-1",
          errorMessage: "AI service 503 unavailable",
        },
      ]);
    });
  });

  describe("start and stop", () => {
    it("polls on pollIntervalMs and stops claiming new jobs after stop()", async () => {
      const { queue, calls } = createFakeQueue([]);
      const fakeTimers = createFakeTimers();
      const worker = new JobsWorker({
        jobsService: queue,
        workerId: "w-1",
        pollIntervalMs: 1_000,
        timers: fakeTimers.timers,
        logger: silentLogger,
      });

      worker.start();
      await fakeTimers.advanceBy(3_500);
      expect(calls.claimNextJob.length).toBe(3);

      await worker.stop();
      expect(fakeTimers.activeCount()).toBe(0);

      await fakeTimers.advanceBy(5_000);
      expect(calls.claimNextJob.length).toBe(3);
    });

    it("awaits in-flight handlers finishing within shutdownGraceMs without releasing leases", async () => {
      const job = makeJob({ id: "job-grace" });
      const { queue, calls } = createFakeQueue([job]);
      const fakeTimers = createFakeTimers();
      const worker = new JobsWorker({
        jobsService: queue,
        workerId: "w-1",
        pollIntervalMs: 1_000,
        leaseMs: 30_000,
        heartbeatIntervalMs: 10_000,
        shutdownGraceMs: 5_000,
        timers: fakeTimers.timers,
        logger: silentLogger,
      });

      let resolveHandler!: () => void;
      const handlerGate = new Promise<void>((resolve) => {
        resolveHandler = resolve;
      });

      worker.register("INDEX_FULL", async () => {
        await handlerGate;
      });

      worker.start();
      await fakeTimers.advanceBy(1_000);
      expect(calls.claimNextJob.length).toBe(1);

      let stopped = false;
      const stopPromise = worker.stop().then(() => {
        stopped = true;
      });

      await fakeTimers.advanceBy(2_000);
      expect(stopped).toBe(false);

      resolveHandler();
      await stopPromise;

      expect(stopped).toBe(true);
      expect(calls.completeJob).toEqual([{ jobId: "job-grace", workerId: "w-1" }]);
      expect(calls.releaseLease).toEqual([]);
      expect(fakeTimers.activeCount()).toBe(0);
    });

    it("releases uncompleted leases when shutdownGraceMs expires", async () => {
      const job = makeJob({ id: "job-stuck" });
      const { queue, calls } = createFakeQueue([job]);
      const fakeTimers = createFakeTimers();
      const worker = new JobsWorker({
        jobsService: queue,
        workerId: "w-1",
        pollIntervalMs: 1_000,
        leaseMs: 30_000,
        heartbeatIntervalMs: 10_000,
        shutdownGraceMs: 5_000,
        timers: fakeTimers.timers,
        logger: silentLogger,
      });

      let aborted = false;
      worker.register("INDEX_FULL", async (_job, ctx) => {
        ctx.signal.addEventListener("abort", () => {
          aborted = true;
        });
        await new Promise(() => {});
      });

      worker.start();
      await fakeTimers.advanceBy(1_000);
      expect(calls.claimNextJob.length).toBe(1);

      const stopPromise = worker.stop();
      await fakeTimers.advanceBy(5_000);
      await stopPromise;

      expect(aborted).toBe(true);
      expect(calls.releaseLease).toEqual([{ jobId: "job-stuck", workerId: "w-1" }]);
    });

    it("releases a newly claimed lease without starting the handler if stop() is called during claimNextJob", async () => {
      const job = makeJob({ id: "job-race" });
      const { queue, calls } = createFakeQueue([]);
      let resolveClaim!: (j: TypedBackgroundJob<"INDEX_FULL"> | null) => void;
      queue.claimNextJob = async (workerId, leaseMs) => {
        calls.claimNextJob.push({ workerId, leaseMs });
        return new Promise((resolve) => {
          resolveClaim = resolve;
        });
      };

      const fakeTimers = createFakeTimers();
      const worker = new JobsWorker({
        jobsService: queue,
        workerId: "w-1",
        pollIntervalMs: 1_000,
        shutdownGraceMs: 5_000,
        timers: fakeTimers.timers,
        logger: silentLogger,
      });

      let handlerCalled = false;
      worker.register("INDEX_FULL", async () => {
        handlerCalled = true;
      });

      worker.start();
      await fakeTimers.advanceBy(1_000);
      expect(calls.claimNextJob.length).toBe(1);

      let stopped = false;
      const stopPromise = worker.stop().then(() => {
        stopped = true;
      });
      await Promise.resolve();
      expect(stopped).toBe(false);

      resolveClaim(job);
      await stopPromise;

      expect(stopped).toBe(true);
      expect(handlerCalled).toBe(false);
      expect(calls.releaseLease).toEqual([{ jobId: "job-race", workerId: "w-1" }]);
    });
  });

  describe("attachWorkerLifecycle", () => {
    it("skips starting worker in test environment", () => {
      let started = false;
      const listeners = new Map<string, () => void>();

      attachWorkerLifecycle(
        {
          start: () => {
            started = true;
          },
          stop: async () => {},
        },
        {
          nodeEnv: "test",
          onSignal: (sig, fn) => listeners.set(sig, fn),
          exit: () => {},
          logger: silentLogger,
        },
      );

      expect(started).toBe(false);
      expect(listeners.size).toBe(0);
    });

    it("starts worker in non-test environments and hooks SIGTERM/SIGINT for graceful shutdown", async () => {
      let started = false;
      let stoppedCount = 0;
      const exitCodes: number[] = [];
      const listeners = new Map<string, () => void>();

      attachWorkerLifecycle(
        {
          start: () => {
            started = true;
          },
          stop: async () => {
            stoppedCount += 1;
          },
        },
        {
          nodeEnv: "development",
          onSignal: (sig, fn) => listeners.set(sig, fn),
          exit: (code) => exitCodes.push(code),
          logger: silentLogger,
        },
      );

      expect(started).toBe(true);
      expect(listeners.has("SIGTERM")).toBe(true);
      expect(listeners.has("SIGINT")).toBe(true);

      listeners.get("SIGTERM")?.();
      listeners.get("SIGINT")?.();
      await Promise.resolve();
      await Promise.resolve();

      expect(stoppedCount).toBe(1);
      expect(exitCodes).toEqual([0]);
    });
  });

  describe("cancellation and concurrency", () => {
    it("abortByIndexJobId aborts only the matching in-flight job and skips complete/fail transitions", async () => {
      const jobA = makeJob({
        id: "bg-a",
        payload: { indexJobId: "idx-cancel-me", connectedRepoId: "r-1", branch: "main" },
      });
      const jobB = makeJob({
        id: "bg-b",
        payload: { indexJobId: "idx-keep-me", connectedRepoId: "r-2", branch: "main" },
      });
      const { queue, calls } = createFakeQueue([jobA, jobB]);
      const fakeTimers = createFakeTimers();
      const worker = new JobsWorker({
        jobsService: queue,
        workerId: "w-1",
        pollIntervalMs: 1_000,
        concurrency: 2,
        timers: fakeTimers.timers,
        logger: silentLogger,
      });

      let abortedA = false;
      let abortedB = false;
      let resolveB!: () => void;

      worker.register("INDEX_FULL", async (job, ctx) => {
        if (job.id === "bg-a") {
          await new Promise<void>((resolve) => {
            ctx.signal.addEventListener("abort", () => {
              abortedA = true;
              resolve();
            });
          });
          return;
        }
        ctx.signal.addEventListener("abort", () => {
          abortedB = true;
        });
        await new Promise<void>((resolve) => {
          resolveB = resolve;
        });
      });

      worker.start();
      await fakeTimers.advanceBy(1_000);

      expect(worker.abortByIndexJobId("idx-missing", "cancelled")).toBe(false);
      expect(worker.abortByIndexJobId("idx-cancel-me", "Build cancelled by user")).toBe(true);
      await Promise.resolve();
      await Promise.resolve();

      expect(abortedA).toBe(true);
      expect(abortedB).toBe(false);
      expect(calls.completeJob).toEqual([]);
      expect(calls.failJob).toEqual([]);

      resolveB();
      await worker.stop();
      expect(calls.completeJob).toEqual([{ jobId: "bg-b", workerId: "w-1" }]);
    });

    it("runs concurrent jobs up to configured concurrency so a long build does not block PR_REVIEW", async () => {
      const longBuild = makeJob({ id: "job-long", type: "INDEX_FULL" });
      const prJob: TypedBackgroundJob<"PR_REVIEW"> = {
        ...makeJob({ id: "job-pr" }),
        type: "PR_REVIEW",
        payload: { prId: "pr-99" },
      };
      const { queue, calls } = createFakeQueue([longBuild, prJob]);
      const fakeTimers = createFakeTimers();
      const worker = new JobsWorker({
        jobsService: queue,
        workerId: "w-1",
        pollIntervalMs: 1_000,
        concurrency: 2,
        timers: fakeTimers.timers,
        logger: silentLogger,
      });

      const order: string[] = [];
      let releaseLongBuild!: () => void;
      worker.register("INDEX_FULL", async () => {
        order.push("build:start");
        await new Promise<void>((resolve) => {
          releaseLongBuild = resolve;
        });
        order.push("build:end");
      });
      worker.register("PR_REVIEW", async () => {
        order.push("pr:start");
        order.push("pr:end");
      });

      worker.start();
      await fakeTimers.advanceBy(1_000);

      expect(order).toEqual(["build:start", "pr:start", "pr:end"]);
      expect(calls.completeJob).toEqual([{ jobId: "job-pr", workerId: "w-1" }]);

      releaseLongBuild();
      await worker.stop();
      expect(order).toEqual(["build:start", "pr:start", "pr:end", "build:end"]);
      expect(calls.completeJob).toEqual([
        { jobId: "job-pr", workerId: "w-1" },
        { jobId: "job-long", workerId: "w-1" },
      ]);
      expect(sharedJobsWorker.getConcurrency()).toBe(2);
    });

    it("streamIndexJobNdjson guards updates against overwriting CANCELLED/FAILED rows and stops on abort", async () => {
      const capturedWhereSql: string[] = [];
      const dialect = new PgDialect();
      const mockDb = {
        update: () => ({
          set: () => ({
            where: (cond: unknown) => {
              capturedWhereSql.push(dialect.sqlToQuery(cond as never).sql);
              return Promise.resolve();
            },
          }),
        }),
      };

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              JSON.stringify({ stage: "DISCOVERY", status: "RUNNING" }) + "\n",
            ),
          );
          controller.enqueue(
            new TextEncoder().encode(
              JSON.stringify({ stage: "COMPLETED", status: "COMPLETED" }) + "\n",
            ),
          );
          controller.close();
        },
      });

      await streamIndexJobNdjson({
        db: mockDb as never,
        indexJobId: "idx-guard-1",
        body: stream,
        disconnectMessage: "disconnected",
      });

      expect(capturedWhereSql.length).toBeGreaterThanOrEqual(2);
      for (const sqlText of capturedWhereSql) {
        expect(sqlText.toLowerCase()).toContain("not in");
      }

      const abortController = new AbortController();
      abortController.abort(new DOMException("Cancelled", "AbortError"));
      const abortStream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              JSON.stringify({ stage: "DISCOVERY", status: "RUNNING" }) + "\n",
            ),
          );
        },
      });

      const beforeCount = capturedWhereSql.length;
      await expect(
        streamIndexJobNdjson({
          db: mockDb as never,
          indexJobId: "idx-abort-1",
          body: abortStream,
          disconnectMessage: "disconnected",
          ctx: { signal: abortController.signal },
        }),
      ).rejects.toThrow();
      expect(capturedWhereSql.length).toBe(beforeCount);
    });

    it("streamIndexJobNdjson flushes trailing line without newline and persists repository_index_states", async () => {
      const inserted: Array<Record<string, unknown>> = [];
      const updated: Array<Record<string, unknown>> = [];
      const selectQueue: unknown[][] = [
        [], // no existing row -> insert DEGRADED_VECTOR
        [{ id: "state-1" }], // existing row -> update READY
        [{ id: "state-1" }], // existing row -> update FAILED
      ];

      const mockDb = {
        select: () => {
          const rows = selectQueue.shift() ?? [];
          const chain = {
            from: () => chain,
            where: () => chain,
            limit: () => Promise.resolve(rows),
          };
          return chain;
        },
        insert: () => ({
          values: (vals: Record<string, unknown>) => {
            inserted.push(vals);
            return Promise.resolve();
          },
        }),
        update: () => ({
          set: (vals: Record<string, unknown>) => ({
            where: () => {
              updated.push(vals);
              return Promise.resolve();
            },
          }),
        }),
      };

      const makeStream = (payload: string) =>
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(payload));
            controller.close();
          },
        });

      const repoCtx = {
        repositoryId: "acme/core",
        branch: "main",
        commitSha: "sha-123",
        projectId: "proj-1",
      };

      // Trailing line without final \n and DEGRADED_VECTOR status
      await streamIndexJobNdjson({
        db: mockDb as never,
        indexJobId: "idx-degraded",
        body: makeStream(
          JSON.stringify({
            stage: "DEGRADED_VECTOR",
            status: "COMPLETED",
            stats: { symbols_parsed: 10 },
          }),
        ),
        disconnectMessage: "disconnected",
        repository: repoCtx,
      });

      expect(inserted).toHaveLength(1);
      expect(inserted[0]).toMatchObject({
        repositoryId: "acme/core",
        branch: "main",
        indexedCommitSha: "sha-123",
        status: "DEGRADED_VECTOR",
        stats: { symbols_parsed: 10 },
      });

      // Existing row updated to READY on COMPLETED
      await streamIndexJobNdjson({
        db: mockDb as never,
        indexJobId: "idx-ready",
        body: makeStream(
          JSON.stringify({
            stage: "COMPLETED",
            status: "COMPLETED",
            stats: { symbols_parsed: 12 },
          }),
        ),
        disconnectMessage: "disconnected",
        repository: repoCtx,
      });

      // Existing row updated to FAILED on FAILED
      await streamIndexJobNdjson({
        db: mockDb as never,
        indexJobId: "idx-failed",
        body: makeStream(
          JSON.stringify({
            stage: "FAILED",
            status: "FAILED",
            error: "boom",
          }),
        ),
        disconnectMessage: "disconnected",
        repository: repoCtx,
      });

      const stateUpdates = updated.filter((u) => "indexedCommitSha" in u);
      expect(stateUpdates).toHaveLength(2);
      expect(stateUpdates[0]).toMatchObject({
        indexedCommitSha: "sha-123",
        status: "READY",
        stats: { symbols_parsed: 12 },
      });
      expect(stateUpdates[1]).toMatchObject({
        indexedCommitSha: "sha-123",
        status: "FAILED",
      });
    });
  });
});
