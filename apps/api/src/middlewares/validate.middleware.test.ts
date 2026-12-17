import { describe, expect, it } from "bun:test";
import { Hono } from "hono";
import { StatusCodes } from "http-status-codes";
import { z } from "zod";
import { createErrorHandler } from "@/middlewares/error.middleware";
import {
  validateBody,
  validateParams,
  validateQuery,
} from "@/middlewares/validate.middleware";

interface ValidationErrorBody {
  success: boolean;
  error: {
    code: string;
    message: string;
    details: Array<{ field: string; message: string; code: string }>;
  };
}

function createTestApp() {
  const app = new Hono();
  app.onError(
    createErrorHandler({
      nodeEnv: "production",
      logger: { warn: () => {}, error: () => {} },
    }),
  );
  return app;
}

describe("Zod Validation Middleware", () => {
  describe("validateBody", () => {
    const bodySchema = z.object({
      name: z.string().min(2),
      age: z.number().int().positive(),
    });

    it("parses valid JSON body and exposes typed validatedBody to handler", async () => {
      const app = createTestApp();
      app.post("/users", validateBody(bodySchema), (c) => {
        const body = c.get("validatedBody");
        return c.json({ success: true, data: body });
      });

      const res = await app.request("/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Ada", age: 30, extra: "stripped" }),
      });

      expect(res.status).toBe(StatusCodes.OK);
      expect(await res.json()).toEqual({
        success: true,
        data: { name: "Ada", age: 30 },
      });
    });

    it("throws ValidationError (422) with structured field issues on invalid payload", async () => {
      const app = createTestApp();
      app.post("/users", validateBody(bodySchema), (c) => {
        return c.json({ success: true, data: c.get("validatedBody") });
      });

      const res = await app.request("/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "A", age: -5 }),
      });

      expect(res.status).toBe(StatusCodes.UNPROCESSABLE_ENTITY);
      const body = (await res.json()) as ValidationErrorBody;
      expect(body.success).toBe(false);
      expect(body.error.code).toBe("VALIDATION_ERROR");
      expect(Array.isArray(body.error.details)).toBe(true);
      expect(body.error.details).toHaveLength(2);
      expect(body.error.details.map((d) => d.field)).toEqual(["name", "age"]);
    });

    it("throws ValidationError (422) on malformed JSON body", async () => {
      const app = createTestApp();
      app.post("/users", validateBody(bodySchema), (c) => {
        return c.json({ success: true });
      });

      const res = await app.request("/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{not valid json",
      });

      expect(res.status).toBe(StatusCodes.UNPROCESSABLE_ENTITY);
      const body = (await res.json()) as ValidationErrorBody;
      expect(body.success).toBe(false);
      expect(body.error.code).toBe("VALIDATION_ERROR");
      expect(body.error.details[0]?.field).toBe("_body");
      expect(body.error.details[0]?.code).toBe("invalid_json");
    });
  });

  describe("validateQuery", () => {
    const querySchema = z.object({
      page: z.coerce.number().int().min(1).default(1),
      search: z.string().min(1).optional(),
    });

    it("parses valid query params and exposes typed validatedQuery to handler", async () => {
      const app = createTestApp();
      app.get("/items", validateQuery(querySchema), (c) => {
        const query = c.get("validatedQuery");
        return c.json({ success: true, data: query });
      });

      const res = await app.request("/items?page=3&search=gitami");
      expect(res.status).toBe(StatusCodes.OK);
      expect(await res.json()).toEqual({
        success: true,
        data: { page: 3, search: "gitami" },
      });
    });

    it("throws ValidationError (422) with structured field issues on invalid query params", async () => {
      const app = createTestApp();
      app.get("/items", validateQuery(querySchema), (c) => {
        return c.json({ success: true });
      });

      const res = await app.request("/items?page=0");
      expect(res.status).toBe(StatusCodes.UNPROCESSABLE_ENTITY);
      const body = (await res.json()) as ValidationErrorBody;
      expect(body.success).toBe(false);
      expect(body.error.code).toBe("VALIDATION_ERROR");
      expect(body.error.details).toHaveLength(1);
      expect(body.error.details[0]?.field).toBe("page");
    });
  });

  describe("validateParams", () => {
    const paramsSchema = z.object({
      id: z.string().uuid(),
    });

    it("parses valid route params and exposes typed validatedParams to handler", async () => {
      const app = createTestApp();
      app.get("/projects/:id", validateParams(paramsSchema), (c) => {
        const params = c.get("validatedParams");
        return c.json({ success: true, data: params });
      });

      const id = "550e8400-e29b-41d4-a716-446655440000";
      const res = await app.request(`/projects/${id}`);
      expect(res.status).toBe(StatusCodes.OK);
      expect(await res.json()).toEqual({
        success: true,
        data: { id },
      });
    });

    it("throws ValidationError (422) with structured field issues on invalid route params", async () => {
      const app = createTestApp();
      app.get("/projects/:id", validateParams(paramsSchema), (c) => {
        return c.json({ success: true });
      });

      const res = await app.request("/projects/not-a-uuid");
      expect(res.status).toBe(StatusCodes.UNPROCESSABLE_ENTITY);
      const body = (await res.json()) as ValidationErrorBody;
      expect(body.success).toBe(false);
      expect(body.error.code).toBe("VALIDATION_ERROR");
      expect(body.error.details).toHaveLength(1);
      expect(body.error.details[0]?.field).toBe("id");
    });
  });
});
