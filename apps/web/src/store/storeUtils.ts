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

/**
 * Races a shared in-flight promise against an individual caller's AbortSignal
 * so aborting one subscriber returns `onAbort()` for that caller without
 * canceling the shared fetch for other concurrent callers.
 */
export function awaitWithSignal<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
  onAbort: () => T,
): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.resolve(onAbort());
  }
  return new Promise<T>((resolve, reject) => {
    const handleAbort = () => {
      resolve(onAbort());
    };
    signal.addEventListener("abort", handleAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", handleAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener("abort", handleAbort);
        reject(err);
      },
    );
  });
}
