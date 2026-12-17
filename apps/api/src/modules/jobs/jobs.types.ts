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
