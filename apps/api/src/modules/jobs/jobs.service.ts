import { and, eq, sql } from "drizzle-orm";
import { StatusCodes } from "http-status-codes";
import { db } from "@/db";
import { backgroundJobs, indexJobs, type BackgroundJob } from "@/db/schema";
import { jobPayloadSchemas } from "@/modules/jobs/jobs.schema";
import type {
  EnqueueJobOptions,
  JobPayloadMap,
  JobStatus,
  JobType,
  JobsDatabase,
  JobsServiceDeps,
  TypedBackgroundJob,
} from "@/modules/jobs/jobs.types";
import { AppError, ValidationError } from "@/utils/app-error";

const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_BASE_BACKOFF_MS = 5_000;

/**
 * Durable PostgreSQL-backed job queue service supporting atomic claiming,
 * lease renewal, exponential backoff retries, and terminal failure transitions.
 */
export class JobsService {
  private readonly db: JobsDatabase;
  private readonly now: () => Date;
  private readonly baseBackoffMs: number;

  constructor(deps: JobsServiceDeps = {}) {
    this.db = deps.db ?? db;
    this.now = deps.now ?? (() => new Date());
    this.baseBackoffMs = deps.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS;
  }

  /**
   * Validates and persists a new background job in QUEUED state.
   */
  async enqueue<T extends JobType>(
    type: T,
    payload: JobPayloadMap[T],
    options: EnqueueJobOptions = {},
  ): Promise<TypedBackgroundJob<T>> {
    const schema = jobPayloadSchemas[type];
    const parsed = schema.safeParse(payload);
    if (!parsed.success) {
      throw new ValidationError(`Invalid payload for job type ${type}`);
    }

    const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
      throw new ValidationError("maxAttempts must be a positive integer");
    }

    const runAfter = options.runAfter ?? this.now();

    const [created] = await this.db
      .insert(backgroundJobs)
      .values({
        type,
        payload: parsed.data as Record<string, unknown>,
        status: "QUEUED",
        attempts: 0,
        maxAttempts,
        runAfter,
      })
      .returning();

    if (!created) {
      throw new AppError("Failed to enqueue background job", {
        statusCode: StatusCodes.INTERNAL_SERVER_ERROR,
        code: "JOB_ENQUEUE_FAILED",
        isOperational: false,
      });
    }

    return toTypedJob<T>(created);
  }

  /**
   * Atomically claims the next due QUEUED job or expired RUNNING job using
   * FOR UPDATE SKIP LOCKED, first failing any expired RUNNING jobs that have
   * exhausted maxAttempts.
   */
  async claimNextJob(
    workerId: string,
    leaseMs: number,
  ): Promise<TypedBackgroundJob | null> {
    if (!workerId.trim()) {
      throw new ValidationError("workerId is required");
    }
    assertPositiveLeaseMs(leaseMs);

    const now = this.now();
    const nowIso = now.toISOString();
    const leaseExpiresAtIso = new Date(now.getTime() + leaseMs).toISOString();

    const expiredFailedResult = await this.db.execute(sql`
      UPDATE background_jobs
      SET status = 'FAILED',
          locked_by = NULL,
          lease_expires_at = NULL,
          completed_at = ${nowIso}::timestamptz,
          last_error = 'Lease expired after reaching maximum attempts'
      WHERE id IN (
        SELECT id
        FROM background_jobs
        WHERE status = 'RUNNING'
          AND lease_expires_at < ${nowIso}::timestamptz
          AND attempts >= max_attempts
        FOR UPDATE SKIP LOCKED
      )
      RETURNING type, payload, last_error
    `);

    for (const row of extractExecuteRows(expiredFailedResult)) {
      await this.reconcileExhaustedIndexJob(
        String(row.type),
        row.payload,
        String(
          row.lastError ??
            row.last_error ??
            "Lease expired after reaching maximum attempts",
        ),
        now,
      );
    }

    const result = await this.db.execute(sql`
      WITH candidate AS (
        SELECT id
        FROM background_jobs
        WHERE (
          (status = 'QUEUED' AND run_after <= ${nowIso}::timestamptz)
          OR (status = 'RUNNING' AND lease_expires_at < ${nowIso}::timestamptz)
        )
        AND attempts < max_attempts
        ORDER BY run_after ASC, created_at ASC
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      UPDATE background_jobs AS j
      SET status = 'RUNNING',
          locked_by = ${workerId},
          lease_expires_at = ${leaseExpiresAtIso}::timestamptz,
          attempts = j.attempts + 1,
          started_at = COALESCE(j.started_at, ${nowIso}::timestamptz)
      FROM candidate
      WHERE j.id = candidate.id
      RETURNING j.*
    `);

    const rows = extractExecuteRows(result);
    const claimed = rows[0];
    if (!claimed) {
      return null;
    }

    return toTypedJob(mapRawRowToBackgroundJob(claimed));
  }

  /**
   * Extends the lease expiration for a RUNNING job currently owned by workerId.
   */
  async renewLease(
    jobId: string,
    workerId: string,
    leaseMs: number,
  ): Promise<boolean> {
    assertPositiveLeaseMs(leaseMs);

    const leaseExpiresAt = new Date(this.now().getTime() + leaseMs);
    const rows = await this.db
      .update(backgroundJobs)
      .set({ leaseExpiresAt })
      .where(ownedRunningCondition(jobId, workerId))
      .returning({ id: backgroundJobs.id });

    return rows.length > 0;
  }

  /**
   * Marks a RUNNING job owned by workerId as COMPLETED.
   */
  async completeJob(
    jobId: string,
    workerId: string,
  ): Promise<TypedBackgroundJob | null> {
    const now = this.now();
    const [updated] = await this.db
      .update(backgroundJobs)
      .set({
        status: "COMPLETED",
        lockedBy: null,
        leaseExpiresAt: null,
        completedAt: now,
      })
      .where(ownedRunningCondition(jobId, workerId))
      .returning();

    return updated ? toTypedJob(updated) : null;
  }

  /**
   * Records a failure for a RUNNING job owned by workerId. Re-queues with
   * exponential backoff while attempts < maxAttempts, or transitions to FAILED
   * once attempts >= maxAttempts.
   */
  async failJob(
    jobId: string,
    workerId: string,
    errorMessage: string,
  ): Promise<TypedBackgroundJob | null> {
    const [existing] = await this.db
      .select()
      .from(backgroundJobs)
      .where(ownedRunningCondition(jobId, workerId))
      .limit(1);

    if (!existing) {
      return null;
    }

    const now = this.now();
    const isExhausted = existing.attempts >= existing.maxAttempts;
    const delayMs =
      this.baseBackoffMs * Math.pow(2, Math.max(0, existing.attempts - 1));
    const nextRunAfter = new Date(now.getTime() + delayMs);

    const [updated] = await this.db
      .update(backgroundJobs)
      .set(
        isExhausted
          ? {
              status: "FAILED",
              lockedBy: null,
              leaseExpiresAt: null,
              lastError: errorMessage,
              completedAt: now,
            }
          : {
              status: "QUEUED",
              lockedBy: null,
              leaseExpiresAt: null,
              lastError: errorMessage,
              runAfter: nextRunAfter,
            },
      )
      .where(ownedRunningCondition(jobId, workerId))
      .returning();

    if (isExhausted && updated) {
      await this.reconcileExhaustedIndexJob(
        updated.type,
        updated.payload,
        errorMessage,
        now,
      );
    }

    return updated ? toTypedJob(updated) : null;
  }

  private async reconcileExhaustedIndexJob(
    type: string,
    payload: unknown,
    errorMessage: string,
    completedAt: Date,
  ): Promise<void> {
    if (type !== "INDEX_FULL" && type !== "INDEX_INCREMENTAL") {
      return;
    }
    const indexJobId =
      typeof payload === "object" &&
      payload !== null &&
      "indexJobId" in payload &&
      typeof (payload as { indexJobId?: unknown }).indexJobId === "string"
        ? (payload as { indexJobId: string }).indexJobId
        : null;
    if (!indexJobId) {
      return;
    }

    await this.db
      .update(indexJobs)
      .set({
        status: "FAILED",
        error: errorMessage,
        completedAt,
      })
      .where(eq(indexJobs.id, indexJobId));
  }

  /**
   * Releases an active lease back to QUEUED without incrementing attempts or
   * recording an error (used during graceful worker shutdown).
   */
  async releaseLease(jobId: string, workerId: string): Promise<boolean> {
    const rows = await this.db
      .update(backgroundJobs)
      .set({
        status: "QUEUED",
        lockedBy: null,
        leaseExpiresAt: null,
      })
      .where(ownedRunningCondition(jobId, workerId))
      .returning({ id: backgroundJobs.id });

    return rows.length > 0;
  }
}

function assertPositiveLeaseMs(leaseMs: number): void {
  if (!Number.isFinite(leaseMs) || leaseMs <= 0) {
    throw new ValidationError("leaseMs must be a positive number");
  }
}

function ownedRunningCondition(jobId: string, workerId: string) {
  return and(
    eq(backgroundJobs.id, jobId),
    eq(backgroundJobs.status, "RUNNING"),
    eq(backgroundJobs.lockedBy, workerId),
  );
}

function extractExecuteRows(result: unknown): Record<string, unknown>[] {
  if (Array.isArray(result)) {
    return result as Record<string, unknown>[];
  }
  if (
    typeof result === "object" &&
    result !== null &&
    "rows" in result &&
    Array.isArray((result as { rows: unknown }).rows)
  ) {
    return (result as { rows: Record<string, unknown>[] }).rows;
  }
  return [];
}

function toDateOrNull(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  return value instanceof Date ? value : new Date(String(value));
}

function mapRawRowToBackgroundJob(row: Record<string, unknown>): BackgroundJob {
  const runAfterRaw = row.runAfter ?? row.run_after;
  const createdAtRaw = row.createdAt ?? row.created_at;

  return {
    id: String(row.id),
    type: String(row.type),
    payload: (row.payload ?? {}) as Record<string, unknown>,
    status: String(row.status),
    attempts: Number(row.attempts ?? 0),
    maxAttempts: Number(row.maxAttempts ?? row.max_attempts ?? 3),
    runAfter:
      runAfterRaw instanceof Date ? runAfterRaw : new Date(String(runAfterRaw)),
    lockedBy: (row.lockedBy ?? row.locked_by ?? null) as string | null,
    leaseExpiresAt: toDateOrNull(row.leaseExpiresAt ?? row.lease_expires_at),
    lastError: (row.lastError ?? row.last_error ?? null) as string | null,
    createdAt:
      createdAtRaw instanceof Date
        ? createdAtRaw
        : new Date(String(createdAtRaw)),
    startedAt: toDateOrNull(row.startedAt ?? row.started_at),
    completedAt: toDateOrNull(row.completedAt ?? row.completed_at),
  };
}

function toTypedJob<T extends JobType = JobType>(
  row: BackgroundJob,
): TypedBackgroundJob<T> {
  return {
    ...row,
    type: row.type as T,
    payload: row.payload as JobPayloadMap[T],
    status: row.status as JobStatus,
  };
}

const jobsService = new JobsService();

export default jobsService;
