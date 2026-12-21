import type { z } from "zod";
import type { db } from "@/db";
import type { BackgroundJob } from "@/db/schema";
import type {
  indexFullPayloadSchema,
  indexIncrementalPayloadSchema,
  jobStatusSchema,
  jobTypeSchema,
  prReviewPayloadSchema,
  prSyncPayloadSchema,
} from "@/modules/jobs/jobs.schema";

export type JobsDatabase = typeof db;

export type JobType = z.infer<typeof jobTypeSchema>;

export type JobStatus = z.infer<typeof jobStatusSchema>;

export type IndexFullPayload = z.infer<typeof indexFullPayloadSchema>;

export type IndexIncrementalPayload = z.infer<
  typeof indexIncrementalPayloadSchema
>;

export type PrReviewPayload = z.infer<typeof prReviewPayloadSchema>;

export type PrSyncPayload = z.infer<typeof prSyncPayloadSchema>;

export interface JobPayloadMap {
  INDEX_FULL: IndexFullPayload;
  INDEX_INCREMENTAL: IndexIncrementalPayload;
  PR_REVIEW: PrReviewPayload;
  PR_SYNC: PrSyncPayload;
}

export interface EnqueueJobOptions {
  maxAttempts?: number;
  runAfter?: Date;
}

export interface TypedBackgroundJob<T extends JobType = JobType>
  extends Omit<BackgroundJob, "type" | "payload" | "status"> {
  type: T;
  payload: JobPayloadMap[T];
  status: JobStatus;
}

export interface JobsServiceDeps {
  db?: JobsDatabase;
  now?: () => Date;
  baseBackoffMs?: number;
}

export interface JobHandlerContext {
  renewLease: () => Promise<boolean>;
  signal: AbortSignal;
}

export type JobHandler<T extends JobType = JobType> = (
  job: TypedBackgroundJob<T>,
  ctx: JobHandlerContext,
) => Promise<void>;

export interface JobsWorkerTimers {
  setInterval: (fn: () => void, ms: number) => unknown;
  clearInterval: (id: unknown) => void;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (id: unknown) => void;
}

export interface JobsWorkerLogger {
  info: (message: string, meta?: Record<string, unknown>) => void;
  warn: (message: string, meta?: Record<string, unknown>) => void;
  error: (message: string, meta?: Record<string, unknown>) => void;
}

export interface JobsWorkerQueue {
  claimNextJob: (
    workerId: string,
    leaseMs: number,
  ) => Promise<TypedBackgroundJob | null>;
  renewLease: (
    jobId: string,
    workerId: string,
    leaseMs: number,
  ) => Promise<boolean>;
  completeJob: (
    jobId: string,
    workerId: string,
  ) => Promise<TypedBackgroundJob | null>;
  failJob: (
    jobId: string,
    workerId: string,
    errorMessage: string,
  ) => Promise<TypedBackgroundJob | null>;
  releaseLease: (jobId: string, workerId: string) => Promise<boolean>;
}

export interface JobsWorkerOptions {
  jobsService?: JobsWorkerQueue;
  workerId?: string;
  pollIntervalMs?: number;
  leaseMs?: number;
  heartbeatIntervalMs?: number;
  shutdownGraceMs?: number;
  concurrency?: number;
  timers?: JobsWorkerTimers;
  logger?: JobsWorkerLogger;
}
