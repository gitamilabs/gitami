import { z } from "zod";

export const jobTypeSchema = z.enum([
  "INDEX_FULL",
  "INDEX_INCREMENTAL",
  "PR_REVIEW",
  "PR_SYNC",
]);

export const jobStatusSchema = z.enum([
  "QUEUED",
  "RUNNING",
  "COMPLETED",
  "FAILED",
]);

export const indexFullPayloadSchema = z.object({
  indexJobId: z.string().min(1),
  connectedRepoId: z.string().min(1),
  branch: z.string().min(1),
});

export const indexIncrementalPayloadSchema = z.object({
  indexJobId: z.string().min(1),
  repoId: z.string().min(1),
  baseSha: z.string().min(1),
  headSha: z.string().min(1),
  branch: z.string().min(1),
  projectId: z.string().min(1),
  rootDirectory: z.string().nullable().optional(),
});

export const prReviewPayloadSchema = z.object({
  prId: z.string().min(1),
  headSha: z.string().min(1).optional(),
});

export const prSyncPayloadSchema = z.object({
  repoId: z.string().min(1),
  repoFullName: z.string().min(1).optional(),
});

export const jobPayloadSchemas = {
  INDEX_FULL: indexFullPayloadSchema,
  INDEX_INCREMENTAL: indexIncrementalPayloadSchema,
  PR_REVIEW: prReviewPayloadSchema,
  PR_SYNC: prSyncPayloadSchema,
} as const;
