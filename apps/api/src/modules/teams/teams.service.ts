import { and, desc, eq, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  connectedRepositories,
  indexJobs,
  organizationMembers,
  organizations,
  projects,
  users,
  type Organization,
  type OrganizationMember,
  type Project,
  type User,
} from "@/db/schema";
import type { UpdateTeamPayload } from "@/modules/teams/teams.schema";
import type {
  TeamMemberWithUser,
  TeamProjectStatus,
  TeamProjectWithMetadata,
  TeamRole,
  TeamsDatabase,
  TeamsServiceDeps,
} from "@/modules/teams/teams.types";
import {
  AppError,
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "@/utils/app-error";

const VALID_TEAM_ROLES: readonly TeamRole[] = ["OWNER", "MEMBER", "VIEWER"];

/**
 * Generates a clean URL slug from a name.
 */
export function generateSlug(name: string): string {
  return (
    name
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "team"
  );
}

function normalizeTeamRole(role: string): TeamRole {
  const upper = role.trim().toUpperCase() as TeamRole;
  if (!VALID_TEAM_ROLES.includes(upper)) {
    throw new BadRequestError(
      `Invalid role "${role}". Must be one of: ${VALID_TEAM_ROLES.join(", ")}`,
    );
  }
  return upper;
}

function resolveProjectStatus(latestStatus?: string | null): TeamProjectStatus {
  if (latestStatus === "RUNNING") {
    return "BUILDING";
  }
  if (latestStatus === "COMPLETED") {
    return "READY";
  }
  return "IDLE";
}

/**
 * Service encapsulating team CRUD, membership RBAC, and team project operations.
 */
export class TeamsService {
  private readonly db: TeamsDatabase;

  constructor(deps: TeamsServiceDeps = {}) {
    this.db = deps.db ?? db;
  }

  private async getMembershipBySlug(
    userId: string,
    teamSlug: string,
  ): Promise<{ org: Organization; role: string } | null> {
    const [membership] = await this.db
      .select({
        org: organizations,
        role: organizationMembers.role,
      })
      .from(organizations)
      .innerJoin(
        organizationMembers,
        and(
          eq(organizationMembers.organizationId, organizations.id),
          eq(organizationMembers.userId, userId),
        ),
      )
      .where(eq(organizations.slug, teamSlug))
      .limit(1);

    return membership ?? null;
  }

  private async requireMembershipBySlug(
    userId: string,
    teamSlug: string,
  ): Promise<{ org: Organization; role: string }> {
    const membership = await this.getMembershipBySlug(userId, teamSlug);
    if (!membership) {
      throw new NotFoundError("Team not found or access denied");
    }
    return membership;
  }

  private async resolveUniqueSlug(
    table: typeof organizations | typeof projects,
    name: string,
  ): Promise<string> {
    const baseSlug = generateSlug(name);
    const [existing] = await this.db
      .select()
      .from(table)
      .where(eq(table.slug, baseSlug))
      .limit(1);

    if (existing) {
      return `${baseSlug}-${Math.random().toString(36).substring(2, 6)}`;
    }
    return baseSlug;
  }

  /**
   * Returns all organizations/teams accessible to the user.
   */
  async getUserTeams(user: User): Promise<Organization[]> {
    const members = await this.db
      .select({
        org: organizations,
      })
      .from(organizationMembers)
      .innerJoin(
        organizations,
        eq(organizationMembers.organizationId, organizations.id),
      )
      .where(eq(organizationMembers.userId, user.id));

    return members.map((m) => m.org);
  }

  /**
   * Fetches an organization by slug, verifying user membership.
   */
  async getTeamBySlug(
    user: User,
    teamSlug: string,
  ): Promise<Organization | null> {
    const membership = await this.getMembershipBySlug(user.id, teamSlug);
    return membership?.org ?? null;
  }

  /**
   * Fetches an organization by slug and throws NotFoundError when missing or inaccessible.
   */
  async requireTeamBySlug(
    user: User,
    teamSlug: string,
  ): Promise<Organization> {
    const membership = await this.requireMembershipBySlug(user.id, teamSlug);
    return membership.org;
  }

  /**
   * Creates a new team and assigns caller as OWNER.
   */
  async createTeam(user: User, name: string): Promise<Organization> {
    const trimmedName = name.trim();
    if (!trimmedName) {
      throw new BadRequestError("Team name is required");
    }

    const slug = await this.resolveUniqueSlug(organizations, trimmedName);

    const [newOrg] = await this.db
      .insert(organizations)
      .values({
        name: trimmedName,
        slug,
      })
      .returning();

    if (!newOrg) {
      throw new AppError("Failed to create organization", {
        isOperational: false,
      });
    }

    await this.db.insert(organizationMembers).values({
      organizationId: newOrg.id,
      userId: user.id,
      role: "OWNER",
    });

    return newOrg;
  }

  /**
   * Updates a team's name and/or slug. Only allowed for OWNER.
   */
  async updateTeam(
    user: User,
    teamSlug: string,
    updates: UpdateTeamPayload,
  ): Promise<Organization> {
    const membership = await this.requireMembershipBySlug(user.id, teamSlug);

    if (membership.role !== "OWNER") {
      throw new ForbiddenError("Only team owners can update team settings");
    }

    const setValues: Partial<typeof organizations.$inferInsert> = {};

    if (updates.name?.trim()) {
      setValues.name = updates.name.trim();
    }

    if (updates.slug?.trim()) {
      const nextSlug = generateSlug(updates.slug);
      if (nextSlug !== membership.org.slug) {
        const [existing] = await this.db
          .select()
          .from(organizations)
          .where(eq(organizations.slug, nextSlug))
          .limit(1);

        if (existing) {
          throw new ConflictError(`Team slug "${nextSlug}" is already taken`);
        }
        setValues.slug = nextSlug;
      }
    }

    if (Object.keys(setValues).length === 0) {
      return membership.org;
    }

    const [updated] = await this.db
      .update(organizations)
      .set(setValues)
      .where(eq(organizations.id, membership.org.id))
      .returning();

    if (!updated) {
      throw new AppError("Failed to update organization", {
        isOperational: false,
      });
    }

    return updated;
  }

  /**
   * Deletes a team, its projects, and memberships. Only allowed for OWNER.
   */
  async deleteTeam(user: User, teamSlug: string): Promise<boolean> {
    const membership = await this.requireMembershipBySlug(user.id, teamSlug);

    if (membership.role !== "OWNER") {
      throw new ForbiddenError("Only team owners can delete a team");
    }

    const orgId = membership.org.id;

    const orgProjects = await this.db
      .select()
      .from(projects)
      .where(eq(projects.organizationId, orgId));

    for (const proj of orgProjects) {
      await this.db
        .update(connectedRepositories)
        .set({ projectId: null })
        .where(eq(connectedRepositories.projectId, proj.id));

      await this.db.delete(indexJobs).where(eq(indexJobs.projectId, proj.id));
    }

    await this.db.delete(projects).where(eq(projects.organizationId, orgId));
    await this.db
      .delete(organizationMembers)
      .where(eq(organizationMembers.organizationId, orgId));
    await this.db.delete(organizations).where(eq(organizations.id, orgId));

    return true;
  }

  /**
   * Fetches all projects for a team with repository count and latest index job status.
   */
  async getTeamProjectsWithMetadata(
    organizationId: string,
  ): Promise<TeamProjectWithMetadata[]> {
    const teamProjects = await this.db
      .select()
      .from(projects)
      .where(eq(projects.organizationId, organizationId))
      .orderBy(desc(projects.updatedAt));

    const results: TeamProjectWithMetadata[] = [];
    for (const proj of teamProjects) {
      const repos = await this.db
        .select()
        .from(connectedRepositories)
        .where(
          and(
            eq(connectedRepositories.projectId, proj.id),
            eq(connectedRepositories.isActive, true),
          ),
        );

      const [latestBuild] = await this.db
        .select()
        .from(indexJobs)
        .where(eq(indexJobs.projectId, proj.id))
        .orderBy(desc(indexJobs.createdAt))
        .limit(1);

      results.push({
        ...proj,
        repositoryCount: repos.length,
        repositories: repos,
        latestBuild: latestBuild ?? null,
        status: resolveProjectStatus(latestBuild?.status),
      });
    }

    return results;
  }

  /**
   * Creates a new project in a team.
   */
  async createTeamProject(
    organizationId: string,
    name: string,
    description?: string,
  ): Promise<Project> {
    const trimmedName = name.trim();
    if (!trimmedName) {
      throw new BadRequestError("Project name is required");
    }

    const slug = await this.resolveUniqueSlug(projects, trimmedName);

    const [newProject] = await this.db
      .insert(projects)
      .values({
        organizationId,
        name: trimmedName,
        slug,
        description: description?.trim() ?? "",
      })
      .returning();

    if (!newProject) {
      throw new AppError("Failed to create project", {
        isOperational: false,
      });
    }

    return newProject;
  }

  /**
   * Returns all members of a team.
   */
  async getTeamMembers(
    user: User,
    teamSlug: string,
  ): Promise<TeamMemberWithUser[]> {
    const team = await this.requireTeamBySlug(user, teamSlug);

    const members = await this.db
      .select({
        id: organizationMembers.id,
        organizationId: organizationMembers.organizationId,
        userId: organizationMembers.userId,
        role: organizationMembers.role,
        createdAt: organizationMembers.createdAt,
        user: {
          id: users.id,
          username: users.username,
          email: users.email,
          avatarUrl: users.avatarUrl,
        },
      })
      .from(organizationMembers)
      .innerJoin(users, eq(organizationMembers.userId, users.id))
      .where(eq(organizationMembers.organizationId, team.id));

    return members;
  }

  /**
   * Adds a new member to a team by username or email.
   */
  async addTeamMember(
    user: User,
    teamSlug: string,
    usernameOrEmail: string,
    role = "MEMBER",
  ): Promise<TeamMemberWithUser> {
    const callerMembership = await this.requireMembershipBySlug(
      user.id,
      teamSlug,
    );
    if (callerMembership.role !== "OWNER") {
      throw new ForbiddenError("Only team owners can add members");
    }

    const team = callerMembership.org;
    const validRole = normalizeTeamRole(role);
    const normalized = usernameOrEmail.trim().toLowerCase();

    const [targetUser] = await this.db
      .select()
      .from(users)
      .where(
        or(
          sql`lower(${users.username}) = ${normalized}`,
          sql`lower(${users.email}) = ${normalized}`,
        ),
      )
      .limit(1);

    if (!targetUser) {
      throw new NotFoundError(
        `User "${usernameOrEmail}" not found in GitAmi`,
      );
    }

    const [existing] = await this.db
      .select()
      .from(organizationMembers)
      .where(
        and(
          eq(organizationMembers.organizationId, team.id),
          eq(organizationMembers.userId, targetUser.id),
        ),
      )
      .limit(1);

    if (existing) {
      throw new ConflictError(
        `User "${targetUser.username}" is already a member of this team`,
      );
    }

    const [newMember] = await this.db
      .insert(organizationMembers)
      .values({
        organizationId: team.id,
        userId: targetUser.id,
        role: validRole,
      })
      .returning();

    if (!newMember) {
      throw new AppError("Failed to add team member", {
        isOperational: false,
      });
    }

    return {
      ...newMember,
      user: {
        id: targetUser.id,
        username: targetUser.username,
        email: targetUser.email,
        avatarUrl: targetUser.avatarUrl,
      },
    };
  }

  /**
   * Updates a team member's role. Only allowed for OWNER.
   */
  async updateTeamMemberRole(
    user: User,
    teamSlug: string,
    memberId: string,
    role: string,
  ): Promise<OrganizationMember> {
    const callerMembership = await this.requireMembershipBySlug(
      user.id,
      teamSlug,
    );

    if (callerMembership.role !== "OWNER") {
      throw new ForbiddenError("Only team owners can update member roles");
    }

    const validRole = normalizeTeamRole(role);

    const [updated] = await this.db
      .update(organizationMembers)
      .set({ role: validRole })
      .where(
        and(
          eq(organizationMembers.id, memberId),
          eq(organizationMembers.organizationId, callerMembership.org.id),
        ),
      )
      .returning();

    if (!updated) {
      throw new NotFoundError("Member not found");
    }

    return updated;
  }

  /**
   * Removes a member from a team. Allowed for OWNER or the member themselves,
   * while preventing removal of the sole OWNER.
   */
  async removeTeamMember(
    user: User,
    teamSlug: string,
    memberId: string,
  ): Promise<boolean> {
    const callerMembership = await this.requireMembershipBySlug(
      user.id,
      teamSlug,
    );

    const [targetMember] = await this.db
      .select()
      .from(organizationMembers)
      .where(
        and(
          eq(organizationMembers.id, memberId),
          eq(organizationMembers.organizationId, callerMembership.org.id),
        ),
      )
      .limit(1);

    if (!targetMember) {
      throw new NotFoundError("Member not found");
    }

    const isSelf = targetMember.userId === user.id;
    if (!isSelf && callerMembership.role !== "OWNER") {
      throw new ForbiddenError("Only team owners can remove members");
    }

    if (targetMember.role === "OWNER") {
      const owners = await this.db
        .select()
        .from(organizationMembers)
        .where(
          and(
            eq(organizationMembers.organizationId, callerMembership.org.id),
            eq(organizationMembers.role, "OWNER"),
          ),
        );

      if (owners.length <= 1) {
        throw new BadRequestError("Cannot remove the only team owner");
      }
    }

    await this.db
      .delete(organizationMembers)
      .where(eq(organizationMembers.id, memberId));

    return true;
  }
}

const defaultTeamsService = new TeamsService();

export default defaultTeamsService;
