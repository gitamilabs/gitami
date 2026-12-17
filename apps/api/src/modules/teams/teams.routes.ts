import { Hono } from "hono";
import {
  authMiddleware,
  type AuthContextVariables,
} from "@/middlewares/auth.middleware";
import { validateBody, validateParams } from "@/middlewares/validate.middleware";
import {
  addTeamMemberSchema,
  createTeamProjectSchema,
  createTeamSchema,
  teamMemberParamSchema,
  teamSlugParamSchema,
  updateTeamMemberRoleSchema,
  updateTeamSchema,
} from "@/modules/teams/teams.schema";
import defaultTeamsService, {
  type TeamsService,
} from "@/modules/teams/teams.service";
import type { TeamsRouterDeps } from "@/modules/teams/teams.types";
import { ApiResponse } from "@/utils/api-response";

/**
 * Creates the teams Hono router with optional dependency injection for testing.
 */
export function createTeamsRouter(
  service: TeamsService = defaultTeamsService,
  deps: TeamsRouterDeps = {},
) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  const requireAuth = deps.authMiddleware ?? authMiddleware;

  router.use("*", requireAuth);

  /**
   * GET /
   * Returns all teams accessible to the current user.
   */
  router.get("/", async (c) => {
    const user = c.get("user");
    const teams = await service.getUserTeams(user);
    return ApiResponse.ok(c, { teams });
  });

  /**
   * POST /
   * Creates a new team with the current user as OWNER.
   */
  router.post("/", validateBody(createTeamSchema), async (c) => {
    const user = c.get("user");
    const { name } = c.get("validatedBody");
    const team = await service.createTeam(user, name);
    return ApiResponse.created(c, { team });
  });

  /**
   * GET /:teamSlug
   * Returns team details for the given slug if the user has access.
   */
  router.get(
    "/:teamSlug",
    validateParams(teamSlugParamSchema),
    async (c) => {
      const user = c.get("user");
      const { teamSlug } = c.get("validatedParams");
      const team = await service.requireTeamBySlug(user, teamSlug);
      return ApiResponse.ok(c, { team });
    },
  );

  /**
   * PATCH /:teamSlug
   * Updates team name and/or slug.
   */
  router.patch(
    "/:teamSlug",
    validateParams(teamSlugParamSchema),
    validateBody(updateTeamSchema),
    async (c) => {
      const user = c.get("user");
      const { teamSlug } = c.get("validatedParams");
      const updates = c.get("validatedBody");
      const updated = await service.updateTeam(user, teamSlug, updates);
      return ApiResponse.ok(c, { team: updated });
    },
  );

  /**
   * DELETE /:teamSlug
   * Deletes team, projects, and memberships.
   */
  router.delete(
    "/:teamSlug",
    validateParams(teamSlugParamSchema),
    async (c) => {
      const user = c.get("user");
      const { teamSlug } = c.get("validatedParams");
      await service.deleteTeam(user, teamSlug);
      return ApiResponse.ok(c, null, "Team deleted successfully");
    },
  );

  /**
   * GET /:teamSlug/members
   * Lists all members of the team.
   */
  router.get(
    "/:teamSlug/members",
    validateParams(teamSlugParamSchema),
    async (c) => {
      const user = c.get("user");
      const { teamSlug } = c.get("validatedParams");
      const members = await service.getTeamMembers(user, teamSlug);
      return ApiResponse.ok(c, { members });
    },
  );

  /**
   * POST /:teamSlug/members
   * Adds a new member to the team by username or email.
   */
  router.post(
    "/:teamSlug/members",
    validateParams(teamSlugParamSchema),
    validateBody(addTeamMemberSchema),
    async (c) => {
      const user = c.get("user");
      const { teamSlug } = c.get("validatedParams");
      const { usernameOrEmail, role } = c.get("validatedBody");
      const member = await service.addTeamMember(
        user,
        teamSlug,
        usernameOrEmail,
        role,
      );
      return ApiResponse.created(c, { member });
    },
  );

  /**
   * PATCH /:teamSlug/members/:memberId
   * Updates member role (OWNER, MEMBER, VIEWER).
   */
  router.patch(
    "/:teamSlug/members/:memberId",
    validateParams(teamMemberParamSchema),
    validateBody(updateTeamMemberRoleSchema),
    async (c) => {
      const user = c.get("user");
      const { teamSlug, memberId } = c.get("validatedParams");
      const { role } = c.get("validatedBody");
      const member = await service.updateTeamMemberRole(
        user,
        teamSlug,
        memberId,
        role,
      );
      return ApiResponse.ok(c, { member });
    },
  );

  /**
   * DELETE /:teamSlug/members/:memberId
   * Removes a member from the team.
   */
  router.delete(
    "/:teamSlug/members/:memberId",
    validateParams(teamMemberParamSchema),
    async (c) => {
      const user = c.get("user");
      const { teamSlug, memberId } = c.get("validatedParams");
      await service.removeTeamMember(user, teamSlug, memberId);
      return ApiResponse.ok(c, null, "Member removed from team");
    },
  );

  /**
   * GET /:teamSlug/projects
   * Returns all projects belonging to the team.
   */
  router.get(
    "/:teamSlug/projects",
    validateParams(teamSlugParamSchema),
    async (c) => {
      const user = c.get("user");
      const { teamSlug } = c.get("validatedParams");
      const team = await service.requireTeamBySlug(user, teamSlug);
      const projects = await service.getTeamProjectsWithMetadata(team.id);
      return ApiResponse.ok(c, { projects, team });
    },
  );

  /**
   * POST /:teamSlug/projects
   * Creates a project in the team.
   */
  router.post(
    "/:teamSlug/projects",
    validateParams(teamSlugParamSchema),
    validateBody(createTeamProjectSchema),
    async (c) => {
      const user = c.get("user");
      const { teamSlug } = c.get("validatedParams");
      const { name, description } = c.get("validatedBody");
      const team = await service.requireTeamBySlug(user, teamSlug);
      const project = await service.createTeamProject(
        team.id,
        name,
        description,
      );
      return ApiResponse.created(c, { project });
    },
  );

  return router;
}

const teamsRouter = createTeamsRouter();

export default teamsRouter;
