import { describe, expect, it } from "bun:test";
import { StatusCodes } from "http-status-codes";
import {
  AppError,
  BadRequestError,
  ConflictError,
  ExternalServiceError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
  UnauthorizedError,
  ValidationError,
} from "@/utils/app-error";

describe("AppError hierarchy", () => {
  it("constructs base AppError with defaults and custom options", () => {
    const defaultErr = new AppError("Something failed");
    expect(defaultErr).toBeInstanceOf(Error);
    expect(defaultErr).toBeInstanceOf(AppError);
    expect(defaultErr.name).toBe("AppError");
    expect(defaultErr.message).toBe("Something failed");
    expect(defaultErr.statusCode).toBe(StatusCodes.INTERNAL_SERVER_ERROR);
    expect(defaultErr.code).toBe("INTERNAL_SERVER_ERROR");
    expect(defaultErr.isOperational).toBe(true);
    expect(defaultErr.details).toBeUndefined();

    const customErr = new AppError("Fatal config failure", {
      statusCode: StatusCodes.BAD_GATEWAY,
      code: "CONFIG_ERROR",
      isOperational: false,
      details: { key: "DB_URL" },
    });
    expect(customErr.statusCode).toBe(StatusCodes.BAD_GATEWAY);
    expect(customErr.code).toBe("CONFIG_ERROR");
    expect(customErr.isOperational).toBe(false);
    expect(customErr.details).toEqual({ key: "DB_URL" });
  });

  it("maps each HTTP/domain subclass to its canonical StatusCode and defaults", () => {
    const cases: Array<{
      instance: AppError;
      name: string;
      statusCode: StatusCodes;
      code: string;
      message: string;
      details?: unknown;
    }> = [
      {
        instance: new BadRequestError("Invalid payload", { field: "id" }),
        name: "BadRequestError",
        statusCode: StatusCodes.BAD_REQUEST,
        code: "BAD_REQUEST",
        message: "Invalid payload",
        details: { field: "id" },
      },
      {
        instance: new UnauthorizedError(),
        name: "UnauthorizedError",
        statusCode: StatusCodes.UNAUTHORIZED,
        code: "UNAUTHORIZED",
        message: "Unauthorized",
      },
      {
        instance: new ForbiddenError("Access denied"),
        name: "ForbiddenError",
        statusCode: StatusCodes.FORBIDDEN,
        code: "FORBIDDEN",
        message: "Access denied",
      },
      {
        instance: new NotFoundError("Project not found"),
        name: "NotFoundError",
        statusCode: StatusCodes.NOT_FOUND,
        code: "NOT_FOUND",
        message: "Project not found",
      },
      {
        instance: new ConflictError("Team already exists"),
        name: "ConflictError",
        statusCode: StatusCodes.CONFLICT,
        code: "CONFLICT",
        message: "Team already exists",
      },
      {
        instance: new ValidationError("Validation failed", [
          { path: ["name"], message: "Required" },
        ]),
        name: "ValidationError",
        statusCode: StatusCodes.UNPROCESSABLE_ENTITY,
        code: "VALIDATION_ERROR",
        message: "Validation failed",
        details: [{ path: ["name"], message: "Required" }],
      },
      {
        instance: new ExternalServiceError("AI service returned 502"),
        name: "ExternalServiceError",
        statusCode: StatusCodes.BAD_GATEWAY,
        code: "EXTERNAL_SERVICE_ERROR",
        message: "AI service returned 502",
      },
      {
        instance: new ServiceUnavailableError("Circuit breaker open"),
        name: "ServiceUnavailableError",
        statusCode: StatusCodes.SERVICE_UNAVAILABLE,
        code: "SERVICE_UNAVAILABLE",
        message: "Circuit breaker open",
      },
    ];

    for (const c of cases) {
      expect(c.instance).toBeInstanceOf(Error);
      expect(c.instance).toBeInstanceOf(AppError);
      expect(c.instance.name).toBe(c.name);
      expect(c.instance.statusCode).toBe(c.statusCode);
      expect(c.instance.code).toBe(c.code);
      expect(c.instance.message).toBe(c.message);
      expect(c.instance.isOperational).toBe(true);
      expect(c.instance.details).toEqual(c.details);
    }
  });
});
