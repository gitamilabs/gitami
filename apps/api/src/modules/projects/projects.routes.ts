import { Hono } from "hono";
import { StatusCodes } from "http-status-codes";
import {
  authMiddleware,
  type AuthContextVariables,
} from "@/middlewares/auth.middleware";
import {
  validateBody,
  validateParams,
  validateQuery,
} from "@/middlewares/validate.middleware";
import {
  attachRepositorySchema,
  graphQuerySchema,
  projectIdOrSlugParamSchema,
  projectPrsQuerySchema,
  projectRepoParamSchema,
  startBuildSchema,
  updateProjectSchema,
} from "@/modules/projects/projects.schema";
import defaultProjectsService, {
  type ProjectsService,
} from "@/modules/projects/projects.service";
import type { ProjectsRouterDeps } from "@/modules/projects/projects.types";
import { ApiResponse } from "@/utils/api-response";

/**
 * Creates the projects Hono router with optional dependency injection for testing.
 */
export function createProjectsRouter(
  service: ProjectsService = defaultProjectsService,
  deps: ProjectsRouterDeps = {},
) {
  const router = new Hono<{ Variables: AuthContextVariables }>();
  const requireAuth = deps.authMiddleware ?? authMiddleware;

  router.use("*", requireAuth);

  /**
   * GET /:projectIdOrSlug
   * Returns project details including its connected repositories and recent Index Jobs.
   */
  router.get(
    "/:projectIdOrSlug",
    validateParams(projectIdOrSlugParamSchema),
    async (c) => {
      const user = c.get("user");
      const { projectIdOrSlug } = c.get("validatedParams");
      const details = await service.getProjectDetails(user, projectIdOrSlug);
      return ApiResponse.ok(c, details, undefined, StatusCodes.OK);
    },
  );

  /**
   * PATCH /:projectIdOrSlug
   * Updates project name, description, and/or slug.
   */
  router.patch(
    "/:projectIdOrSlug",
    validateParams(projectIdOrSlugParamSchema),
    validateBody(updateProjectSchema),
    async (c) => {
      const user = c.get("user");
      const { projectIdOrSlug } = c.get("validatedParams");
      const updates = c.get("validatedBody");
      const project = await service.updateProject(user, projectIdOrSlug, updates);
      return ApiResponse.ok(c, { project }, undefined, StatusCodes.OK);
    },
  );

  /**
   * DELETE /:projectIdOrSlug
   * Deletes project, disassociating repositories and deleting Index Jobs.
   */
  router.delete(
    "/:projectIdOrSlug",
    validateParams(projectIdOrSlugParamSchema),
    async (c) => {
      const user = c.get("user");
      const { projectIdOrSlug } = c.get("validatedParams");
      await service.deleteProject(user, projectIdOrSlug);
      return ApiResponse.ok(
        c,
        null,
        "Project deleted successfully",
        StatusCodes.OK,
      );
    },
  );

  /**
   * POST /:projectIdOrSlug/repositories
   * Attaches an existing connected repository to this project.
   */
  router.post(
    "/:projectIdOrSlug/repositories",
    validateParams(projectIdOrSlugParamSchema),
    validateBody(attachRepositorySchema),
    async (c) => {
      const user = c.get("user");
      const { projectIdOrSlug } = c.get("validatedParams");
      const { repositoryId, rootDirectory } = c.get("validatedBody");
      const repository = await service.attachRepositoryToProject(
        user,
        projectIdOrSlug,
        repositoryId,
        rootDirectory,
      );
      return ApiResponse.ok(c, { repository }, undefined, StatusCodes.OK);
    },
  );

  /**
   * DELETE /:projectIdOrSlug/repositories/:repoId
   * Detaches a repository from this project.
   */
  router.delete(
    "/:projectIdOrSlug/repositories/:repoId",
    validateParams(projectRepoParamSchema),
    async (c) => {
      const user = c.get("user");
      const { projectIdOrSlug, repoId } = c.get("validatedParams");
      await service.detachRepositoryFromProject(user, projectIdOrSlug, repoId);
      return ApiResponse.ok(
        c,
        null,
        "Repository detached from project",
        StatusCodes.OK,
      );
    },
  );

  /**
   * GET /:projectIdOrSlug/builds
   * Returns all Index Jobs for this project.
   */
  router.get(
    "/:projectIdOrSlug/builds",
    validateParams(projectIdOrSlugParamSchema),
    async (c) => {
      const user = c.get("user");
      const { projectIdOrSlug } = c.get("validatedParams");
      const builds = await service.listProjectBuilds(user, projectIdOrSlug);
      return ApiResponse.ok(c, { builds }, undefined, StatusCodes.OK);
    },
  );

  /**
   * POST /:projectIdOrSlug/builds
   * Starts an Indexing job for a repository in this project.
   * Returns immediately (non-blocking) with the initial Index Job status.
   */
  router.post(
    "/:projectIdOrSlug/builds",
    validateParams(projectIdOrSlugParamSchema),
    validateBody(startBuildSchema),
    async (c) => {
      const user = c.get("user");
      const { projectIdOrSlug } = c.get("validatedParams");
      const { repositoryId, branch } = c.get("validatedBody");
      const build = await service.startProjectBuild(
        user,
        projectIdOrSlug,
        repositoryId,
        branch,
      );
      return ApiResponse.ok(c, { build }, undefined, StatusCodes.ACCEPTED);
    },
  );

  /**
   * GET /:projectIdOrSlug/graph
   * Returns Knowledge Map nodes and edges for the project's repository.
   */
  router.get(
    "/:projectIdOrSlug/graph",
    validateParams(projectIdOrSlugParamSchema),
    validateQuery(graphQuerySchema),
    async (c) => {
      const user = c.get("user");
      const { projectIdOrSlug } = c.get("validatedParams");
      const query = c.get("validatedQuery");
      const graph = await service.getProjectGraph(user, projectIdOrSlug, query);
      return ApiResponse.ok(c, graph, undefined, StatusCodes.OK);
    },
  );

  /**
   * GET /:projectIdOrSlug/prs
   * Lists PRs strictly scoped to repositories attached to this project.
   */
  router.get(
    "/:projectIdOrSlug/prs",
    validateParams(projectIdOrSlugParamSchema),
    validateQuery(projectPrsQuerySchema),
    async (c) => {
      const user = c.get("user");
      const { projectIdOrSlug } = c.get("validatedParams");
      const { repoFullName } = c.get("validatedQuery");
      const pullRequests = await service.listProjectPullRequests(
        user,
        projectIdOrSlug,
        repoFullName,
      );
      return ApiResponse.ok(c, { pullRequests }, undefined, StatusCodes.OK);
    },
  );

  return router;
}

const projectsRouter = createProjectsRouter();

export default projectsRouter;
