import { env } from "@/configs/env";
import { aiCircuitBreaker } from "@/utils/circuit-breaker";
import { fetchWithInternalAuth, type InternalAuthOptions } from "@/utils/internal-auth";

export interface AIServiceFetchOptions extends InternalAuthOptions {
  /**
   * Set to false for long-running background streaming endpoints (e.g. /api/ingest, /api/reindex)
   * so slow repository indexing does not trip the interactive intelligence circuit breaker.
   * Defaults to true.
   */
  useCircuitBreaker?: boolean;
}

/**
 * Resolves the canonical base URL for the Python Intelligence Service.
 * Normalizes localhost to 127.0.0.1 to avoid IPv6 ::1 resolution mismatches in Bun/Node.
 */
export function getAIServiceUrl(): string {
  const raw =
    process.env.AI_SERVICE_URL || env.AI_SERVICE_URL || "http://127.0.0.1:8000";
  return raw.replace("localhost", "127.0.0.1").replace(/\/+$/, "");
}

/**
 * Single authoritative HTTP client seam for calling the Python Intelligence Service.
 * Always attaches timestamp-bounded HMAC-SHA256 internal auth headers (`X-Gitami-Internal-Auth`)
 * and guards interactive requests with the shared `aiCircuitBreaker`.
 */
export function fetchAIService(
  path: string,
  init: RequestInit = {},
  options: AIServiceFetchOptions = {},
): Promise<Response> {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const url = `${getAIServiceUrl()}${normalizedPath}`;
  const { useCircuitBreaker = true, ...authOptions } = options;

  const dispatch = () => fetchWithInternalAuth(url, init, authOptions);

  return useCircuitBreaker ? aiCircuitBreaker.execute(dispatch) : dispatch();
}
