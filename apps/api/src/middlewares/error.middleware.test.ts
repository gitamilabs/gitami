import { describe, expect, it } from "bun:test";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { StatusCodes } from "http-status-codes";
import {
  AppError,
  ExternalServiceError,
  ValidationError,
} from "@/utils/app-error";
import {
  createErrorHandler,
  createNotFoundHandler,
  type ErrorLogger,
} from "@/middlewares/error.middleware";

function createMockLogger(): {
  logger: ErrorLogger;
  warns: Array<{ message: string; meta?: Record<string, unknown> }>;
  errors: Array<{ message: string; meta?: Record<string, unknown> }>;
} {
  const warns: Array<{ message: string; meta?: Record<string, unknown> }> = [];
  const errors: Array<{ message: string; meta?: Record<string, unknown> }> = [];

  return {
    warns,
    errors,
    logger: {
      warn(message: string, meta?: Record<string, unknown>) {
        warns.push({ message, meta });
      },
      error(message: string, meta?: Record<string, unknown>) {
        errors.push({ message, meta });
      },
    },
  };
}

describe("Global Error & NotFound Middleware", () => {
  it("maps operational AppError with stack in development and omits stack in production", async () => {
    const devLog = createMockLogger();
    const devApp = new Hono();
    devApp.get("/validate", () => {
      throw new ValidationError("Validation failed", [
        { field: "name", message: "Required" },
      ]);
    });
    devApp.onError(
      createErrorHandler({ nodeEnv: "development", logger: devLog.logger }),
    );

    const devRes = await devApp.request("/validate");
    expect(devRes.status).toBe(StatusCodes.UNPROCESSABLE_ENTITY);
    const devBody = (await devRes.json()) as {
      success: boolean;
      error: Record<string, unknown>;
    };
    expect(devBody.success).toBe(false);
    expect(devBody.error.code).toBe("VALIDATION_ERROR");
    expect(devBody.error.message).toBe("Validation failed");
    expect(devBody.error.details).toEqual([
      { field: "name", message: "Required" },
    ]);
    expect(typeof devBody.error.stack).toBe("string");
    expect(devLog.warns).toHaveLength(1);

    const prodLog = createMockLogger();
    const prodApp = new Hono();
    prodApp.get("/validate", () => {
      throw new ValidationError("Validation failed", [
        { field: "name", message: "Required" },
      ]);
    });
    prodApp.onError(
      createErrorHandler({ nodeEnv: "production", logger: prodLog.logger }),
    );

    const prodRes = await prodApp.request("/validate");
    expect(prodRes.status).toBe(StatusCodes.UNPROCESSABLE_ENTITY);
    const prodBody = (await prodRes.json()) as {
      success: boolean;
      error: Record<string, unknown>;
    };
    expect(prodBody).toEqual({
      success: false,
      error: {
        code: "VALIDATION_ERROR",
        message: "Validation failed",
        details: [{ field: "name", message: "Required" }],
      },
    });
    expect("stack" in prodBody.error).toBe(false);
  });

  it("logs 5xx AppError via error level and sanitizes non-operational AppError in production", async () => {
    const prodLog = createMockLogger();
    const app = new Hono();
    app.get("/external", () => {
      throw new ExternalServiceError("Upstream AI timeout");
    });
    app.get("/non-op", () => {
      throw new AppError("Sensitive internal failure", {
        statusCode: StatusCodes.INTERNAL_SERVER_ERROR,
        code: "INTERNAL_BUG",
        isOperational: false,
        details: { sql: "SELECT * FROM users" },
      });
    });
    app.onError(
      createErrorHandler({ nodeEnv: "production", logger: prodLog.logger }),
    );

    const extRes = await app.request("/external");
    expect(extRes.status).toBe(StatusCodes.BAD_GATEWAY);
    expect(await extRes.json()).toEqual({
      success: false,
      error: {
        code: "EXTERNAL_SERVICE_ERROR",
        message: "Upstream AI timeout",
      },
    });
    expect(prodLog.errors).toHaveLength(1);

    const nonOpRes = await app.request("/non-op");
    expect(nonOpRes.status).toBe(StatusCodes.INTERNAL_SERVER_ERROR);
    const nonOpBody = (await nonOpRes.json()) as {
      success: boolean;
      error: Record<string, unknown>;
    };
    expect(nonOpBody).toEqual({
      success: false,
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message: "Internal Server Error",
      },
    });
    expect("details" in nonOpBody.error).toBe(false);
    expect("stack" in nonOpBody.error).toBe(false);
    expect(prodLog.errors).toHaveLength(2);
  });

  it("handles Hono HTTPException in development and production", async () => {
    const devLog = createMockLogger();
    const devApp = new Hono();
    devApp.get("/forbidden", () => {
      throw new HTTPException(StatusCodes.FORBIDDEN, {
        message: "Forbidden action",
      });
    });
    devApp.onError(
      createErrorHandler({ nodeEnv: "development", logger: devLog.logger }),
    );

    const devRes = await devApp.request("/forbidden");
    expect(devRes.status).toBe(StatusCodes.FORBIDDEN);
    const devBody = (await devRes.json()) as {
      success: boolean;
      error: Record<string, unknown>;
    };
    expect(devBody.success).toBe(false);
    expect(devBody.error.code).toBe("HTTP_EXCEPTION");
    expect(devBody.error.message).toBe("Forbidden action");
    expect(typeof devBody.error.stack).toBe("string");
    expect(devLog.warns).toHaveLength(1);

    const prodLog = createMockLogger();
    const prodApp = new Hono();
    prodApp.get("/boom", () => {
      throw new HTTPException(StatusCodes.INTERNAL_SERVER_ERROR, {
        message: "Sensitive internal detail",
      });
    });
    prodApp.onError(
      createErrorHandler({ nodeEnv: "production", logger: prodLog.logger }),
    );

    const prodRes = await prodApp.request("/boom");
    expect(prodRes.status).toBe(StatusCodes.INTERNAL_SERVER_ERROR);
    expect(await prodRes.json()).toEqual({
      success: false,
      error: {
        code: "HTTP_EXCEPTION",
        message: "Internal Server Error",
      },
    });
    expect(prodLog.errors).toHaveLength(1);
  });

  it("exposes unknown error message and stack in development, and sanitizes in production", async () => {
    const devLog = createMockLogger();
    const devApp = new Hono();
    devApp.get("/crash", () => {
      throw new Error("postgres://user:secret@db:5432 failed");
    });
    devApp.onError(
      createErrorHandler({ nodeEnv: "development", logger: devLog.logger }),
    );

    const devRes = await devApp.request("/crash");
    expect(devRes.status).toBe(StatusCodes.INTERNAL_SERVER_ERROR);
    const devBody = (await devRes.json()) as {
      success: boolean;
      error: Record<string, unknown>;
    };
    expect(devBody.success).toBe(false);
    expect(devBody.error.code).toBe("INTERNAL_SERVER_ERROR");
    expect(devBody.error.message).toBe("postgres://user:secret@db:5432 failed");
    expect(typeof devBody.error.stack).toBe("string");
    expect(devLog.errors).toHaveLength(1);

    const prodLog = createMockLogger();
    const prodApp = new Hono();
    prodApp.get("/crash", () => {
      throw new Error("postgres://user:secret@db:5432 failed");
    });
    prodApp.onError(
      createErrorHandler({ nodeEnv: "production", logger: prodLog.logger }),
    );

    const prodRes = await prodApp.request("/crash");
    expect(prodRes.status).toBe(StatusCodes.INTERNAL_SERVER_ERROR);
    const prodBody = (await prodRes.json()) as {
      success: boolean;
      error: Record<string, unknown>;
    };
    expect(prodBody).toEqual({
      success: false,
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message: "Internal Server Error",
      },
    });
    expect("stack" in prodBody.error).toBe(false);
    expect(prodLog.errors).toHaveLength(1);
  });

  it("returns standardized ApiResponse 404 payload from notFound handler", async () => {
    const app = new Hono();
    app.notFound(createNotFoundHandler());

    const res = await app.request("/api/v1/does-not-exist", { method: "POST" });
    expect(res.status).toBe(StatusCodes.NOT_FOUND);
    expect(await res.json()).toEqual({
      success: false,
      error: {
        code: "NOT_FOUND",
        message: "Route not found: POST /api/v1/does-not-exist",
      },
    });
  });
});
