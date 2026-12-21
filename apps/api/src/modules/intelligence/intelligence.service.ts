import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { StatusCodes } from "http-status-codes";
import { db as defaultDb } from "@/db";
import {
  connectedRepositories,
  organizationMembers,
  projects,
  type User,
} from "@/db/schema";
import {
  type EnrichedTenancyPayload,
  type IntelligenceDatabase,
  type IntelligenceServiceDeps,
  type ProxyJsonResult,
  type TenancyInput,
} from "@/modules/intelligence/intelligence.types";
import { getProjectForUser as defaultGetProjectForUser } from "@/modules/projects/projects.service";
import {
  fetchAIService as defaultFetchAIService,
  getAIServiceUrl as defaultGetAIServiceUrl,
} from "@/utils/ai-client";
import {
  AppError,
  ExternalServiceError,
  ForbiddenError,
  ServiceUnavailableError,
  UnauthorizedError,
} from "@/utils/app-error";
import { CircuitBreakerOpenError } from "@/utils/circuit-breaker";

function extractDownstreamErrorMessage(
  data: unknown,
  status: number,
): string {
  if (data && typeof data === "object") {
    const record = data as Record<string, unknown>;
    if (typeof record.error === "string" && record.error.trim()) {
      return record.error;
    }
    if (typeof record.detail === "string" && record.detail.trim()) {
      return record.detail;
    }
    if (typeof record.message === "string" && record.message.trim()) {
      return record.message;
    }
  }
  return `AI service returned ${status}`;
}

/**
 * Service encapsulating Secure Intelligence Gateway tenancy verification,
 * HMAC-authenticated AI service proxying, and circuit-breaker error mapping.
 */
export class IntelligenceService {
  private readonly db: IntelligenceDatabase;
  private readonly findProjectForUser: typeof defaultGetProjectForUser;
  private readonly fetchAI: typeof defaultFetchAIService;
  private readonly resolveAIServiceUrl: typeof defaultGetAIServiceUrl;
  private readonly rawFetch?: typeof fetch;

  constructor(deps: IntelligenceServiceDeps = {}) {
    this.db = deps.db ?? defaultDb;
    this.findProjectForUser = deps.getProjectForUser ?? defaultGetProjectForUser;
    this.fetchAI = deps.fetchAIService ?? defaultFetchAIService;
    this.resolveAIServiceUrl = deps.getAIServiceUrl ?? defaultGetAIServiceUrl;
    this.rawFetch = deps.fetch;
  }

  /**
   * Verifies repository tenancy and user project membership, rejecting unauthenticated
   * callers with 401 and unauthorized or unmapped repository records with 403 Forbidden.
   * Injects validated project_id, team_id, user_id, and root_directory into the payload.
   */
  async verifyAndEnrichTenancy(
    body: TenancyInput,
    user?: Pick<User, "id"> | null,
  ): Promise<EnrichedTenancyPayload> {
    if (!user || !user.id) {
      throw new UnauthorizedError("Unauthorized: User session required");
    }

    const repoId = body?.repo_id;
    if (!repoId || typeof repoId !== "string" || !repoId.trim()) {
      throw new ForbiddenError(
        "Forbidden: Missing required repository identifier (repo_id)",
      );
    }

    const memberOrgs = await this.db
      .select({ organizationId: organizationMembers.organizationId })
      .from(organizationMembers)
      .where(eq(organizationMembers.userId, user.id));
    const orgIds = memberOrgs.map((m) => m.organizationId);

    const candidateRepos =
      orgIds.length > 0
        ? await this.db
            .select({
              projectId: connectedRepositories.projectId,
              userId: connectedRepositories.userId,
              rootDirectory: connectedRepositories.rootDirectory,
            })
            .from(connectedRepositories)
            .innerJoin(
              projects,
              sql`${connectedRepositories.projectId}::text = ${projects.id}::text`,
            )
            .where(
              and(
                eq(connectedRepositories.fullName, repoId),
                eq(connectedRepositories.isActive, true),
                inArray(projects.organizationId, orgIds),
              ),
            )
            .orderBy(connectedRepositories.id)
        : [];

    if (candidateRepos.length === 0) {
      const [ownedUnmapped] = await this.db
        .select({
          projectId: connectedRepositories.projectId,
        })
        .from(connectedRepositories)
        .where(
          and(
            eq(connectedRepositories.fullName, repoId),
            eq(connectedRepositories.userId, user.id),
            isNull(connectedRepositories.projectId),
          ),
        )
        .limit(1);

      if (ownedUnmapped) {
        throw new ForbiddenError(
          `Forbidden: Repository "${repoId}" is not mapped to any project`,
        );
      }

      throw new ForbiddenError(
        `Forbidden: Repository "${repoId}" not found or access denied`,
      );
    }

    const matchingRepos = body.project_id
      ? candidateRepos.filter((r) => r.projectId === body.project_id)
      : candidateRepos;

    if (matchingRepos.length === 0) {
      throw new ForbiddenError(
        "Forbidden: project_id does not match repository's assigned project",
      );
    }

    let selectedRepo: (typeof matchingRepos)[number] | undefined;
    let projectDetails: Awaited<ReturnType<typeof this.findProjectForUser>> = null;
    for (const candidate of matchingRepos) {
      if (!candidate.projectId) continue;
      const details = await this.findProjectForUser(
        user as User,
        candidate.projectId,
      );
      if (details) {
        selectedRepo = candidate;
        projectDetails = details;
        break;
      }
    }

    if (!selectedRepo || !projectDetails) {
      throw new ForbiddenError(
        "Forbidden: User does not have access to this project",
      );
    }

    return {
      ...body,
      repo_id: repoId,
      project_id: projectDetails.project.id,
      team_id: projectDetails.organization.id || selectedRepo.userId || user.id,
      user_id: user.id,
      root_directory: selectedRepo.rootDirectory || "",
    };
  }

  private mapGatewayError(err: unknown): never {
    if (err instanceof AppError) {
      throw err;
    }
    if (err instanceof CircuitBreakerOpenError) {
      throw new ServiceUnavailableError(err.message);
    }
    const message =
      err instanceof Error
        ? err.message
        : "Downstream AI service request failed";
    throw new ExternalServiceError(message);
  }

  private async sendAIRequest(
    requestFn: () => Promise<Response>,
  ): Promise<Response> {
    let res: Response;
    try {
      res = await requestFn();
    } catch (err: unknown) {
      this.mapGatewayError(err);
    }

    if (!res.ok) {
      const data: unknown = await res.json().catch(() => ({}));
      throw new AppError(extractDownstreamErrorMessage(data, res.status), {
        statusCode: res.status as StatusCodes,
        code: "AI_SERVICE_ERROR",
        details: data,
      });
    }

    return res;
  }

  private async executeJsonRequest(
    requestFn: () => Promise<Response>,
  ): Promise<ProxyJsonResult> {
    const res = await this.sendAIRequest(requestFn);
    const data: unknown = await res.json().catch(() => ({}));
    return {
      status: res.status as StatusCodes,
      data,
    };
  }

  /**
   * Probes the downstream AI service health endpoint directly without polluting
   * functional circuit breaker state.
   */
  async checkHealth(): Promise<ProxyJsonResult> {
    const fetchFn = this.rawFetch ?? globalThis.fetch;
    return this.executeJsonRequest(() =>
      fetchFn(`${this.resolveAIServiceUrl()}/api/health`),
    );
  }

  private async getAccessibleRepoIdentifiers(userId: string): Promise<Set<string>> {
    const ownedRows = await this.db
      .select({
        fullName: connectedRepositories.fullName,
        name: connectedRepositories.name,
      })
      .from(connectedRepositories)
      .where(eq(connectedRepositories.userId, userId));

    const memberOrgs = await this.db
      .select({ organizationId: organizationMembers.organizationId })
      .from(organizationMembers)
      .where(eq(organizationMembers.userId, userId));

    const orgIds = memberOrgs.map((m) => m.organizationId);
    const projectRows =
      orgIds.length > 0
        ? await this.db
            .select({
              fullName: connectedRepositories.fullName,
              name: connectedRepositories.name,
            })
            .from(connectedRepositories)
            .innerJoin(
              projects,
              sql`${connectedRepositories.projectId}::text = ${projects.id}::text`,
            )
            .where(inArray(projects.organizationId, orgIds))
        : [];

    const allowed = new Set<string>();
    for (const row of [...ownedRows, ...projectRows]) {
      if (row.fullName) allowed.add(row.fullName.trim().toLowerCase());
      if (row.name) allowed.add(row.name.trim().toLowerCase());
    }
    return allowed;
  }

  private async requirePromptAccess(
    user: Pick<User, "id"> | null | undefined,
    mode: "read" | "write",
  ): Promise<void> {
    if (!user || !user.id) {
      throw new UnauthorizedError("Unauthorized: User session required");
    }

    const memberships = await this.db
      .select({ role: organizationMembers.role })
      .from(organizationMembers)
      .where(eq(organizationMembers.userId, user.id));

    if (memberships.length === 0) {
      throw new ForbiddenError(
        mode === "write"
          ? "Only organization owners can modify AI system prompts"
          : "Organization membership is required to access AI system prompts",
      );
    }

    if (
      mode === "write" &&
      !memberships.some((m) => String(m.role).toUpperCase() === "OWNER")
    ) {
      throw new ForbiddenError(
        "Only organization owners can modify AI system prompts",
      );
    }
  }

  /**
   * Lists indexed repositories strictly scoped to repositories the caller owns
   * or can access via organization/project membership.
   */
  async proxyReposForUser(user: Pick<User, "id">): Promise<ProxyJsonResult> {
    const allowed = await this.getAccessibleRepoIdentifiers(user.id);
    const upstream = await this.proxyGet("/api/repos");
    const raw =
      upstream.data && typeof upstream.data === "object"
        ? (upstream.data as Record<string, unknown>)
        : {};
    const filterList = (value: unknown): string[] =>
      Array.isArray(value)
        ? value.filter(
            (item): item is string =>
              typeof item === "string" && allowed.has(item.trim().toLowerCase()),
          )
        : [];

    const repos = filterList(raw.repos);
    const graphRepos = filterList(raw.graph_repos);
    const hasMatch = repos.length > 0 || graphRepos.length > 0;

    return {
      status: upstream.status,
      data: {
        ...raw,
        repos,
        graph_repos: graphRepos,
        vector_count: hasMatch && typeof raw.vector_count === "number" ? raw.vector_count : 0,
      },
    };
  }

  /**
   * Reads AI system prompts after verifying organization membership.
   */
  async proxyPromptsGet(
    path: string,
    user: Pick<User, "id">,
  ): Promise<ProxyJsonResult> {
    await this.requirePromptAccess(user, "read");
    return this.proxyGet(path);
  }

  /**
   * Updates a global AI system prompt after verifying organization OWNER role.
   */
  async proxyPromptsPut(
    path: string,
    body: unknown,
    user: Pick<User, "id">,
  ): Promise<ProxyJsonResult> {
    await this.requirePromptAccess(user, "write");
    return this.proxyPut(path, body);
  }

  /**
   * Resets a global AI system prompt after verifying organization OWNER role.
   */
  async proxyPromptsPost(
    path: string,
    user: Pick<User, "id">,
  ): Promise<ProxyJsonResult> {
    await this.requirePromptAccess(user, "write");
    return this.proxyPost(path);
  }

  /**
   * Forwards an authenticated GET request to the downstream AI service.
   */
  async proxyGet(path: string): Promise<ProxyJsonResult> {
    return this.executeJsonRequest(() => this.fetchAI(path));
  }

  /**
   * Forwards an authenticated PUT JSON request to the downstream AI service.
   */
  async proxyPut(path: string, body: unknown): Promise<ProxyJsonResult> {
    return this.executeJsonRequest(() =>
      this.fetchAI(path, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  }

  /**
   * Forwards an authenticated POST request (without tenancy body) to the downstream AI service.
   */
  async proxyPost(path: string): Promise<ProxyJsonResult> {
    return this.executeJsonRequest(() =>
      this.fetchAI(path, { method: "POST" }),
    );
  }

  /**
   * Verifies tenancy for a repository and forwards the architectural graph report query.
   */
  async proxyGraphReport(
    repoId: string,
    branch: string,
    user: Pick<User, "id">,
  ): Promise<ProxyJsonResult> {
    const tenancy = await this.verifyAndEnrichTenancy({ repo_id: repoId }, user);
    const params = new URLSearchParams({
      branch,
      project_id: tenancy.project_id,
      team_id: tenancy.team_id,
    });
    if (tenancy.root_directory && tenancy.root_directory.trim()) {
      params.set("root_directory", tenancy.root_directory.trim());
    }
    return this.proxyGet(
      `/api/graph-report/${encodeURIComponent(repoId)}?${params.toString()}`,
    );
  }

  /**
   * Verifies tenancy, enriches payload, and forwards a JSON POST request to the AI service.
   */
  async proxyTenancyPost(
    path: string,
    body: TenancyInput,
    user: Pick<User, "id">,
  ): Promise<ProxyJsonResult> {
    const payload = await this.verifyAndEnrichTenancy(body, user);
    return this.executeJsonRequest(() =>
      this.fetchAI(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }),
    );
  }

  /**
   * Verifies tenancy, enriches payload, and opens an SSE streaming response from the AI service.
   */
  async proxyChatStream(
    body: TenancyInput,
    user: Pick<User, "id">,
  ): Promise<Response> {
    const payload = await this.verifyAndEnrichTenancy(body, user);
    const res = await this.sendAIRequest(() =>
      this.fetchAI("/api/chat/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }),
    );

    if (!res.body) {
      throw new ExternalServiceError("AI service returned empty stream body");
    }

    return res;
  }
}

const defaultIntelligenceService = new IntelligenceService();

export function verifyAndEnrichTenancy(
  body: TenancyInput,
  user?: Pick<User, "id"> | null,
): Promise<EnrichedTenancyPayload> {
  return defaultIntelligenceService.verifyAndEnrichTenancy(body, user);
}

export default defaultIntelligenceService;
