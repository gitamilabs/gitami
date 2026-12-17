import { z } from "zod";

export const repoIdParamSchema = z.object({
  id: z.string().trim().min(1, "Missing repository id"),
});

export const installUrlQuerySchema = z.object({
  teamSlug: z.string().trim().min(1).optional(),
  projectSlug: z.string().trim().min(1).optional(),
});

export const callbackQuerySchema = z.object({
  installation_id: z.string().trim().min(1).optional(),
  state: z.string().trim().min(1).optional(),
});

export const listRepositoriesQuerySchema = z.object({
  force: z.enum(["true", "false"]).optional(),
  sync: z.enum(["true", "false"]).optional(),
});

export const directoriesQuerySchema = z.object({
  branch: z.string().trim().min(1).optional(),
});

export const updateRepositorySchema = z.object({
  defaultBranch: z.string().trim().min(1).optional(),
  isActive: z.boolean().optional(),
  name: z.string().trim().min(1).optional(),
  rootDirectory: z.string().trim().nullable().optional(),
});

export const ingestRepositorySchema = z.object({
  branch: z.string().trim().min(1).optional(),
});

export const webhookPayloadSchema = z
  .object({
    action: z.string().optional(),
  })
  .passthrough();

export type RepoIdParam = z.infer<typeof repoIdParamSchema>;
export type InstallUrlQuery = z.infer<typeof installUrlQuerySchema>;
export type CallbackQuery = z.infer<typeof callbackQuerySchema>;
export type ListRepositoriesQuery = z.infer<typeof listRepositoriesQuerySchema>;
export type DirectoriesQuery = z.infer<typeof directoriesQuerySchema>;
export type UpdateRepositoryBody = z.infer<typeof updateRepositorySchema>;
export type IngestRepositoryBody = z.infer<typeof ingestRepositorySchema>;
export type WebhookPayload = z.infer<typeof webhookPayloadSchema>;
