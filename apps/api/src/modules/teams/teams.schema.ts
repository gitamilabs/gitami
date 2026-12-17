import { z } from "zod";

export const teamRoleSchema = z
  .string()
  .trim()
  .transform((val) => val.toUpperCase())
  .pipe(z.enum(["OWNER", "MEMBER", "VIEWER"]));

export const teamSlugParamSchema = z.object({
  teamSlug: z.string().trim().min(1, "Team slug is required"),
});

export const teamMemberParamSchema = z.object({
  teamSlug: z.string().trim().min(1, "Team slug is required"),
  memberId: z.string().trim().min(1, "Member ID is required"),
});

export const createTeamSchema = z.object({
  name: z.string().trim().min(1, "Team name is required").max(255),
});

export const updateTeamSchema = z
  .object({
    name: z.string().trim().min(1, "Team name cannot be empty").max(255).optional(),
    slug: z.string().trim().min(1, "Team slug cannot be empty").max(255).optional(),
  })
  .refine((data) => data.name !== undefined || data.slug !== undefined, {
    message: "At least one field (name or slug) must be provided",
  });

export const addTeamMemberSchema = z
  .object({
    usernameOrEmail: z.string().trim().min(1).optional(),
    username: z.string().trim().min(1).optional(),
    email: z.string().trim().min(1).optional(),
    role: teamRoleSchema.optional().default("MEMBER"),
  })
  .refine(
    (data) => Boolean(data.usernameOrEmail || data.username || data.email),
    {
      message: "Username or email is required",
      path: ["usernameOrEmail"],
    },
  )
  .transform((data) => ({
    usernameOrEmail: (data.usernameOrEmail ?? data.username ?? data.email)!,
    role: data.role,
  }));

export const updateTeamMemberRoleSchema = z.object({
  role: teamRoleSchema,
});

export const createTeamProjectSchema = z.object({
  name: z.string().trim().min(1, "Project name is required").max(255),
  description: z.string().trim().optional().default(""),
});

export type TeamSlugParam = z.infer<typeof teamSlugParamSchema>;
export type TeamMemberParam = z.infer<typeof teamMemberParamSchema>;
export type CreateTeamInput = z.infer<typeof createTeamSchema>;
export type UpdateTeamPayload = z.infer<typeof updateTeamSchema>;
export type AddTeamMemberPayload = z.infer<typeof addTeamMemberSchema>;
export type UpdateTeamMemberRolePayload = z.infer<typeof updateTeamMemberRoleSchema>;
export type CreateTeamProjectPayload = z.infer<typeof createTeamProjectSchema>;
