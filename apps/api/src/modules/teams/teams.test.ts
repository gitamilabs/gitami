import { describe, expect, it } from "bun:test";
import { Hono } from "hono";
import type { MiddlewareHandler } from "hono";
import { StatusCodes } from "http-status-codes";
import type {
  ConnectedRepository,
  IndexJob,
  Organization,
  OrganizationMember,
  Project,
  User,
} from "@/db/schema";
import type { AuthContextVariables } from "@/middlewares/auth.middleware";
import { createErrorHandler } from "@/middlewares/error.middleware";
import { createTeamsRouter } from "@/modules/teams/teams.routes";
import { TeamsService } from "@/modules/teams/teams.service";
import type { TeamsDatabase } from "@/modules/teams/teams.types";

function makeUser(overrides: Partial<User> = {}): User {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    id: "user-1",
    githubId: "1001",
    username: "alice",
    email: "alice@example.com",
    avatarUrl: "https://avatars.githubusercontent.com/u/1001",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeOrg(overrides: Partial<Organization> = {}): Organization {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    id: "org-1",
    name: "Acme Corp",
    slug: "acme-corp",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeMember(
  overrides: Partial<OrganizationMember> = {},
): OrganizationMember {
  return {
    id: "member-1",
    organizationId: "org-1",
    userId: "user-1",
    role: "OWNER",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    ...overrides,
  };
}

interface MockTeamsDbState {
  selectQueue: unknown[][];
  insertedRows: Array<{ table: unknown; values: unknown }>;
  updatedRows: Array<{ table: unknown; values: unknown }>;
  deletedTables: unknown[];
  returningQueue: unknown[][];
}

function createMockTeamsDb(
  initial: Partial<MockTeamsDbState> = {},
): { db: TeamsDatabase; state: MockTeamsDbState } {
  const state: MockTeamsDbState = {
    selectQueue: [...(initial.selectQueue ?? [])],
    insertedRows: [...(initial.insertedRows ?? [])],
    updatedRows: [...(initial.updatedRows ?? [])],
    deletedTables: [...(initial.deletedTables ?? [])],
    returningQueue: [...(initial.returningQueue ?? [])],
  };

  const nextSelect = () => state.selectQueue.shift() ?? [];
  const nextReturning = () => state.returningQueue.shift() ?? [];

  const makeSelectChain = () => {
    const promise = Promise.resolve().then(() => nextSelect());
    const chain = {
      from: () => chain,
      innerJoin: () => chain,
      where: () => chain,
      orderBy: () => chain,
      limit: () => promise,
      then: promise.then.bind(promise),
      catch: promise.catch.bind(promise),
    };
    return chain;
  };

  const mockDb = {
    select: () => makeSelectChain(),
    insert: (table: unknown) => ({
      values: (values: unknown) => {
        state.insertedRows.push({ table, values });
        const result = Promise.resolve(undefined);
        return {
          returning: async () => nextReturning(),
          then: result.then.bind(result),
          catch: result.catch.bind(result),
        };
      },
    }),
    update: (table: unknown) => ({
      set: (values: unknown) => {
        state.updatedRows.push({ table, values });
        return {
          where: () => {
            const result = Promise.resolve(undefined);
            return {
              returning: async () => nextReturning(),
              then: result.then.bind(result),
              catch: result.catch.bind(result),
            };
          },
        };
      },
    }),
    delete: (table: unknown) => ({
      where: async () => {
        state.deletedTables.push(table);
      },
    }),
  };

  return {
    db: mockDb as unknown as TeamsDatabase,
    state,
  };
}

function createTestApp(
  user: User,
  dbState: Partial<MockTeamsDbState> = {},
) {
  const { db, state } = createMockTeamsDb(dbState);
  const service = new TeamsService({ db });
  const fakeAuth: MiddlewareHandler<{ Variables: AuthContextVariables }> = async (
    c,
    next,
  ) => {
    c.set("user", user);
    await next();
  };

  const app = new Hono();
  app.onError(createErrorHandler({ nodeEnv: "test" }));
  app.route("/teams", createTeamsRouter(service, { authMiddleware: fakeAuth }));

  return { app, state, service };
}

describe("Teams Module", () => {
  describe("Slice 1: Team CRUD", () => {
    it("GET /teams returns all teams accessible to the authenticated user", async () => {
      const user = makeUser();
      const org1 = makeOrg({ id: "org-1", name: "Alpha", slug: "alpha" });
      const org2 = makeOrg({ id: "org-2", name: "Beta", slug: "beta" });

      const { app } = createTestApp(user, {
        selectQueue: [[{ org: org1 }, { org: org2 }]],
      });

      const res = await app.request("/teams");
      const json = (await res.json()) as {
        success: boolean;
        data: { teams: Organization[] };
      };

      expect(res.status).toBe(StatusCodes.OK);
      expect(json.success).toBe(true);
      expect(json.data.teams).toHaveLength(2);
      expect(json.data.teams[0]?.slug).toBe("alpha");
      expect(json.data.teams[1]?.slug).toBe("beta");
    });

    it("POST /teams creates a team and assigns caller as OWNER", async () => {
      const user = makeUser();
      const createdOrg = makeOrg({ name: "Platform Team", slug: "platform-team" });

      const { app, state } = createTestApp(user, {
        selectQueue: [[]], // no existing org with slug
        returningQueue: [[createdOrg]],
      });

      const res = await app.request("/teams", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Platform Team" }),
      });
      const json = (await res.json()) as {
        success: boolean;
        data: { team: Organization };
      };

      expect(res.status).toBe(StatusCodes.CREATED);
      expect(json.success).toBe(true);
      expect(json.data.team.slug).toBe("platform-team");
      expect(state.insertedRows).toHaveLength(2);
      expect(state.insertedRows[1]?.values).toMatchObject({
        organizationId: createdOrg.id,
        userId: user.id,
        role: "OWNER",
      });
    });

    it("POST /teams rejects empty team name with 422 ValidationError", async () => {
      const user = makeUser();
      const { app } = createTestApp(user);

      const res = await app.request("/teams", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "   " }),
      });
      const json = (await res.json()) as {
        success: boolean;
        error: { code: string };
      };

      expect(res.status).toBe(StatusCodes.UNPROCESSABLE_ENTITY);
      expect(json.success).toBe(false);
      expect(json.error.code).toBe("VALIDATION_ERROR");
    });

    it("GET /teams/:teamSlug returns team for member and 404 when missing or inaccessible", async () => {
      const user = makeUser();
      const org = makeOrg();

      const { app: foundApp } = createTestApp(user, {
        selectQueue: [[{ org }]],
      });
      const foundRes = await foundApp.request("/teams/acme-corp");
      const foundJson = (await foundRes.json()) as {
        success: boolean;
        data: { team: Organization };
      };

      expect(foundRes.status).toBe(StatusCodes.OK);
      expect(foundJson.success).toBe(true);
      expect(foundJson.data.team.id).toBe("org-1");

      const { app: missingApp } = createTestApp(user, {
        selectQueue: [[]],
      });
      const missingRes = await missingApp.request("/teams/unknown");
      const missingJson = (await missingRes.json()) as {
        success: boolean;
        error: { code: string };
      };

      expect(missingRes.status).toBe(StatusCodes.NOT_FOUND);
      expect(missingJson.success).toBe(false);
      expect(missingJson.error.code).toBe("NOT_FOUND");
    });

    it("PATCH /teams/:teamSlug updates team for OWNER and returns 403 for non-owner or 409 on slug conflict", async () => {
      const user = makeUser();
      const org = makeOrg();
      const updatedOrg = makeOrg({ name: "Acme Renamed", slug: "acme-renamed" });

      const { app: ownerApp } = createTestApp(user, {
        selectQueue: [
          [{ org, role: "OWNER" }], // caller membership
          [], // slug not taken
        ],
        returningQueue: [[updatedOrg]],
      });

      const okRes = await ownerApp.request("/teams/acme-corp", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Acme Renamed", slug: "acme-renamed" }),
      });
      const okJson = (await okRes.json()) as {
        success: boolean;
        data: { team: Organization };
      };

      expect(okRes.status).toBe(StatusCodes.OK);
      expect(okJson.data.team.slug).toBe("acme-renamed");

      const { app: memberApp } = createTestApp(user, {
        selectQueue: [[{ org, role: "MEMBER" }]],
      });
      const forbiddenRes = await memberApp.request("/teams/acme-corp", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "New Name" }),
      });
      expect(forbiddenRes.status).toBe(StatusCodes.FORBIDDEN);

      const { app: conflictApp } = createTestApp(user, {
        selectQueue: [
          [{ org, role: "OWNER" }],
          [makeOrg({ id: "org-2", slug: "taken-slug" })],
        ],
      });
      const conflictRes = await conflictApp.request("/teams/acme-corp", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug: "taken-slug" }),
      });
      expect(conflictRes.status).toBe(StatusCodes.CONFLICT);
    });

    it("DELETE /teams/:teamSlug deletes team for OWNER and returns 403 for non-owner or 404 when missing", async () => {
      const user = makeUser();
      const org = makeOrg();
      const proj: Project = {
        id: "proj-1",
        organizationId: org.id,
        name: "Core",
        slug: "core",
        description: "",
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const { app: ownerApp, state } = createTestApp(user, {
        selectQueue: [[{ org, role: "OWNER" }], [proj]],
      });
      const okRes = await ownerApp.request("/teams/acme-corp", {
        method: "DELETE",
      });
      const okJson = (await okRes.json()) as {
        success: boolean;
        data: null;
        message: string;
      };

      expect(okRes.status).toBe(StatusCodes.OK);
      expect(okJson.success).toBe(true);
      expect(okJson.message).toBe("Team deleted successfully");
      expect(state.updatedRows).toHaveLength(1);
      expect(state.deletedTables.length).toBeGreaterThanOrEqual(4);

      const { app: memberApp } = createTestApp(user, {
        selectQueue: [[{ org, role: "MEMBER" }]],
      });
      const forbiddenRes = await memberApp.request("/teams/acme-corp", {
        method: "DELETE",
      });
      expect(forbiddenRes.status).toBe(StatusCodes.FORBIDDEN);

      const { app: missingApp } = createTestApp(user, {
        selectQueue: [[]],
      });
      const missingRes = await missingApp.request("/teams/unknown", {
        method: "DELETE",
      });
      expect(missingRes.status).toBe(StatusCodes.NOT_FOUND);
    });
  });

  describe("Slice 2: Member Role & RBAC Enforcement", () => {
    it("GET /teams/:teamSlug/members lists members for team member and returns 404 when inaccessible", async () => {
      const user = makeUser();
      const org = makeOrg();
      const memberRow = {
        ...makeMember(),
        user: {
          id: user.id,
          username: user.username,
          email: user.email,
          avatarUrl: user.avatarUrl,
        },
      };

      const { app: okApp } = createTestApp(user, {
        selectQueue: [[{ org, role: "MEMBER" }], [memberRow]],
      });
      const okRes = await okApp.request("/teams/acme-corp/members");
      const okJson = (await okRes.json()) as {
        success: boolean;
        data: { members: typeof memberRow[] };
      };

      expect(okRes.status).toBe(StatusCodes.OK);
      expect(okJson.success).toBe(true);
      expect(okJson.data.members).toHaveLength(1);
      expect(okJson.data.members[0]?.user.username).toBe("alice");

      const { app: missingApp } = createTestApp(user, {
        selectQueue: [[]],
      });
      const missingRes = await missingApp.request("/teams/unknown/members");
      expect(missingRes.status).toBe(StatusCodes.NOT_FOUND);
    });

    it("POST /teams/:teamSlug/members adds member by username or email and enforces 404/409/422", async () => {
      const caller = makeUser();
      const targetUser = makeUser({
        id: "user-2",
        username: "bob",
        email: "bob@example.com",
      });
      const org = makeOrg();
      const insertedMember = makeMember({
        id: "member-2",
        userId: targetUser.id,
        role: "VIEWER",
      });

      const { app: okApp } = createTestApp(caller, {
        selectQueue: [
          [{ org, role: "OWNER" }], // requireTeamBySlug
          [targetUser], // target user lookup
          [], // not already a member
        ],
        returningQueue: [[insertedMember]],
      });

      const okRes = await okApp.request("/teams/acme-corp/members", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "bob@example.com", role: "viewer" }),
      });
      const okJson = (await okRes.json()) as {
        success: boolean;
        data: { member: OrganizationMember & { user: { username: string } } };
      };

      expect(okRes.status).toBe(StatusCodes.CREATED);
      expect(okJson.data.member.role).toBe("VIEWER");
      expect(okJson.data.member.user.username).toBe("bob");

      // Missing user -> 404
      const { app: notFoundApp } = createTestApp(caller, {
        selectQueue: [[{ org, role: "OWNER" }], []],
      });
      const notFoundRes = await notFoundApp.request("/teams/acme-corp/members", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ usernameOrEmail: "ghost" }),
      });
      expect(notFoundRes.status).toBe(StatusCodes.NOT_FOUND);

      // Already a member -> 409
      const { app: conflictApp } = createTestApp(caller, {
        selectQueue: [
          [{ org, role: "OWNER" }],
          [targetUser],
          [insertedMember],
        ],
      });
      const conflictRes = await conflictApp.request("/teams/acme-corp/members", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "bob" }),
      });
      expect(conflictRes.status).toBe(StatusCodes.CONFLICT);

      // Invalid role / missing identifier -> 422
      const invalidRes = await okApp.request("/teams/acme-corp/members", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: "SUPERADMIN" }),
      });
      expect(invalidRes.status).toBe(StatusCodes.UNPROCESSABLE_ENTITY);

      // Non-owner cannot add members -> 403
      const { app: memberApp } = createTestApp(caller, {
        selectQueue: [[{ org, role: "MEMBER" }]],
      });
      const forbiddenRes = await memberApp.request("/teams/acme-corp/members", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "bob" }),
      });
      expect(forbiddenRes.status).toBe(StatusCodes.FORBIDDEN);
    });

    it("PATCH /teams/:teamSlug/members/:memberId updates role for OWNER and enforces 403/404", async () => {
      const caller = makeUser();
      const org = makeOrg();
      const updatedMember = makeMember({
        id: "member-2",
        userId: "user-2",
        role: "OWNER",
      });

      const { app: okApp } = createTestApp(caller, {
        selectQueue: [[{ org, role: "OWNER" }]],
        returningQueue: [[updatedMember]],
      });
      const okRes = await okApp.request("/teams/acme-corp/members/member-2", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: "OWNER" }),
      });
      const okJson = (await okRes.json()) as {
        success: boolean;
        data: { member: OrganizationMember };
      };
      expect(okRes.status).toBe(StatusCodes.OK);
      expect(okJson.data.member.role).toBe("OWNER");

      // Non-owner -> 403
      const { app: forbiddenApp } = createTestApp(caller, {
        selectQueue: [[{ org, role: "MEMBER" }]],
      });
      const forbiddenRes = await forbiddenApp.request(
        "/teams/acme-corp/members/member-2",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ role: "VIEWER" }),
        },
      );
      expect(forbiddenRes.status).toBe(StatusCodes.FORBIDDEN);

      // Target member missing -> 404
      const { app: missingMemberApp } = createTestApp(caller, {
        selectQueue: [[{ org, role: "OWNER" }]],
        returningQueue: [[]],
      });
      const missingRes = await missingMemberApp.request(
        "/teams/acme-corp/members/missing",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ role: "VIEWER" }),
        },
      );
      expect(missingRes.status).toBe(StatusCodes.NOT_FOUND);
    });

    it("DELETE /teams/:teamSlug/members/:memberId enforces owner/self RBAC and prevents removing sole owner", async () => {
      const caller = makeUser({ id: "user-1" });
      const org = makeOrg();
      const otherMember = makeMember({
        id: "member-2",
        userId: "user-2",
        role: "MEMBER",
      });
      const selfOwner = makeMember({
        id: "member-1",
        userId: "user-1",
        role: "OWNER",
      });

      // Owner removes another member -> 200
      const { app: ownerApp } = createTestApp(caller, {
        selectQueue: [[{ org, role: "OWNER" }], [otherMember]],
      });
      const okRes = await ownerApp.request("/teams/acme-corp/members/member-2", {
        method: "DELETE",
      });
      expect(okRes.status).toBe(StatusCodes.OK);

      // Member removes themselves -> 200
      const { app: selfApp } = createTestApp(
        makeUser({ id: "user-2" }),
        {
          selectQueue: [[{ org, role: "MEMBER" }], [otherMember]],
        },
      );
      const selfRes = await selfApp.request("/teams/acme-corp/members/member-2", {
        method: "DELETE",
      });
      expect(selfRes.status).toBe(StatusCodes.OK);

      // Non-owner tries to remove someone else -> 403
      const { app: forbiddenApp } = createTestApp(caller, {
        selectQueue: [[{ org, role: "MEMBER" }], [otherMember]],
      });
      const forbiddenRes = await forbiddenApp.request(
        "/teams/acme-corp/members/member-2",
        { method: "DELETE" },
      );
      expect(forbiddenRes.status).toBe(StatusCodes.FORBIDDEN);

      // Sole owner cannot be removed -> 400
      const { app: soleOwnerApp } = createTestApp(caller, {
        selectQueue: [
          [{ org, role: "OWNER" }],
          [selfOwner],
          [selfOwner], // only 1 owner
        ],
      });
      const soleRes = await soleOwnerApp.request(
        "/teams/acme-corp/members/member-1",
        { method: "DELETE" },
      );
      expect(soleRes.status).toBe(StatusCodes.BAD_REQUEST);
    });
  });

  describe("Slice 3: Project Listing & Creation", () => {
    it("GET /teams/:teamSlug/projects returns team projects with repository count and status", async () => {
      const caller = makeUser();
      const org = makeOrg();
      const now = new Date("2026-01-01T00:00:00.000Z");
      const proj: Project = {
        id: "proj-1",
        organizationId: org.id,
        name: "Core API",
        slug: "core-api",
        description: "Backend",
        createdAt: now,
        updatedAt: now,
      };
      const repo: ConnectedRepository = {
        id: "repo-1",
        installationId: "inst-1",
        userId: caller.id,
        projectId: proj.id,
        githubRepoId: "999",
        name: "core-api",
        fullName: "acme/core-api",
        isPrivate: true,
        htmlUrl: "https://github.com/acme/core-api",
        defaultBranch: "main",
        rootDirectory: null,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      };
      const job: IndexJob = {
        id: "job-1",
        projectId: proj.id,
        repositoryId: repo.id,
        type: "FULL_INDEX",
        branch: "main",
        baseCommitSha: null,
        targetCommitSha: "abc1234",
        status: "COMPLETED",
        progress: 100,
        stage: "DONE",
        stats: null,
        error: null,
        startedAt: now,
        completedAt: now,
        createdAt: now,
      };

      const { app } = createTestApp(caller, {
        selectQueue: [
          [{ org, role: "MEMBER" }], // requireTeamBySlug
          [proj], // team projects
          [repo], // active repos for proj-1
          [job], // latest build for proj-1
        ],
      });

      const res = await app.request("/teams/acme-corp/projects");
      const json = (await res.json()) as {
        success: boolean;
        data: {
          team: Organization;
          projects: Array<
            Project & { repositoryCount: number; status: string }
          >;
        };
      };

      expect(res.status).toBe(StatusCodes.OK);
      expect(json.success).toBe(true);
      expect(json.data.team.slug).toBe("acme-corp");
      expect(json.data.projects).toHaveLength(1);
      expect(json.data.projects[0]?.repositoryCount).toBe(1);
      expect(json.data.projects[0]?.status).toBe("READY");
    });

    it("POST /teams/:teamSlug/projects creates a project and validates input", async () => {
      const caller = makeUser();
      const org = makeOrg();
      const now = new Date("2026-01-01T00:00:00.000Z");
      const createdProj: Project = {
        id: "proj-2",
        organizationId: org.id,
        name: "Web App",
        slug: "web-app",
        description: "Frontend",
        createdAt: now,
        updatedAt: now,
      };

      const { app } = createTestApp(caller, {
        selectQueue: [
          [{ org, role: "MEMBER" }], // requireTeamBySlug
          [], // no existing project with slug
        ],
        returningQueue: [[createdProj]],
      });

      const okRes = await app.request("/teams/acme-corp/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Web App", description: "Frontend" }),
      });
      const okJson = (await okRes.json()) as {
        success: boolean;
        data: { project: Project };
      };

      expect(okRes.status).toBe(StatusCodes.CREATED);
      expect(okJson.success).toBe(true);
      expect(okJson.data.project.slug).toBe("web-app");

      const invalidRes = await app.request("/teams/acme-corp/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "" }),
      });
      expect(invalidRes.status).toBe(StatusCodes.UNPROCESSABLE_ENTITY);
    });
  });
});
