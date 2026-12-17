import { apiClient } from "./client";
import type { Project, Team, TeamMember, UpdateTeamInput } from "../types";

export const teamsApi = {
  getTeams: (token: string, signal?: AbortSignal): Promise<{ teams: Team[] }> =>
    apiClient<{ teams: Team[] }>("/teams", { token, signal }),

  createTeam: (token: string, name: string): Promise<{ team: Team }> =>
    apiClient<{ team: Team }>("/teams", {
      method: "POST",
      token,
      body: { name },
    }),

  getTeamBySlug: (
    token: string,
    teamSlug: string,
    signal?: AbortSignal,
  ): Promise<{ team: Team }> =>
    apiClient<{ team: Team }>(`/teams/${encodeURIComponent(teamSlug)}`, {
      token,
      signal,
    }),

  getTeamProjects: (
    token: string,
    teamSlug: string,
    signal?: AbortSignal,
  ): Promise<{ projects: Project[]; team: Team }> =>
    apiClient<{ projects: Project[]; team: Team }>(
      `/teams/${encodeURIComponent(teamSlug)}/projects`,
      { token, signal },
    ),

  createTeamProject: (
    token: string,
    teamSlug: string,
    name: string,
    description?: string,
  ): Promise<{ project: Project }> =>
    apiClient<{ project: Project }>(
      `/teams/${encodeURIComponent(teamSlug)}/projects`,
      {
        method: "POST",
        token,
        body: { name, description },
      },
    ),

  updateTeam: (
    token: string,
    teamSlug: string,
    updates: UpdateTeamInput,
  ): Promise<{ team: Team }> =>
    apiClient<{ team: Team }>(`/teams/${encodeURIComponent(teamSlug)}`, {
      method: "PATCH",
      token,
      body: updates,
    }),

  deleteTeam: (token: string, teamSlug: string): Promise<null> =>
    apiClient<null>(`/teams/${encodeURIComponent(teamSlug)}`, {
      method: "DELETE",
      token,
    }),

  getTeamMembers: (
    token: string,
    teamSlug: string,
    signal?: AbortSignal,
  ): Promise<{ members: TeamMember[] }> =>
    apiClient<{ members: TeamMember[] }>(
      `/teams/${encodeURIComponent(teamSlug)}/members`,
      { token, signal },
    ),

  addTeamMember: (
    token: string,
    teamSlug: string,
    usernameOrEmail: string,
    role: string = "MEMBER",
  ): Promise<{ member: TeamMember }> =>
    apiClient<{ member: TeamMember }>(
      `/teams/${encodeURIComponent(teamSlug)}/members`,
      {
        method: "POST",
        token,
        body: { usernameOrEmail, role },
      },
    ),

  updateTeamMemberRole: (
    token: string,
    teamSlug: string,
    memberId: string,
    role: string,
  ): Promise<{ member: TeamMember }> =>
    apiClient<{ member: TeamMember }>(
      `/teams/${encodeURIComponent(teamSlug)}/members/${encodeURIComponent(memberId)}`,
      {
        method: "PATCH",
        token,
        body: { role },
      },
    ),

  removeTeamMember: (
    token: string,
    teamSlug: string,
    memberId: string,
  ): Promise<null> =>
    apiClient<null>(
      `/teams/${encodeURIComponent(teamSlug)}/members/${encodeURIComponent(memberId)}`,
      {
        method: "DELETE",
        token,
      },
    ),
};
