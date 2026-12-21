import type { MiddlewareHandler } from "hono";
import type { z } from "zod";
import type { db } from "@/db";
import type { AuthContextVariables } from "@/middlewares/auth.middleware";
import type {
  indexJobStageSchema,
  indexJobStatusSchema,
} from "@/modules/builds/builds.schema";
import type { formatBuildWithStages } from "@/modules/projects/projects.service";

export type BuildsDatabase = typeof db;

export type IndexJobStatus = z.infer<typeof indexJobStatusSchema>;

export type IndexJobStage = z.infer<typeof indexJobStageSchema>;

export type FormattedBuild = ReturnType<typeof formatBuildWithStages>;

export interface BuildsServiceDeps {
  db?: BuildsDatabase;
  abortIndexJob?: (indexJobId: string, reason?: unknown) => boolean;
}

export interface BuildsRouterDeps {
  authMiddleware?: MiddlewareHandler<{ Variables: AuthContextVariables }>;
}
