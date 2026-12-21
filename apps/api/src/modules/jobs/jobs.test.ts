import { describe, expect, it } from "bun:test";
import type { SQL } from "drizzle-orm";
import { indexJobs, type BackgroundJob } from "@/db/schema";
import { JobsService } from "@/modules/jobs/jobs.service";
import type { JobsDatabase } from "@/modules/jobs/jobs.types";

function extractSqlInfo(query: SQL): { text: string; params: unknown[] } {
  const chunks: string[] = [];
  const params: unknown[] = [];

  for (const chunk of query.queryChunks) {
    if (
      typeof chunk === "object" &&
      chunk !== null &&
      "value" in chunk &&
      Array.isArray((chunk as { value: unknown }).value)
    ) {
      chunks.push((chunk as { value: string[] }).value.join(""));
    } else if (
      typeof chunk === "object" &&
      chunk !== null &&
      "value" in chunk
    ) {
      params.push((chunk as { value: unknown }).value);
      chunks.push(`$${params.length}`);
    } else {
      params.push(chunk);
      chunks.push(`$${params.length}`);
    }
  }

  return { text: chunks.join(""), params };
}

function extractWhereParams(expr: unknown): unknown[] {
  if (!expr || typeof expr !== "object") return [];
  const obj = expr as { queryChunks?: unknown[]; value?: unknown };
  if (Array.isArray(obj.queryChunks)) {
    const out: unknown[] = [];
    for (const chunk of obj.queryChunks) {
      if (chunk && typeof chunk === "object") {
        const c = chunk as {
          queryChunks?: unknown[];
          value?: unknown;
          encoder?: unknown;
        };
        if (Array.isArray(c.queryChunks)) {
          out.push(...extractWhereParams(c));
        } else if ("value" in c && !Array.isArray(c.value)) {
          out.push(c.value);
        }
      }
    }
    return out;
  }
  return [];
}

function matchOwnedRunning(
  jobs: BackgroundJob[],
  whereExpr: unknown,
): BackgroundJob[] {
  const [id, status, lockedBy] = extractWhereParams(whereExpr);
  return jobs.filter(
    (j) => j.id === id && j.status === status && j.lockedBy === lockedBy,
  );
}

/**
 * Minimal in-memory fake JobsDatabase for testing JobsService through its public seams.
 */
function createFakeJobsDb(initialJobs: BackgroundJob[] = []): {
  db: JobsDatabase;
  jobs: BackgroundJob[];
  executedSql: string[];
  indexJobUpdates: Array<{ values: Record<string, unknown>; indexJobId: string }>;
} {
  const jobs: BackgroundJob[] = [...initialJobs];
  const executedSql: string[] = [];
  const indexJobUpdates: Array<{
    values: Record<string, unknown>;
    indexJobId: string;
  }> = [];
  let seq = 1;

  const db = {
    insert: () => ({
      values: (vals: Record<string, unknown>) => ({
        returning: async () => {
          const now = new Date();
          const row: BackgroundJob = {
            id: (vals.id as string | undefined) ?? `job-${seq++}`,
            type: vals.type as string,
            payload: vals.payload as Record<string, unknown>,
            status: (vals.status as string | undefined) ?? "QUEUED",
            attempts: (vals.attempts as number | undefined) ?? 0,
            maxAttempts: (vals.maxAttempts as number | undefined) ?? 3,
            runAfter: (vals.runAfter as Date | undefined) ?? now,
            lockedBy: (vals.lockedBy as string | null | undefined) ?? null,
            leaseExpiresAt:
              (vals.leaseExpiresAt as Date | null | undefined) ?? null,
            lastError: (vals.lastError as string | null | undefined) ?? null,
            createdAt: (vals.createdAt as Date | undefined) ?? now,
            startedAt: (vals.startedAt as Date | null | undefined) ?? null,
            completedAt: (vals.completedAt as Date | null | undefined) ?? null,
          };
          jobs.push(row);
          return [row];
        },
      }),
    }),
    select: () => ({
      from: () => ({
        where: (whereExpr: unknown) => ({
          limit: async (n: number) =>
            matchOwnedRunning(jobs, whereExpr).slice(0, n),
        }),
      }),
    }),
    update: (table: unknown) => ({
      set: (updates: Partial<BackgroundJob> & Record<string, unknown>) => ({
        where: (whereExpr: unknown) => {
          const executeUpdate = async () => {
            if (table === indexJobs) {
              const [indexJobId] = extractWhereParams(whereExpr);
              indexJobUpdates.push({
                values: updates as Record<string, unknown>,
                indexJobId: String(indexJobId ?? ""),
              });
              return [{ id: indexJobId }];
            }
            const matched = matchOwnedRunning(jobs, whereExpr);
            for (const job of matched) {
              Object.assign(job, updates);
            }
            return matched;
          };
          const promise = executeUpdate();
          return {
            returning: () => promise,
            then: promise.then.bind(promise),
            catch: promise.catch.bind(promise),
          };
        },
      }),
    }),
    execute: async (query: SQL) => {
      const { text, params } = extractSqlInfo(query);
      executedSql.push(text);

      const toIsoDate = (value: unknown): Date => {
        expect(typeof value).toBe("string");
        return new Date(value as string);
      };

      // Fail expired RUNNING jobs that exhausted maxAttempts
      if (text.includes("SET status = 'FAILED'") && text.includes("FOR UPDATE SKIP LOCKED")) {
        const now = toIsoDate(params[0]);
        const now2 = toIsoDate(params[1]);
        const failedRows: Array<{
          type: string;
          payload: Record<string, unknown>;
          last_error: string | null;
        }> = [];
        for (const job of jobs) {
          if (
            job.status === "RUNNING" &&
            job.leaseExpiresAt !== null &&
            job.leaseExpiresAt.getTime() < now2.getTime() &&
            job.attempts >= job.maxAttempts
          ) {
            job.status = "FAILED";
            job.lockedBy = null;
            job.leaseExpiresAt = null;
            job.completedAt = now;
            job.lastError =
              job.lastError ?? "Lease expired after reaching maximum attempts";
            failedRows.push({
              type: job.type,
              payload: job.payload,
              last_error: job.lastError,
            });
          }
        }
        return failedRows;
      }

      // Atomic claim via FOR UPDATE SKIP LOCKED
      if (text.includes("WITH candidate AS") && text.includes("FOR UPDATE SKIP LOCKED")) {
        const now = toIsoDate(params[0]);
        const workerId = params[2] as string;
        const leaseExpiresAt = toIsoDate(params[3]);

        const eligible = jobs
          .filter((job) => {
            if (job.attempts >= job.maxAttempts) return false;
            if (job.status === "QUEUED") {
              return job.runAfter.getTime() <= now.getTime();
            }
            if (job.status === "RUNNING") {
              return (
                job.leaseExpiresAt !== null &&
                job.leaseExpiresAt.getTime() < now.getTime()
              );
            }
            return false;
          })
          .sort((a, b) => {
            const runDiff = a.runAfter.getTime() - b.runAfter.getTime();
            if (runDiff !== 0) return runDiff;
            return a.createdAt.getTime() - b.createdAt.getTime();
          });

        const candidate = eligible[0];
        if (!candidate) return [];

        candidate.status = "RUNNING";
        candidate.lockedBy = workerId;
        candidate.leaseExpiresAt = leaseExpiresAt;
        candidate.attempts += 1;
        candidate.startedAt = candidate.startedAt ?? now;
        return [candidate];
      }

      return [];
    },
  } as unknown as JobsDatabase;

  return { db, jobs, executedSql, indexJobUpdates };
}

describe("JobsService", () => {
  describe("enqueue", () => {
    it("persists a QUEUED job with default maxAttempts and runAfter", async () => {
      const fixedNow = new Date("2026-12-17T10:00:00.000Z");
      const { db } = createFakeJobsDb();
      const service = new JobsService({ db, now: () => fixedNow });

      const job = await service.enqueue("PR_REVIEW", { prId: "pr-123" });

      expect(job.id).toBeDefined();
      expect(job.type).toBe("PR_REVIEW");
      expect(job.payload).toEqual({ prId: "pr-123" });
      expect(job.status).toBe("QUEUED");
      expect(job.attempts).toBe(0);
      expect(job.maxAttempts).toBe(3);
      expect(job.runAfter).toEqual(fixedNow);
      expect(job.lockedBy).toBeNull();
      expect(job.leaseExpiresAt).toBeNull();
    });

    it("persists custom maxAttempts and runAfter when provided", async () => {
      const fixedNow = new Date("2026-12-17T10:00:00.000Z");
      const runAfter = new Date("2026-12-17T10:05:00.000Z");
      const { db } = createFakeJobsDb();
      const service = new JobsService({ db, now: () => fixedNow });

      const job = await service.enqueue(
        "INDEX_FULL",
        {
          indexJobId: "idx-1",
          connectedRepoId: "repo-1",
          branch: "main",
        },
        { maxAttempts: 5, runAfter },
      );

      expect(job.type).toBe("INDEX_FULL");
      expect(job.maxAttempts).toBe(5);
      expect(job.runAfter).toEqual(runAfter);
    });

    it("rejects invalid payload for the specified job type", async () => {
      const { db } = createFakeJobsDb();
      const service = new JobsService({ db });

      await expect(
        service.enqueue("PR_REVIEW", { prId: "" }),
      ).rejects.toThrow();
    });
  });

  describe("claimNextJob", () => {
    it("atomically claims a due QUEUED job using FOR UPDATE SKIP LOCKED", async () => {
      const now = new Date("2026-12-17T10:00:00.000Z");
      const { db, executedSql } = createFakeJobsDb();
      const service = new JobsService({ db, now: () => now });

      await service.enqueue("PR_REVIEW", { prId: "pr-future" }, {
        runAfter: new Date("2026-12-17T10:05:00.000Z"),
      });
      const due = await service.enqueue("PR_SYNC", { repoId: "repo-1" });

      const claimed = await service.claimNextJob("worker-1", 30_000);

      expect(claimed).not.toBeNull();
      expect(claimed?.id).toBe(due.id);
      expect(claimed?.status).toBe("RUNNING");
      expect(claimed?.lockedBy).toBe("worker-1");
      expect(claimed?.attempts).toBe(1);
      expect(claimed?.leaseExpiresAt).toEqual(
        new Date("2026-12-17T10:00:30.000Z"),
      );
      expect(claimed?.startedAt).toEqual(now);
      expect(
        executedSql.some((s) => s.includes("FOR UPDATE SKIP LOCKED")),
      ).toBe(true);
    });

    it("reclaims an expired RUNNING job whose attempts are below maxAttempts", async () => {
      const now = new Date("2026-12-17T10:02:00.000Z");
      const { db } = createFakeJobsDb([
        {
          id: "job-expired",
          type: "INDEX_FULL",
          payload: {
            indexJobId: "idx-1",
            connectedRepoId: "repo-1",
            branch: "main",
          },
          status: "RUNNING",
          attempts: 1,
          maxAttempts: 3,
          runAfter: new Date("2026-12-17T10:00:00.000Z"),
          lockedBy: "dead-worker",
          leaseExpiresAt: new Date("2026-12-17T10:01:00.000Z"),
          lastError: null,
          createdAt: new Date("2026-12-17T10:00:00.000Z"),
          startedAt: new Date("2026-12-17T10:00:00.000Z"),
          completedAt: null,
        },
      ]);
      const service = new JobsService({ db, now: () => now });

      const claimed = await service.claimNextJob("worker-2", 60_000);

      expect(claimed).not.toBeNull();
      expect(claimed?.id).toBe("job-expired");
      expect(claimed?.lockedBy).toBe("worker-2");
      expect(claimed?.attempts).toBe(2);
      expect(claimed?.leaseExpiresAt).toEqual(
        new Date("2026-12-17T10:03:00.000Z"),
      );
    });

    it("marks expired RUNNING jobs as FAILED if attempts already reached maxAttempts", async () => {
      const now = new Date("2026-12-17T10:05:00.000Z");
      const { db, jobs } = createFakeJobsDb([
        {
          id: "job-exhausted",
          type: "PR_REVIEW",
          payload: { prId: "pr-99" },
          status: "RUNNING",
          attempts: 3,
          maxAttempts: 3,
          runAfter: new Date("2026-12-17T10:00:00.000Z"),
          lockedBy: "crashed-worker",
          leaseExpiresAt: new Date("2026-12-17T10:01:00.000Z"),
          lastError: null,
          createdAt: new Date("2026-12-17T10:00:00.000Z"),
          startedAt: new Date("2026-12-17T10:00:00.000Z"),
          completedAt: null,
        },
      ]);
      const service = new JobsService({ db, now: () => now });

      const claimed = await service.claimNextJob("worker-2", 60_000);

      expect(claimed).toBeNull();
      expect(jobs[0]?.status).toBe("FAILED");
      expect(jobs[0]?.lockedBy).toBeNull();
      expect(jobs[0]?.completedAt).toEqual(now);
    });
  });

  describe("renewLease", () => {
    it("extends leaseExpiresAt when worker owns the RUNNING job", async () => {
      let currentTime = new Date("2026-12-17T10:00:00.000Z");
      const { db } = createFakeJobsDb();
      const service = new JobsService({ db, now: () => currentTime });

      const enqueued = await service.enqueue("PR_SYNC", { repoId: "repo-1" });
      await service.claimNextJob("worker-1", 30_000);

      currentTime = new Date("2026-12-17T10:00:20.000Z");
      const renewed = await service.renewLease(enqueued.id, "worker-1", 30_000);
      const wrongWorker = await service.renewLease(
        enqueued.id,
        "other-worker",
        30_000,
      );

      expect(renewed).toBe(true);
      expect(wrongWorker).toBe(false);
    });
  });

  describe("completeJob", () => {
    it("transitions a RUNNING job owned by workerId to COMPLETED", async () => {
      let currentTime = new Date("2026-12-17T10:00:00.000Z");
      const { db } = createFakeJobsDb();
      const service = new JobsService({ db, now: () => currentTime });

      const enqueued = await service.enqueue("PR_REVIEW", { prId: "pr-1" });
      await service.claimNextJob("worker-1", 30_000);

      currentTime = new Date("2026-12-17T10:00:10.000Z");
      const completed = await service.completeJob(enqueued.id, "worker-1");

      expect(completed).not.toBeNull();
      expect(completed?.status).toBe("COMPLETED");
      expect(completed?.lockedBy).toBeNull();
      expect(completed?.leaseExpiresAt).toBeNull();
      expect(completed?.completedAt).toEqual(currentTime);
    });
  });

  describe("failJob", () => {
    it("re-queues with exponential backoff when attempts < maxAttempts", async () => {
      let currentTime = new Date("2026-12-17T10:00:00.000Z");
      const { db } = createFakeJobsDb();
      const service = new JobsService({
        db,
        now: () => currentTime,
        baseBackoffMs: 5_000,
      });

      const enqueued = await service.enqueue(
        "INDEX_INCREMENTAL",
        {
          indexJobId: "idx-1",
          repoId: "org/repo",
          baseSha: "aaa",
          headSha: "bbb",
          branch: "main",
          projectId: "proj-1",
        },
        { maxAttempts: 3 },
      );

      // Attempt 1 -> fail -> 5s backoff
      await service.claimNextJob("worker-1", 30_000);
      currentTime = new Date("2026-12-17T10:00:01.000Z");
      const failedOnce = await service.failJob(
        enqueued.id,
        "worker-1",
        "AI timeout",
      );

      expect(failedOnce?.status).toBe("QUEUED");
      expect(failedOnce?.lastError).toBe("AI timeout");
      expect(failedOnce?.runAfter).toEqual(
        new Date("2026-12-17T10:00:06.000Z"),
      );

      // Attempt 2 -> fail -> 10s backoff
      currentTime = new Date("2026-12-17T10:00:06.000Z");
      await service.claimNextJob("worker-1", 30_000);
      currentTime = new Date("2026-12-17T10:00:07.000Z");
      const failedTwice = await service.failJob(
        enqueued.id,
        "worker-1",
        "AI still down",
      );

      expect(failedTwice?.status).toBe("QUEUED");
      expect(failedTwice?.runAfter).toEqual(
        new Date("2026-12-17T10:00:17.000Z"),
      );

      // Attempt 3 (exhausted) -> FAILED terminal state
      currentTime = new Date("2026-12-17T10:00:17.000Z");
      await service.claimNextJob("worker-1", 30_000);
      currentTime = new Date("2026-12-17T10:00:18.000Z");
      const exhausted = await service.failJob(
        enqueued.id,
        "worker-1",
        "Final failure",
      );

      expect(exhausted?.status).toBe("FAILED");
      expect(exhausted?.lastError).toBe("Final failure");
      expect(exhausted?.completedAt).toEqual(currentTime);
      expect(exhausted?.lockedBy).toBeNull();
    });

    it("marks linked index_jobs row FAILED only when an indexing job exhausts maxAttempts", async () => {
      let currentTime = new Date("2026-12-17T10:00:00.000Z");
      const { db, indexJobUpdates } = createFakeJobsDb();
      const service = new JobsService({
        db,
        now: () => currentTime,
        baseBackoffMs: 1_000,
      });

      const enqueued = await service.enqueue(
        "INDEX_FULL",
        {
          indexJobId: "idx-job-1",
          connectedRepoId: "repo-1",
          branch: "main",
        },
        { maxAttempts: 2 },
      );

      // Attempt 1 fails -> still retrying, index_jobs must NOT be marked FAILED yet
      await service.claimNextJob("worker-1", 30_000);
      currentTime = new Date("2026-12-17T10:00:01.000Z");
      await service.failJob(enqueued.id, "worker-1", "Transient AI 503");
      expect(indexJobUpdates).toHaveLength(0);

      // Attempt 2 fails -> exhausted -> linked index_jobs row marked FAILED
      currentTime = new Date("2026-12-17T10:00:02.000Z");
      await service.claimNextJob("worker-1", 30_000);
      currentTime = new Date("2026-12-17T10:00:03.000Z");
      await service.failJob(enqueued.id, "worker-1", "Final AI failure");

      expect(indexJobUpdates).toEqual([
        {
          indexJobId: "idx-job-1",
          values: {
            status: "FAILED",
            error: "Final AI failure",
            completedAt: currentTime,
          },
        },
      ]);
    });

    it("reconciles linked index_jobs row FAILED when claimNextJob fails an expired exhausted indexing job", async () => {
      const now = new Date("2026-12-17T10:05:00.000Z");
      const { db, indexJobUpdates } = createFakeJobsDb([
        {
          id: "job-expired-index",
          type: "INDEX_INCREMENTAL",
          payload: {
            indexJobId: "idx-inc-99",
            repoId: "owner/repo",
            baseSha: "sha1",
            headSha: "sha2",
            branch: "main",
            projectId: "proj-1",
          },
          status: "RUNNING",
          attempts: 3,
          maxAttempts: 3,
          runAfter: new Date("2026-12-17T10:00:00.000Z"),
          lockedBy: "dead-worker",
          leaseExpiresAt: new Date("2026-12-17T10:01:00.000Z"),
          lastError: null,
          createdAt: new Date("2026-12-17T10:00:00.000Z"),
          startedAt: new Date("2026-12-17T10:00:00.000Z"),
          completedAt: null,
        },
      ]);
      const service = new JobsService({ db, now: () => now });

      const claimed = await service.claimNextJob("worker-2", 60_000);
      expect(claimed).toBeNull();
      expect(indexJobUpdates).toEqual([
        {
          indexJobId: "idx-inc-99",
          values: {
            status: "FAILED",
            error: "Lease expired after reaching maximum attempts",
            completedAt: now,
          },
        },
      ]);
    });
  });

  describe("releaseLease", () => {
    it("releases a RUNNING job back to QUEUED without incrementing attempts", async () => {
      const now = new Date("2026-12-17T10:00:00.000Z");
      const { db, jobs } = createFakeJobsDb();
      const service = new JobsService({ db, now: () => now });

      const enqueued = await service.enqueue("PR_SYNC", { repoId: "repo-1" });
      await service.claimNextJob("worker-1", 30_000);

      const released = await service.releaseLease(enqueued.id, "worker-1");
      expect(released).toBe(true);
      expect(jobs[0]?.status).toBe("QUEUED");
      expect(jobs[0]?.lockedBy).toBeNull();
      expect(jobs[0]?.leaseExpiresAt).toBeNull();
      expect(jobs[0]?.attempts).toBe(1);
    });
  });
});
