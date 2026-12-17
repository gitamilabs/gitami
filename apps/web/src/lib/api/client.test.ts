import { afterEach, describe, expect, it, mock } from "bun:test";
import {
  ApiClientError,
  apiClient,
  apiStream,
  registerUnauthorizedHandler,
} from "./client";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  registerUnauthorizedHandler(null);
});

describe("apiClient", () => {
  it("unwraps data from ApiSuccessEnvelope and attaches Bearer token", async () => {
    const fetchMock = mock(async (_input: RequestInfo | URL, _init?: RequestInit) => {
      return new Response(
        JSON.stringify({
          success: true,
          data: { id: "team-1", name: "Core" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await apiClient<{ id: string; name: string }>("/teams/team-1", {
      token: "jwt-token-123",
    });

    expect(result).toEqual({ id: "team-1", name: "Core" });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toEndWith("/teams/team-1");
    expect((init?.headers as Record<string, string>)["Authorization"]).toBe(
      "Bearer jwt-token-123",
    );
  });

  it("throws ApiClientError with status, code, message, and details on ApiErrorEnvelope", async () => {
    globalThis.fetch = mock(async () => {
      return new Response(
        JSON.stringify({
          success: false,
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid project slug",
            details: { field: "slug" },
          },
        }),
        { status: 422, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    try {
      await apiClient("/projects", { method: "POST", body: { slug: "!" } });
      expect.unreachable("Expected apiClient to throw ApiClientError");
    } catch (err) {
      expect(err).toBeInstanceOf(ApiClientError);
      const apiErr = err as ApiClientError;
      expect(apiErr.status).toBe(422);
      expect(apiErr.code).toBe("VALIDATION_ERROR");
      expect(apiErr.message).toBe("Invalid project slug");
      expect(apiErr.details).toEqual({ field: "slug" });
    }
  });

  it("throws ApiClientError when a non-OK response has a non-JSON body", async () => {
    globalThis.fetch = mock(async () => {
      return new Response("Bad Gateway", { status: 502 });
    }) as unknown as typeof fetch;

    try {
      await apiClient("/health");
      expect.unreachable("Expected apiClient to throw ApiClientError");
    } catch (err) {
      expect(err).toBeInstanceOf(ApiClientError);
      const apiErr = err as ApiClientError;
      expect(apiErr.status).toBe(502);
      expect(apiErr.code).toBe("HTTP_ERROR");
      expect(apiErr.message).toBe("Bad Gateway");
    }
  });

  it("falls back to HTTP_ERROR when a non-OK response has a malformed error envelope", async () => {
    globalThis.fetch = mock(async () => {
      return new Response(JSON.stringify({ success: false, error: {} }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    try {
      await apiClient("/broken");
      expect.unreachable("Expected apiClient to throw ApiClientError");
    } catch (err) {
      expect(err).toBeInstanceOf(ApiClientError);
      const apiErr = err as ApiClientError;
      expect(apiErr.status).toBe(500);
      expect(apiErr.code).toBe("HTTP_ERROR");
      expect(typeof apiErr.message).toBe("string");
    }
  });

  it("invokes registered onUnauthorized handler on HTTP 401 and still throws ApiClientError", async () => {
    const onUnauthorized = mock(() => {});
    registerUnauthorizedHandler(onUnauthorized);

    globalThis.fetch = mock(async () => {
      return new Response(
        JSON.stringify({
          success: false,
          error: { code: "UNAUTHORIZED", message: "Token expired" },
        }),
        { status: 401, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    await expect(apiClient("/auth/me", { token: "expired" })).rejects.toThrow(
      ApiClientError,
    );
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it("forwards AbortSignal to fetch and propagates AbortError", async () => {
    const controller = new AbortController();
    const fetchMock = mock(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.signal).toBe(controller.signal);
      if (init?.signal?.aborted) {
        const abortErr = new Error("The operation was aborted.");
        abortErr.name = "AbortError";
        throw abortErr;
      }
      return new Response(JSON.stringify({ success: true, data: null }), {
        status: 200,
      });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    controller.abort();

    try {
      await apiClient("/teams", { signal: controller.signal });
      expect.unreachable("Expected apiClient to abort");
    } catch (err) {
      expect((err as Error).name).toBe("AbortError");
    }
  });
});

describe("apiStream", () => {
  it("streams SSE POST events across chunk boundaries and forwards AbortSignal", async () => {
    const controller = new AbortController();
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(ctrl) {
        ctrl.enqueue(encoder.encode('data: {"type":"thought","step_index":0,'));
        ctrl.enqueue(encoder.encode('"content":"Scanning"}\n\n'));
        ctrl.enqueue(encoder.encode('data: {"type":"done","total_latency_ms":12}\n\n'));
        ctrl.enqueue(encoder.encode("data: [DONE]\n\n"));
        ctrl.close();
      },
    });

    const fetchMock = mock(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.method).toBe("POST");
      expect(init?.signal).toBe(controller.signal);
      expect((init?.headers as Record<string, string>)["Authorization"]).toBe(
        "Bearer stream-jwt",
      );
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const events: unknown[] = [];
    await apiStream("/intelligence/chat/stream", {
      token: "stream-jwt",
      body: { repo_id: "r1", message: "hello" },
      signal: controller.signal,
      onEvent: (event) => events.push(event),
    });

    expect(events).toEqual([
      { type: "thought", step_index: 0, content: "Scanning" },
      { type: "done", total_latency_ms: 12 },
    ]);
  });

  it("throws ApiClientError on non-OK stream response and invokes onUnauthorized on 401", async () => {
    const onUnauthorized = mock(() => {});
    registerUnauthorizedHandler(onUnauthorized);

    globalThis.fetch = mock(async () => {
      return new Response(
        JSON.stringify({
          success: false,
          error: { code: "UNAUTHORIZED", message: "Stream unauthorized" },
        }),
        { status: 401, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    try {
      await apiStream("/intelligence/chat/stream", {
        body: { repo_id: "r1", message: "hi" },
        onEvent: () => {},
      });
      expect.unreachable("Expected apiStream to throw ApiClientError");
    } catch (err) {
      expect(err).toBeInstanceOf(ApiClientError);
      const apiErr = err as ApiClientError;
      expect(apiErr.status).toBe(401);
      expect(apiErr.code).toBe("UNAUTHORIZED");
      expect(apiErr.message).toBe("Stream unauthorized");
      expect(onUnauthorized).toHaveBeenCalledTimes(1);
    }
  });
});
