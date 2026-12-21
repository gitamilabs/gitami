import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { sanitizeThreadsForStorage, useChatStore, type ChatThread } from "./chatStore";
import type { SSEEvent } from "../lib/types";

const originalFetch = globalThis.fetch;
const originalRaf = globalThis.requestAnimationFrame;
const originalCancelRaf = globalThis.cancelAnimationFrame;

function encodeSseEvent(event: SSEEvent): Uint8Array {
  return new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
}

function createControlledSseStream() {
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });

  return {
    stream,
    push(event: SSEEvent) {
      controller?.enqueue(encodeSseEvent(event));
    },
    close() {
      controller?.close();
    },
    error(err: Error) {
      controller?.error(err);
    },
  };
}

function resetChatStore() {
  useChatStore.setState({
    currentProjectId: null,
    selectedRepo: "acme/repo",
    selectedBranch: "main",
    rootDirectory: null,
    threads: [],
    activeThreadId: null,
    messages: [
      {
        id: "welcome-msg",
        role: "assistant",
        content: "Welcome",
        timestamp: "2026-01-01T00:00:00.000Z",
      },
    ],
    isStreaming: false,
    streamingMessageId: null,
    activeThoughts: [],
    activeToolSteps: [],
    activeReasoningTimeline: [],
    activeCitations: [],
    activeAnswerDelta: "",
    currentLatency: 0,
    error: null,
    abortController: null,
    aiConfig: null,
  });
}

describe("useChatStore rAF streaming & batching", () => {
  let rafQueue: Array<{ id: number; cb: FrameRequestCallback }>;
  let nextRafId: number;
  let cancelledIds: number[];

  beforeEach(() => {
    rafQueue = [];
    nextRafId = 1;
    cancelledIds = [];

    globalThis.requestAnimationFrame = mock((cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafQueue.push({ id, cb });
      return id;
    }) as unknown as typeof requestAnimationFrame;

    globalThis.cancelAnimationFrame = mock((id: number) => {
      cancelledIds.push(id);
      rafQueue = rafQueue.filter((item) => item.id !== id);
    }) as unknown as typeof cancelAnimationFrame;

    resetChatStore();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCancelRaf;
  });

  function flushNextRaf(timestamp = 16) {
    const next = rafQueue.shift();
    if (!next) {
      throw new Error("Expected a scheduled requestAnimationFrame callback");
    }
    next.cb(timestamp);
  }

  it("batches multiple answer_delta chunks into a single rAF update and isolates streaming from messages", async () => {
    const sse = createControlledSseStream();

    globalThis.fetch = mock(async () => {
      return new Response(sse.stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }) as unknown as typeof fetch;

    const sendPromise = useChatStore.getState().sendMessage("Explain auth");

    // Wait a microtask so fetch resolves and stream reader starts
    await new Promise((resolve) => setTimeout(resolve, 10));

    const messagesAfterStart = useChatStore.getState().messages;
    expect(messagesAfterStart).toHaveLength(2); // welcome + user message only
    expect(useChatStore.getState().isStreaming).toBe(true);

    // Emit 3 delta tokens within the same animation frame
    sse.push({ type: "answer_delta", delta: "Hello" });
    sse.push({ type: "answer_delta", delta: " " });
    sse.push({ type: "answer_delta", delta: "world" });

    await new Promise((resolve) => setTimeout(resolve, 10));

    // Only 1 rAF should be scheduled, and activeAnswerDelta should not be updated yet
    expect(rafQueue).toHaveLength(1);
    expect(useChatStore.getState().activeAnswerDelta).toBe("");
    // Historical messages reference must remain untouched during streaming
    expect(useChatStore.getState().messages).toBe(messagesAfterStart);

    // Flush the animation frame
    flushNextRaf();

    expect(useChatStore.getState().activeAnswerDelta).toBe("Hello world");
    expect(useChatStore.getState().messages).toBe(messagesAfterStart);

    // Complete the stream cleanly
    sse.push({ type: "done", total_latency_ms: 420 });
    sse.close();
    await sendPromise;

    const finalState = useChatStore.getState();
    expect(finalState.isStreaming).toBe(false);
    expect(finalState.activeAnswerDelta).toBe("");
    expect(finalState.messages).toHaveLength(3);
    expect(finalState.messages[2]?.role).toBe("assistant");
    expect(finalState.messages[2]?.content).toBe("Hello world");
    expect(finalState.messages[2]?.latencyMs).toBe(420);
    expect(finalState.messages[2]?.isStreaming).toBe(false);
  });

  it("cancels pending rAF and flushes remaining buffer on done/completion", async () => {
    const sse = createControlledSseStream();

    globalThis.fetch = mock(async () => {
      return new Response(sse.stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }) as unknown as typeof fetch;

    const sendPromise = useChatStore.getState().sendMessage("Summarize");
    await new Promise((resolve) => setTimeout(resolve, 10));

    sse.push({ type: "answer_delta", delta: "Buffered " });
    sse.push({ type: "answer_delta", delta: "tail" });
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(rafQueue).toHaveLength(1);
    const scheduledId = rafQueue[0]!.id;

    // Complete before rAF fires
    sse.push({ type: "done", total_latency_ms: 150 });
    sse.close();
    await sendPromise;

    expect(cancelledIds).toContain(scheduledId);
    expect(rafQueue).toHaveLength(0);

    const finalState = useChatStore.getState();
    expect(finalState.isStreaming).toBe(false);
    expect(finalState.messages).toHaveLength(3);
    expect(finalState.messages[2]?.content).toBe("Buffered tail");
    expect(finalState.messages[2]?.latencyMs).toBe(150);
  });

  it("cancels pending rAF, flushes buffered delta, and cleans up on stopStreaming abort", async () => {
    const sse = createControlledSseStream();
    let capturedSignal: AbortSignal | undefined;

    globalThis.fetch = mock(async (_url, init) => {
      capturedSignal = init?.signal ?? undefined;
      return new Response(sse.stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }) as unknown as typeof fetch;

    const sendPromise = useChatStore.getState().sendMessage("Abort test");
    await new Promise((resolve) => setTimeout(resolve, 10));

    sse.push({ type: "answer_delta", delta: "Partial " });
    sse.push({ type: "answer_delta", delta: "response" });
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(rafQueue).toHaveLength(1);
    const scheduledId = rafQueue[0]!.id;

    // Abort mid-stream before rAF fires
    useChatStore.getState().stopStreaming();
    sse.close();
    await sendPromise;

    expect(capturedSignal?.aborted).toBe(true);
    expect(cancelledIds).toContain(scheduledId);
    expect(rafQueue).toHaveLength(0);

    const finalState = useChatStore.getState();
    expect(finalState.isStreaming).toBe(false);
    expect(finalState.abortController).toBeNull();
    expect(finalState.activeAnswerDelta).toBe("");
    // Should not duplicate assistant message when AbortError triggers onComplete
    expect(finalState.messages).toHaveLength(3);
    expect(finalState.messages[2]?.content).toBe("Partial response");
    expect(finalState.messages[2]?.isStreaming).toBe(false);
  });

  it("cancels pending rAF and flushes partial buffer on stream error", async () => {
    const sse = createControlledSseStream();

    globalThis.fetch = mock(async () => {
      return new Response(sse.stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }) as unknown as typeof fetch;

    const sendPromise = useChatStore.getState().sendMessage("Error test");
    await new Promise((resolve) => setTimeout(resolve, 10));

    sse.push({ type: "answer_delta", delta: "Before crash" });
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(rafQueue).toHaveLength(1);
    const scheduledId = rafQueue[0]!.id;

    sse.error(new Error("Network dropped"));
    await sendPromise;

    expect(cancelledIds).toContain(scheduledId);
    expect(rafQueue).toHaveLength(0);

    const finalState = useChatStore.getState();
    expect(finalState.isStreaming).toBe(false);
    expect(finalState.error).toBe("Network dropped");
    expect(finalState.messages).toHaveLength(3);
    expect(finalState.messages[2]?.content).toBe("Before crash");
  });

  it("finalizes streaming cleanly on SSE error event without appending fake completion message", async () => {
    const sse = createControlledSseStream();

    globalThis.fetch = mock(async () => {
      return new Response(sse.stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }) as unknown as typeof fetch;

    const sendPromise = useChatStore.getState().sendMessage("Trigger SSE error");
    await new Promise((resolve) => setTimeout(resolve, 10));

    sse.push({ type: "error", message: "Upstream model overloaded" });
    sse.close();
    await sendPromise;

    const finalState = useChatStore.getState();
    expect(finalState.isStreaming).toBe(false);
    expect(finalState.abortController).toBeNull();
    expect(finalState.activeAnswerDelta).toBe("");
    expect(finalState.error).toBe("Upstream model overloaded");
    expect(finalState.messages).toHaveLength(3);
    expect(finalState.messages[2]?.content).not.toBe(
      "I have analyzed the codebase and completed the query.",
    );
    expect(finalState.messages[2]?.content).toContain("Upstream model overloaded");
  });
});

describe("sanitizeThreadsForStorage", () => {
  it("strips raw_output and caps persisted threads and messages", () => {
    const threads: ChatThread[] = Array.from({ length: 25 }, (_, ti) => ({
      id: `t-${ti}`,
      title: `Thread ${ti}`,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      repoId: "acme/repo",
      branch: "main",
      messages: Array.from({ length: 45 }, (__, mi) => ({
        id: `m-${ti}-${mi}`,
        role: mi % 2 === 0 ? "user" : "assistant",
        content: `msg ${mi}`,
        timestamp: "2026-01-01T00:00:00.000Z",
        toolSteps: [
          {
            id: `step-${mi}`,
            tool_name: "search",
            title: "Search",
            status: "completed",
            latency_ms: 12,
            args: {},
            summary: "ok",
            raw_output: { huge: "payload" },
          },
        ],
        reasoningTimeline: [
          {
            id: `rt-${mi}`,
            type: "tool",
            toolStep: {
              id: `step-${mi}`,
              tool_name: "search",
              title: "Search",
              status: "completed",
              latency_ms: 12,
              args: {},
              summary: "ok",
              raw_output: { huge: "payload" },
            },
          },
        ],
      })),
    }));

    const sanitized = sanitizeThreadsForStorage(threads);
    expect(sanitized).toHaveLength(20);
    expect(sanitized[0]?.messages).toHaveLength(40);
    expect(sanitized[0]?.messages[0]?.id).toBe("m-0-5");
    expect(sanitized[0]?.messages[0]?.toolSteps?.[0]?.raw_output).toBeUndefined();
    expect(
      sanitized[0]?.messages[0]?.reasoningTimeline?.[0]?.toolStep?.raw_output
    ).toBeUndefined();
    expect(JSON.stringify(sanitized)).not.toContain("payload");
  });
});
