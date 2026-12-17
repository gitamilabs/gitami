import { z } from "zod";

export const projectIdOrSlugParamSchema = z.object({
  projectIdOrSlug: z.string().trim().min(1, "Project ID or slug is required"),
});

export const projectRepoParamSchema = z.object({
  projectIdOrSlug: z.string().trim().min(1, "Project ID or slug is required"),
  repoId: z.string().trim().min(1, "Repository ID is required"),
});

export const updateProjectSchema = z
  .object({
    name: z.string().trim().min(1, "Project name cannot be empty").optional(),
    description: z.string().trim().optional(),
    slug: z.string().trim().min(1, "Project slug cannot be empty").optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.description !== undefined ||
      data.slug !== undefined,
    {
      message: "At least one field (name, description, or slug) must be provided",
    },
  );

export const attachRepositorySchema = z.object({
  repositoryId: z.string().trim().min(1, "repositoryId is required"),
  rootDirectory: z.string().trim().nullable().optional(),
});

export const startBuildSchema = z.object({
  repositoryId: z.string().trim().min(1, "repositoryId is required"),
  branch: z.string().trim().min(1).optional(),
});

export const graphQuerySchema = z.object({
  repoId: z.string().trim().min(1).optional(),
  branch: z.string().trim().min(1).optional(),
  maxNodes: z.coerce.number().int().min(1).max(2000).optional().default(400),
});

export const projectPrsQuerySchema = z.object({
  repoFullName: z.string().trim().min(1).optional(),
});

export type ProjectIdOrSlugParam = z.infer<typeof projectIdOrSlugParamSchema>;
export type ProjectRepoParam = z.infer<typeof projectRepoParamSchema>;
export type UpdateProjectPayload = z.infer<typeof updateProjectSchema>;
export type AttachRepositoryPayload = z.infer<typeof attachRepositorySchema>;
export type StartBuildPayload = z.infer<typeof startBuildSchema>;
export type GraphQuery = z.infer<typeof graphQuerySchema>;
export type ProjectPrsQuery = z.infer<typeof projectPrsQuerySchema>;
