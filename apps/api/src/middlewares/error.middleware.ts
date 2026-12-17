import type { Context, ErrorHandler, NotFoundHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import { StatusCodes } from "http-status-codes";
import { env, type Env } from "@/configs/env";
import { ApiResponse } from "@/utils/api-response";
import { AppError } from "@/utils/app-error";
import { logger as defaultLogger } from "@/utils/logger";

export interface ErrorLogger {
  warn: (message: string, meta?: Record<string, unknown>) => void;
  error: (message: string, meta?: Record<string, unknown>) => void;
}

export interface ErrorHandlerOptions {
  nodeEnv?: Env["NODE_ENV"];
  logger?: ErrorLogger;
}

function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

/**
 * Logs an error using the appropriate severity level based on HTTP status code.
 */
function logRequestError(
  log: ErrorLogger,
  c: Context,
  statusCode: number,
  err: Error,
): void {
  const meta: Record<string, unknown> = {
    method: c.req.method,
    path: c.req.path,
    statusCode,
    error: err.message,
  };

  if (statusCode >= StatusCodes.INTERNAL_SERVER_ERROR) {
    meta.stack = err.stack;
    log.error("Unhandled API Error", meta);
  } else {
    log.warn("Operational API Error", meta);
  }
}

/**
 * Creates the global Hono error handler that maps AppError, HTTPException,
 * and unexpected errors into the canonical ApiResponse envelope.
 */
export function createErrorHandler(
  options: ErrorHandlerOptions = {},
): ErrorHandler {
  const nodeEnv = options.nodeEnv ?? env.NODE_ENV;
  const log = options.logger ?? defaultLogger;
  const isDev = nodeEnv === "development";
  const isProd = nodeEnv === "production";

  return (err, c) => {
    if (err instanceof AppError) {
      logRequestError(log, c, err.statusCode, err);

      if (!err.isOperational && isProd) {
        return ApiResponse.error(c, {
          statusCode: StatusCodes.INTERNAL_SERVER_ERROR,
          code: "INTERNAL_SERVER_ERROR",
          message: "Internal Server Error",
        });
      }

      return ApiResponse.error(c, {
        statusCode: err.statusCode,
        code: err.code,
        message: err.message,
        details: err.details,
        stack: isDev ? err.stack : undefined,
      });
    }

    if (err instanceof HTTPException) {
      logRequestError(log, c, err.status, err);
      const hideDetails = isProd && err.status >= StatusCodes.INTERNAL_SERVER_ERROR;

      return ApiResponse.error(c, {
        statusCode: err.status as StatusCodes,
        code: "HTTP_EXCEPTION",
        message: hideDetails ? "Internal Server Error" : err.message,
        stack: isDev ? err.stack : undefined,
      });
    }

    const errorObj = toError(err);
    logRequestError(log, c, StatusCodes.INTERNAL_SERVER_ERROR, errorObj);

    return ApiResponse.error(c, {
      statusCode: StatusCodes.INTERNAL_SERVER_ERROR,
      code: "INTERNAL_SERVER_ERROR",
      message: isProd ? "Internal Server Error" : errorObj.message || "Internal Server Error",
      stack: isDev ? errorObj.stack : undefined,
    });
  };
}

/**
 * Creates the global Hono 404 Not Found handler returning a standardized ApiResponse.
 */
export function createNotFoundHandler(): NotFoundHandler {
  return (c) => {
    return ApiResponse.error(c, {
      statusCode: StatusCodes.NOT_FOUND,
      code: "NOT_FOUND",
      message: `Route not found: ${c.req.method} ${c.req.path}`,
    });
  };
}
