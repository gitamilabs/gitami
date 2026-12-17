import { ApiClientError } from "../lib/api";

export const DEFAULT_CACHE_TTL_MS = 30_000;

export function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === "AbortError") ||
    (err instanceof Error && err.name === "AbortError")
  );
}

export function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiClientError) {
    return err.message || fallback;
  }
  if (err instanceof Error) {
    return err.message || fallback;
  }
  return fallback;
}

export function isCacheFresh(
  fetchedAt: number | undefined | null,
  ttlMs: number = DEFAULT_CACHE_TTL_MS,
): boolean {
  if (!fetchedAt) return false;
  return Date.now() - fetchedAt < ttlMs;
}
