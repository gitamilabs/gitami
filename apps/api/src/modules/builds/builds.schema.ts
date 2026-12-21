import { z } from "zod";

export const indexJobStatusSchema = z.enum([
  "QUEUED",
  "RUNNING",
  "COMPLETED",
  "FAILED",
  "CANCELLED",
]);

export const indexJobStageSchema = z.enum([
  "PENDING",
  "SNAPSHOT",
  "DISCOVERY",
  "AST_ANALYSIS",
  "GRAPH_INDEXING",
  "SEMANTIC_INDEXING",
  "VALIDATION",
  "DIFF",
  "AFFECTED_DISCOVERY",
  "DELETIONS",
  "RECONCILIATION",
  "RELATIONSHIPS",
  "REWIRING",
  "DEGRADED_VECTOR",
  "COMPLETED",
  "FAILED",
]);

export const buildIdParamSchema = z.object({
  buildId: z.string().trim().min(1, "Build ID is required"),
});

export const updateBuildSchema = z
  .object({
    status: indexJobStatusSchema.optional(),
    stage: indexJobStageSchema.optional(),
    error: z.string().nullable().optional(),
  })
  .refine(
    (data) =>
      data.status !== undefined ||
      data.stage !== undefined ||
      data.error !== undefined,
    {
      message: "At least one field (status, stage, or error) must be provided",
    },
  );

export type BuildIdParam = z.infer<typeof buildIdParamSchema>;
export type UpdateBuildPayload = z.infer<typeof updateBuildSchema>;
