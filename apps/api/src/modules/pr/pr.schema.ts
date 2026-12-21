import { z } from "zod";

export const prIdParamSchema = z.object({
  id: z.string().trim().min(1, "PR ID is required"),
});

export const issueIdParamSchema = z.object({
  issueId: z.string().trim().min(1, "Issue ID is required"),
});

export const listPullRequestsQuerySchema = z.object({
  repoFullName: z.string().trim().min(1).optional(),
  projectId: z.string().trim().min(1).optional(),
  projectSlug: z.string().trim().min(1).optional(),
});

export const syncPullRequestsQuerySchema = z.object({
  repoFullName: z.string().trim().min(1).optional(),
});

export const createPullRequestSchema = z.object({
  repoFullName: z.string().trim().min(1, "repoFullName is required"),
  prNumber: z.coerce.number().int().positive().optional(),
  title: z.string().trim().min(1, "title is required"),
  body: z.string().optional(),
  baseBranch: z.string().trim().min(1).optional(),
  headBranch: z.string().trim().min(1, "headBranch is required"),
  htmlUrl: z.string().trim().url("htmlUrl must be a valid URL").optional(),
});

export const prStateSchema = z.enum(["open", "closed", "merged"]);
export const prStatusSchema = z.enum([
  "pending",
  "reviewed",
  "skipped_ai_fix",
  "error",
]);

export const updatePullRequestSchema = z
  .object({
    title: z.string().trim().min(1, "title cannot be empty").optional(),
    body: z.string().optional(),
    state: prStateSchema.optional(),
    status: prStatusSchema.optional(),
  })
  .refine(
    (data) =>
      data.title !== undefined ||
      data.body !== undefined ||
      data.state !== undefined ||
      data.status !== undefined,
    {
      message:
        "At least one field (title, body, state, or status) must be provided",
    },
  );

export const prIssueSeveritySchema = z.enum([
  "blocking",
  "warning",
  "suggestion",
  "error",
  "info",
]);

export const updatePRIssueSchema = z
  .object({
    isFixed: z.boolean().optional(),
    title: z.string().trim().min(1, "title cannot be empty").optional(),
    severity: prIssueSeveritySchema.optional(),
  })
  .refine(
    (data) =>
      data.isFixed !== undefined ||
      data.title !== undefined ||
      data.severity !== undefined,
    {
      message:
        "At least one field (isFixed, title, or severity) must be provided",
    },
  );

export const fixPRIssuesSchema = z.object({
  issueIds: z
    .array(z.string().trim().min(1, "Issue ID cannot be empty"))
    .min(1, "No issues selected for fixing"),
});

export const ingestLinkSchema = z
  .object({
    repoUrl: z.string().trim().url("repoUrl must be a valid URL").optional(),
    repoFullName: z.string().trim().min(1).optional(),
    branch: z.string().trim().min(1).optional(),
  })
  .refine((data) => Boolean(data.repoUrl || data.repoFullName), {
    message: "Either repoUrl or repoFullName is required",
  });

export type PRIdParam = z.infer<typeof prIdParamSchema>;
export type IssueIdParam = z.infer<typeof issueIdParamSchema>;
export type ListPullRequestsQuery = z.infer<typeof listPullRequestsQuerySchema>;
export type SyncPullRequestsQuery = z.infer<typeof syncPullRequestsQuerySchema>;
export type CreatePullRequestPayload = z.infer<typeof createPullRequestSchema>;
export type UpdatePullRequestPayload = z.infer<typeof updatePullRequestSchema>;
export type UpdatePRIssuePayload = z.infer<typeof updatePRIssueSchema>;
export type FixPRIssuesPayload = z.infer<typeof fixPRIssuesSchema>;
export type IngestLinkPayload = z.infer<typeof ingestLinkSchema>;
