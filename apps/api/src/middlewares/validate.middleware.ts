import type { MiddlewareHandler } from "hono";
import type { z } from "zod";
import { ValidationError } from "@/utils/app-error";

export interface ValidationFieldIssue {
  field: string;
  message: string;
  code: string;
}

export interface ValidatedBodyVariables<T> {
  validatedBody: T;
}

export interface ValidatedQueryVariables<T> {
  validatedQuery: T;
}

export interface ValidatedParamsVariables<T> {
  validatedParams: T;
}

function formatZodIssues(issues: z.core.$ZodIssue[]): ValidationFieldIssue[] {
  return issues.map((issue) => ({
    field: issue.path.length > 0 ? issue.path.join(".") : "_root",
    message: issue.message,
    code: issue.code,
  }));
}

function parseOrThrow<T>(
  schema: z.ZodType<T>,
  input: unknown,
  message: string,
): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new ValidationError(message, formatZodIssues(result.error.issues));
  }
  return result.data;
}

/**
 * Validates the JSON request body against a Zod schema and attaches `validatedBody` to context.
 */
export function validateBody<T>(
  schema: z.ZodType<T>,
): MiddlewareHandler<{ Variables: ValidatedBodyVariables<T> }> {
  return async (c, next) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      throw new ValidationError("Invalid JSON request body", [
        {
          field: "_body",
          message: "Request body must be valid JSON",
          code: "invalid_json",
        },
      ]);
    }

    const parsed = parseOrThrow(schema, rawBody, "Validation failed");
    c.set("validatedBody", parsed);
    await next();
  };
}

/**
 * Validates query parameters against a Zod schema and attaches `validatedQuery` to context.
 */
export function validateQuery<T>(
  schema: z.ZodType<T>,
): MiddlewareHandler<{ Variables: ValidatedQueryVariables<T> }> {
  return async (c, next) => {
    const parsed = parseOrThrow(
      schema,
      c.req.query(),
      "Query validation failed",
    );
    c.set("validatedQuery", parsed);
    await next();
  };
}

/**
 * Validates route path parameters against a Zod schema and attaches `validatedParams` to context.
 */
export function validateParams<T>(
  schema: z.ZodType<T>,
): MiddlewareHandler<{ Variables: ValidatedParamsVariables<T> }> {
  return async (c, next) => {
    const parsed = parseOrThrow(
      schema,
      c.req.param(),
      "Path parameter validation failed",
    );
    c.set("validatedParams", parsed);
    await next();
  };
}
