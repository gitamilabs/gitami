import { z } from "zod";

export const promptKeyParamSchema = z.object({
  key: z.string().trim().min(1, "Prompt key is required"),
});

export const updatePromptSchema = z.looseObject({});

export const graphReportParamSchema = z.object({
  repoId: z.string().trim().min(1, "Repository ID is required"),
});

export const graphReportQuerySchema = z.object({
  branch: z.string().trim().min(1).optional().default("main"),
});

export const tenancyPayloadSchema = z.looseObject({
  repo_id: z.string().optional(),
  project_id: z.string().optional(),
});

export type PromptKeyParam = z.infer<typeof promptKeyParamSchema>;
export type UpdatePromptPayload = z.infer<typeof updatePromptSchema>;
export type GraphReportParam = z.infer<typeof graphReportParamSchema>;
export type GraphReportQuery = z.infer<typeof graphReportQuerySchema>;
export type TenancyPayload = z.infer<typeof tenancyPayloadSchema>;
