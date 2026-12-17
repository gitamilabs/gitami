export {
  API_BASE_URL,
  ApiClientError,
  apiClient,
  apiStream,
  registerUnauthorizedHandler,
  type ApiClientOptions,
  type ApiStreamOptions,
  type HttpMethod,
} from "./client";

export { authApi } from "./auth.api";
export { teamsApi } from "./teams.api";
export { projectsApi, type ProjectDetailsResponse } from "./projects.api";
export { buildsApi, type UpdateBuildInput } from "./builds.api";
export { githubApi } from "./github.api";
export {
  prApi,
  prsApi,
  type IngestLinkInput,
  type UpdatePRIssueInput,
} from "./prs.api";
export {
  aiApi,
  intelligenceApi,
  type AnalyzeIssueParams,
  type ExecuteCodeFixParams,
  type GenerateDocParams,
  type InvestigateParams,
  type PlanCodeFixParams,
} from "./intelligence.api";
