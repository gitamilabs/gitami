import { and, eq, sql } from "drizzle-orm";
import { StatusCodes } from "http-status-codes";
import { db } from "@/db";
import {
  indexJobs,
  organizationMembers,
  projects,
  type IndexJob,
  type NewIndexJob,
  type User,
} from "@/db/schema";
import type { UpdateBuildPayload } from "@/modules/builds/builds.schema";
import type {
  BuildsDatabase,
  BuildsServiceDeps,
  FormattedBuild,
} from "@/modules/builds/builds.types";
import { formatBuildWithStages } from "@/modules/projects/projects.service";
import { AppError, ForbiddenError, NotFoundError } from "@/utils/app-error";

/**
 * Service encapsulating Index Job lookup, organization membership verification,
 * and build lifecycle mutations.
 */
export class BuildsService {
  private readonly db: BuildsDatabase;

  constructor(deps: BuildsServiceDeps = {}) {
    this.db = deps.db ?? db;
  }

  private async requireAuthorizedBuild(
    userId: string,
    buildId: string,
  ): Promise<IndexJob> {
    const [job] = await this.db
      .select()
      .from(indexJobs)
      .where(eq(indexJobs.id, buildId))
      .limit(1);

    if (!job) {
      throw new NotFoundError("Build not found");
    }

    const [proj] = await this.db
      .select()
      .from(projects)
      .innerJoin(
        organizationMembers,
        and(
          sql`${organizationMembers.organizationId}::text = ${projects.organizationId}::text`,
          eq(organizationMembers.userId, userId),
        ),
      )
      .where(sql`${projects.id}::text = ${job.projectId}::text`)
      .limit(1);

    if (!proj) {
      throw new ForbiddenError("Access denied to this build");
    }

    return job;
  }

  private async persistBuildUpdate(
    buildId: string,
    values: Partial<NewIndexJob>,
    errorCode: string,
    errorMessage: string,
  ): Promise<FormattedBuild> {
    const [updated] = await this.db
      .update(indexJobs)
      .set(values)
      .where(eq(indexJobs.id, buildId))
      .returning();

    if (!updated) {
      throw new AppError(errorMessage, {
        statusCode: StatusCodes.INTERNAL_SERVER_ERROR,
        code: errorCode,
        isOperational: false,
      });
    }

    return formatBuildWithStages(updated);
  }

  /**
   * Returns the formatted Index Job with pipeline stages if the caller has access.
   */
  async getBuild(user: User, buildId: string): Promise<FormattedBuild> {
    const job = await this.requireAuthorizedBuild(user.id, buildId);
    return formatBuildWithStages(job);
  }

  /**
   * Cancels an active or stuck Index Job by marking it FAILED with a cancellation reason.
   */
  async cancelBuild(user: User, buildId: string): Promise<FormattedBuild> {
    await this.requireAuthorizedBuild(user.id, buildId);

    return this.persistBuildUpdate(
      buildId,
      {
        status: "FAILED",
        error: "Build cancelled by user",
        completedAt: new Date(),
      },
      "BUILD_CANCEL_FAILED",
      "Failed to cancel build",
    );
  }

  /**
   * Updates an Index Job's status, stage, or error message.
   */
  async updateBuild(
    user: User,
    buildId: string,
    updates: UpdateBuildPayload,
  ): Promise<FormattedBuild> {
    await this.requireAuthorizedBuild(user.id, buildId);

    const setValues: Partial<NewIndexJob> = {};
    if (updates.status !== undefined) setValues.status = updates.status;
    if (updates.stage !== undefined) setValues.stage = updates.stage;
    if (updates.error !== undefined) setValues.error = updates.error;

    return this.persistBuildUpdate(
      buildId,
      setValues,
      "BUILD_UPDATE_FAILED",
      "Failed to update build",
    );
  }

  /**
   * Deletes an Index Job record after verifying caller authorization.
   */
  async deleteBuild(user: User, buildId: string): Promise<void> {
    await this.requireAuthorizedBuild(user.id, buildId);
    await this.db.delete(indexJobs).where(eq(indexJobs.id, buildId));
  }
}

const buildsService = new BuildsService();

export default buildsService;
