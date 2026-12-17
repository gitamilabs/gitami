import type { Context, Next } from "hono";
import { StatusCodes } from "http-status-codes";
import { logger } from "@/utils/logger";

export interface HttpLogger {
  info: (message: string, meta?: Record<string, unknown>) => void;
  warn: (message: string, meta?: Record<string, unknown>) => void;
  error: (message: string, meta?: Record<string, unknown>) => void;
}

/**
 * Hono middleware that logs HTTP requests with method, path, status code, and duration.
 */
export function requestLogger(log: HttpLogger = logger) {
  return async (c: Context, next: Next): Promise<void> => {
    const start = performance.now();
    await next();
    const durationMs = Math.round(performance.now() - start);
    const status = c.res.status;
    const meta = {
      method: c.req.method,
      path: c.req.path,
      status,
      durationMs,
    };
    const message = `${c.req.method} ${c.req.path} ${status} (${durationMs}ms)`;

    if (status >= StatusCodes.INTERNAL_SERVER_ERROR) {
      log.error(message, meta);
    } else if (status >= StatusCodes.BAD_REQUEST) {
      log.warn(message, meta);
    } else {
      log.info(message, meta);
    }
  };
}
