import type { ApiErrorEnvelope, ApiResponseEnvelope, ApiSuccessEnvelope } from "../types";

export const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000/api/v1";

type UnauthorizedHandler = () => void;

let unauthorizedHandler: UnauthorizedHandler | null = null;

/**
 * Registers a callback invoked whenever `apiClient` or `apiStream` receives
 * an HTTP 401 Unauthorized response.
 */
export function registerUnauthorizedHandler(
  handler: UnauthorizedHandler | null,
): void {
  unauthorizedHandler = handler;
}

/**
 * Structured error thrown by `apiClient` and `apiStream` when the API
 * returns a failure envelope or non-OK HTTP status.
 */
export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface ApiClientOptions {
  method?: HttpMethod;
  token?: string | null;
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  baseUrl?: string;
  credentials?: RequestCredentials;
}

export interface ApiStreamOptions<TEvent = unknown>
  extends Omit<ApiClientOptions, "method"> {
  onEvent: (event: TEvent) => void;
}

function buildUrl(path: string, baseUrl: string): string {
  if (path.startsWith("http://") || path.startsWith("https://")) {
    return path;
  }
  const normalizedBase = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return `${normalizedBase}${normalizedPath}`;
}

/**
 * Serializes defined query parameters into a `?key=value` suffix (or `""`).
 */
export function buildQuery(
  params: Record<string, string | number | boolean | undefined>,
): string {
  const searchParams = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") {
      searchParams.set(key, String(value));
    }
  }
  const serialized = searchParams.toString();
  return serialized ? `?${serialized}` : "";
}

function buildHeaders(
  token: string | null | undefined,
  hasBody: boolean,
  customHeaders?: Record<string, string>,
): Record<string, string> {
  const headers: Record<string, string> = {
    ...(hasBody ? { "Content-Type": "application/json" } : {}),
    ...customHeaders,
  };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  return headers;
}

function isApiErrorEnvelope(value: unknown): value is ApiErrorEnvelope {
  if (
    typeof value !== "object" ||
    value === null ||
    !("success" in value) ||
    (value as { success: unknown }).success !== false ||
    !("error" in value)
  ) {
    return false;
  }
  const err = (value as { error: unknown }).error;
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    typeof (err as { code: unknown }).code === "string" &&
    "message" in err &&
    typeof (err as { message: unknown }).message === "string"
  );
}

function toApiClientError(status: number, envelope: ApiErrorEnvelope): ApiClientError {
  return new ApiClientError(
    status,
    envelope.error.code,
    envelope.error.message,
    envelope.error.details,
  );
}

function isApiSuccessEnvelope<T>(value: unknown): value is ApiSuccessEnvelope<T> {
  return (
    typeof value === "object" &&
    value !== null &&
    "success" in value &&
    (value as { success: unknown }).success === true &&
    "data" in value
  );
}

async function parseErrorFromResponse(response: Response): Promise<ApiClientError> {
  const text = await response.text().catch(() => "");
  if (text) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (isApiErrorEnvelope(parsed)) {
        return toApiClientError(response.status, parsed);
      }
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        "message" in parsed &&
        typeof (parsed as { message: unknown }).message === "string"
      ) {
        return new ApiClientError(
          response.status,
          "HTTP_ERROR",
          (parsed as { message: string }).message,
        );
      }
    } catch {
      // Plain text response body
    }
    return new ApiClientError(response.status, "HTTP_ERROR", text);
  }
  return new ApiClientError(
    response.status,
    "HTTP_ERROR",
    `Request failed with status ${response.status}`,
  );
}

async function performRequest(
  path: string,
  options: ApiClientOptions,
): Promise<Response> {
  const {
    method = "GET",
    token,
    body,
    headers,
    signal,
    baseUrl = API_BASE_URL,
    credentials,
  } = options;

  const hasBody = body !== undefined;
  const response = await fetch(buildUrl(path, baseUrl), {
    method,
    headers: buildHeaders(token, hasBody, headers),
    ...(hasBody ? { body: JSON.stringify(body) } : {}),
    ...(signal ? { signal } : {}),
    ...(credentials ? { credentials } : {}),
  });

  if (!response.ok) {
    if (response.status === 401) {
      unauthorizedHandler?.();
    }
    throw await parseErrorFromResponse(response);
  }

  return response;
}

/**
 * Core HTTP client for `apps/api`. Attaches Bearer auth, unwraps the
 * `{ success, data, error }` envelope, and throws `ApiClientError` on failure.
 */
export async function apiClient<T>(
  path: string,
  options: ApiClientOptions = {},
): Promise<T> {
  const response = await performRequest(path, options);

  if (response.status === 204) {
    return undefined as T;
  }

  const parsed = (await response.json()) as ApiResponseEnvelope<T>;
  if (isApiSuccessEnvelope<T>(parsed)) {
    return parsed.data;
  }

  if (isApiErrorEnvelope(parsed)) {
    throw toApiClientError(response.status, parsed);
  }

  throw new ApiClientError(
    response.status,
    "INVALID_RESPONSE",
    "Unexpected API response format",
  );
}

/**
 * Executes a streaming SSE `POST` request, forwarding `AbortSignal`, throwing
 * `ApiClientError` on non-OK responses, and invoking `onEvent` per parsed frame.
 */
export async function apiStream<TEvent = unknown>(
  path: string,
  options: ApiStreamOptions<TEvent>,
): Promise<void> {
  const { onEvent, ...requestOptions } = options;
  const response = await performRequest(path, {
    ...requestOptions,
    method: "POST",
  });

  if (!response.body) {
    throw new ApiClientError(
      response.status,
      "STREAM_UNAVAILABLE",
      "ReadableStream not supported in response body",
    );
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const processFrames = (frames: string[]): void => {
    for (const frame of frames) {
      for (const line of frame.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const jsonStr = trimmed.replace(/^data:\s*/, "");
        if (!jsonStr || jsonStr === "[DONE]") continue;
        try {
          onEvent(JSON.parse(jsonStr) as TEvent);
        } catch (err) {
          console.warn("Failed to parse SSE event data:", jsonStr, err);
        }
      }
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split(/\r?\n\r?\n/);
    buffer = frames.pop() ?? "";
    processFrames(frames);
  }

  buffer += decoder.decode();
  if (buffer.trim()) {
    processFrames([buffer]);
  }
}
