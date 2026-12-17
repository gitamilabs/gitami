import { StatusCodes } from "http-status-codes";

export interface AppErrorOptions {
  statusCode?: StatusCodes;
  code?: string;
  isOperational?: boolean;
  details?: unknown;
}

/**
 * Base operational error class carrying HTTP status, machine-readable error code,
 * operational flag, and optional structured details.
 */
export class AppError extends Error {
  readonly statusCode: StatusCodes;
  readonly code: string;
  readonly isOperational: boolean;
  readonly details?: unknown;

  constructor(message: string, options: AppErrorOptions = {}) {
    super(message);
    this.name = new.target.name;
    this.statusCode = options.statusCode ?? StatusCodes.INTERNAL_SERVER_ERROR;
    this.code = options.code ?? "INTERNAL_SERVER_ERROR";
    this.isOperational = options.isOperational ?? true;
    this.details = options.details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class BadRequestError extends AppError {
  constructor(
    message = "Bad Request",
    details?: unknown,
    code = "BAD_REQUEST",
  ) {
    super(message, {
      statusCode: StatusCodes.BAD_REQUEST,
      code,
      isOperational: true,
      details,
    });
  }
}

export class UnauthorizedError extends AppError {
  constructor(
    message = "Unauthorized",
    details?: unknown,
    code = "UNAUTHORIZED",
  ) {
    super(message, {
      statusCode: StatusCodes.UNAUTHORIZED,
      code,
      isOperational: true,
      details,
    });
  }
}

export class ForbiddenError extends AppError {
  constructor(
    message = "Forbidden",
    details?: unknown,
    code = "FORBIDDEN",
  ) {
    super(message, {
      statusCode: StatusCodes.FORBIDDEN,
      code,
      isOperational: true,
      details,
    });
  }
}

export class NotFoundError extends AppError {
  constructor(
    message = "Resource not found",
    details?: unknown,
    code = "NOT_FOUND",
  ) {
    super(message, {
      statusCode: StatusCodes.NOT_FOUND,
      code,
      isOperational: true,
      details,
    });
  }
}

export class ConflictError extends AppError {
  constructor(
    message = "Resource conflict",
    details?: unknown,
    code = "CONFLICT",
  ) {
    super(message, {
      statusCode: StatusCodes.CONFLICT,
      code,
      isOperational: true,
      details,
    });
  }
}

export class ValidationError extends AppError {
  constructor(
    message = "Validation failed",
    details?: unknown,
    code = "VALIDATION_ERROR",
  ) {
    super(message, {
      statusCode: StatusCodes.UNPROCESSABLE_ENTITY,
      code,
      isOperational: true,
      details,
    });
  }
}

export class ExternalServiceError extends AppError {
  constructor(
    message = "External service error",
    details?: unknown,
    code = "EXTERNAL_SERVICE_ERROR",
  ) {
    super(message, {
      statusCode: StatusCodes.BAD_GATEWAY,
      code,
      isOperational: true,
      details,
    });
  }
}

export class ServiceUnavailableError extends AppError {
  constructor(
    message = "Service unavailable",
    details?: unknown,
    code = "SERVICE_UNAVAILABLE",
  ) {
    super(message, {
      statusCode: StatusCodes.SERVICE_UNAVAILABLE,
      code,
      isOperational: true,
      details,
    });
  }
}
