import { describe, expect, it } from "bun:test";
import { Hono } from "hono";
import { StatusCodes } from "http-status-codes";
import { ApiResponse } from "@/utils/api-response";

describe("ApiResponse", () => {
  it("returns 200 OK with canonical success envelope and optional message", async () => {
    const app = new Hono();
    app.get("/items", (c) =>
      ApiResponse.ok(c, { items: ["a", "b"] }, "Fetched items"),
    );
    app.get("/plain", (c) => ApiResponse.ok(c, { id: 1 }));

    const resWithMsg = await app.request("/items");
    expect(resWithMsg.status).toBe(StatusCodes.OK);
    expect(await resWithMsg.json()).toEqual({
      success: true,
      data: { items: ["a", "b"] },
      message: "Fetched items",
    });

    const resPlain = await app.request("/plain");
    expect(resPlain.status).toBe(StatusCodes.OK);
    const plainBody = (await resPlain.json()) as Record<string, unknown>;
    expect(plainBody).toEqual({
      success: true,
      data: { id: 1 },
    });
    expect("message" in plainBody).toBe(false);
  });

  it("returns 201 Created via ApiResponse.created", async () => {
    const app = new Hono();
    app.post("/items", (c) =>
      ApiResponse.created(c, { id: "proj-1" }, "Project created"),
    );

    const res = await app.request("/items", { method: "POST" });
    expect(res.status).toBe(StatusCodes.CREATED);
    expect(await res.json()).toEqual({
      success: true,
      data: { id: "proj-1" },
      message: "Project created",
    });
  });

  it("returns 204 No Content via ApiResponse.noContent", async () => {
    const app = new Hono();
    app.delete("/items/1", (c) => ApiResponse.noContent(c));

    const res = await app.request("/items/1", { method: "DELETE" });
    expect(res.status).toBe(StatusCodes.NO_CONTENT);
    expect(await res.text()).toBe("");
  });

  it("returns canonical error envelope with optional details and stack", async () => {
    const app = new Hono();
    app.get("/err-full", (c) =>
      ApiResponse.error(c, {
        statusCode: StatusCodes.UNPROCESSABLE_ENTITY,
        code: "VALIDATION_ERROR",
        message: "Invalid input",
        details: [{ field: "email", message: "Required" }],
        stack: "Error: Invalid input\n    at line 1",
      }),
    );
    app.get("/err-minimal", (c) =>
      ApiResponse.error(c, {
        statusCode: StatusCodes.BAD_REQUEST,
        code: "BAD_REQUEST",
        message: "Missing param",
      }),
    );

    const fullRes = await app.request("/err-full");
    expect(fullRes.status).toBe(StatusCodes.UNPROCESSABLE_ENTITY);
    expect(await fullRes.json()).toEqual({
      success: false,
      error: {
        code: "VALIDATION_ERROR",
        message: "Invalid input",
        details: [{ field: "email", message: "Required" }],
        stack: "Error: Invalid input\n    at line 1",
      },
    });

    const minRes = await app.request("/err-minimal");
    expect(minRes.status).toBe(StatusCodes.BAD_REQUEST);
    const minBody = (await minRes.json()) as {
      success: boolean;
      error: Record<string, unknown>;
    };
    expect(minBody).toEqual({
      success: false,
      error: {
        code: "BAD_REQUEST",
        message: "Missing param",
      },
    });
    expect("details" in minBody.error).toBe(false);
    expect("stack" in minBody.error).toBe(false);
  });
});
