import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { StatusCodes } from "http-status-codes";

export interface SuccessEnvelope<T> {
  success: true;
  data: T;
  message?: string;
}

export interface ErrorDetail {
  code: string;
  message: string;
  details?: unknown;
  stack?: string;
}

export interface ErrorEnvelope {
  success: false;
  error: ErrorDetail;
}

export interface ApiErrorParams extends ErrorDetail {
  statusCode?: StatusCodes;
}

/**
 * Canonical API response builder producing standardized success and error envelopes.
 */
export class ApiResponse {
  static ok<T>(
    c: Context,
    data: T,
    message?: string,
    statusCode: StatusCodes = StatusCodes.OK,
  ) {
    const body: SuccessEnvelope<T> = {
      success: true,
      data,
      ...(message !== undefined ? { message } : {}),
    };
    return c.json(body, statusCode as ContentfulStatusCode);
  }

  static created<T>(c: Context, data: T, message?: string) {
    return ApiResponse.ok(c, data, message, StatusCodes.CREATED);
  }

  static noContent(c: Context) {
    return c.body(null, StatusCodes.NO_CONTENT);
  }

  static error(c: Context, params: ApiErrorParams) {
    const {
      statusCode = StatusCodes.INTERNAL_SERVER_ERROR,
      code,
      message,
      details,
      stack,
    } = params;

    const errorDetail: ErrorDetail = {
      code,
      message,
      ...(details !== undefined ? { details } : {}),
      ...(stack !== undefined ? { stack } : {}),
    };

    const body: ErrorEnvelope = {
      success: false,
      error: errorDetail,
    };

    return c.json(body, statusCode as ContentfulStatusCode);
  }
}
