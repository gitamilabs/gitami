import { env } from "@/configs/env";

export const INTERNAL_AUTH_HEADER = "X-Gitami-Internal-Auth";
export const DEFAULT_MAX_DRIFT_MS = 60000;

export interface InternalAuthOptions {
  secret?: string;
  timestamp?: number | string;
  method?: string;
  path?: string;
  query?: string;
  body?: string | Uint8Array | ArrayBuffer | null;
}

export interface VerifyInternalAuthOptions {
  secret?: string;
  maxDriftMs?: number;
  currentTime?: number;
  method?: string;
  path?: string;
  query?: string;
  body?: string | Uint8Array | ArrayBuffer | null;
}

async function sha256Hex(body?: string | Uint8Array | ArrayBuffer | null): Promise<string> {
  let bytes: Uint8Array;
  if (!body) {
    bytes = new Uint8Array(0);
  } else if (typeof body === "string") {
    bytes = new TextEncoder().encode(body);
  } else if (body instanceof ArrayBuffer) {
    bytes = new Uint8Array(body);
  } else {
    bytes = body;
  }
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

const DEV_INTERNAL_API_SECRET = "gitami_dev_internal_api_secret_default_32bytes";

function canonicalizePath(path?: string): string {
  if (!path) return "";
  try {
    // Single-pass percent-decode so Bun's URL.pathname (e.g. %2F) matches ASGI scope["raw_path"] decoding.
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * Canonicalizes a query string by sorting RFC-3986 encoded `(key, value)` pairs.
 * Matches Python `urllib.parse.parse_qsl` + `quote(safe="-_.~")` byte-for-byte.
 */
export function canonicalizeQuery(query?: string): string {
  if (!query) return "";
  const trimmed = query.startsWith("?") ? query.slice(1) : query;
  if (!trimmed) return "";

  const params = new URLSearchParams(trimmed);
  const pairs: Array<[string, string]> = [];
  params.forEach((value, key) => {
    pairs.push([encodeRfc3986(key), encodeRfc3986(value)]);
  });
  pairs.sort((a, b) => {
    if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
    if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1;
    return 0;
  });
  return pairs.map(([k, v]) => `${k}=${v}`).join("&");
}

function buildCanonicalTarget(path?: string, query?: string): string {
  let rawPath = path ?? "";
  let rawQuery = query;

  const qIndex = rawPath.indexOf("?");
  if (qIndex !== -1) {
    if (rawQuery === undefined) {
      rawQuery = rawPath.slice(qIndex + 1);
    }
    rawPath = rawPath.slice(0, qIndex);
  }

  const normPath = canonicalizePath(rawPath);
  const normQuery = canonicalizeQuery(rawQuery);
  return normQuery ? `${normPath}?${normQuery}` : normPath;
}

async function buildSigningPayload(
  timestamp: string,
  method?: string,
  path?: string,
  body?: string | Uint8Array | ArrayBuffer | null,
  query?: string,
): Promise<string> {
  if (method === undefined && path === undefined && query === undefined) {
    return timestamp;
  }
  const normMethod = (method || "").toUpperCase();
  const normTarget = buildCanonicalTarget(path, query);
  const bodyHash = await sha256Hex(body);
  return `${timestamp}.${normMethod}.${normTarget}.${bodyHash}`;
}

export interface VerificationResult {
  valid: boolean;
  reason?: string;
}

/**
 * Resolves the internal API secret key from options or environment configuration.
 */
function resolveSecret(customSecret?: string): string {
  const isProd = process.env.NODE_ENV === "production" || env.NODE_ENV === "production";
  const candidate = customSecret ?? process.env.INTERNAL_API_SECRET ?? env.INTERNAL_API_SECRET;
  if (isProd) {
    if (!candidate || !candidate.trim() || candidate === DEV_INTERNAL_API_SECRET) {
      throw new Error(
        "INTERNAL_API_SECRET must be set to a non-default secret in production; refusing to fall back to development default.",
      );
    }
    return candidate;
  }
  return candidate && candidate.trim() ? candidate : DEV_INTERNAL_API_SECRET;
}

/**
 * Signs an internal service-to-service authentication token using HMAC-SHA256
 * via Web Crypto API. Produces a token formatted as `<timestamp>.<signature>`.
 */
export async function signInternalServiceToken(
  options: InternalAuthOptions = {},
): Promise<string> {
  const secret = resolveSecret(options.secret);
  const timestamp = (options.timestamp !== undefined ? options.timestamp : Date.now()).toString();

  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );

  const payload = await buildSigningPayload(
    timestamp,
    options.method,
    options.path,
    options.body,
    options.query,
  );
  const signatureBuffer = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(payload),
  );

  const signatureHex = Array.from(new Uint8Array(signatureBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  return `${timestamp}.${signatureHex}`;
}

/**
 * Verifies an internal service token against the shared secret and checks for
 * timestamp drift (replay protection).
 */
export async function verifyInternalServiceToken(
  token: string,
  options: VerifyInternalAuthOptions = {},
): Promise<VerificationResult> {
  if (!token || typeof token !== "string") {
    return { valid: false, reason: "Missing or invalid token string" };
  }

  const parts = token.split(".");
  if (parts.length !== 2) {
    return { valid: false, reason: "Malformed token format: expected <timestamp>.<signature>" };
  }

  const [timestampStr, providedSignature] = parts;
  if (!timestampStr || !providedSignature) {
    return { valid: false, reason: "Malformed token format: expected <timestamp>.<signature>" };
  }

  const timestampNum = parseInt(timestampStr, 10);
  if (isNaN(timestampNum) || !Number.isFinite(timestampNum) || timestampStr.trim() !== timestampNum.toString()) {
    return { valid: false, reason: "Invalid timestamp in token" };
  }

  const currentTime = options.currentTime ?? Date.now();
  const maxDriftMs = options.maxDriftMs ?? DEFAULT_MAX_DRIFT_MS;

  if (Math.abs(currentTime - timestampNum) > maxDriftMs) {
    return { valid: false, reason: `Token expired: drift exceeds ${maxDriftMs}ms (replay protection)` };
  }

  if (!/^[a-f0-9]{64}$/i.test(providedSignature)) {
    return { valid: false, reason: "Invalid signature format: expected 64-char hex string" };
  }

  const effectiveSecret = resolveSecret(options.secret);
  const encoder = new TextEncoder();

  const sigBytes = new Uint8Array(
    (providedSignature.match(/.{1,2}/g) || []).map((byte) => parseInt(byte, 16)),
  );

  try {
    const key = await crypto.subtle.importKey(
      "raw",
      encoder.encode(effectiveSecret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"],
    );

    const payload = await buildSigningPayload(
      timestampStr,
      options.method,
      options.path,
      options.body,
      options.query,
    );
    const isValid = await crypto.subtle.verify(
      "HMAC",
      key,
      sigBytes,
      encoder.encode(payload),
    );

    if (!isValid) {
      return { valid: false, reason: "Invalid internal service signature" };
    }

    return { valid: true };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return { valid: false, reason: `Verification error: ${message}` };
  }
}

/**
 * Returns HTTP headers containing the generated X-Gitami-Internal-Auth token.
 */
export async function getInternalAuthHeaders(
  options?: InternalAuthOptions,
): Promise<{ [INTERNAL_AUTH_HEADER]: string }> {
  const token = await signInternalServiceToken(options);
  return {
    [INTERNAL_AUTH_HEADER]: token,
  };
}

/**
 * Reusable HTTP client wrapper that injects X-Gitami-Internal-Auth header into outbound requests.
 */
export async function fetchWithInternalAuth(
  input: string | URL | Request,
  init: RequestInit = {},
  options?: InternalAuthOptions,
): Promise<Response> {
  const method = (init.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
  const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  let path = "";
  let query = "";
  try {
    const parsed = new URL(urlStr);
    path = parsed.pathname;
    query = parsed.search;
  } catch {
    const qIdx = urlStr.indexOf("?");
    if (qIdx !== -1) {
      path = urlStr.slice(0, qIdx);
      query = urlStr.slice(qIdx + 1);
    } else {
      path = urlStr;
    }
  }
  const body =
    typeof init.body === "string" || init.body instanceof Uint8Array || init.body instanceof ArrayBuffer
      ? init.body
      : null;

  const authHeaders = await getInternalAuthHeaders({
    ...options,
    method: options?.method ?? method,
    path: options?.path ?? path,
    query: options?.query !== undefined ? options.query : query,
    body: options?.body !== undefined ? options.body : body,
  });
  const headers = new Headers(init.headers);
  headers.set(INTERNAL_AUTH_HEADER, authHeaders[INTERNAL_AUTH_HEADER]);

  return fetch(input, {
    ...init,
    headers,
  });
}
