import { and, eq, notInArray } from "drizzle-orm";
import type { db as defaultDb } from "@/db";
import { indexJobs } from "@/db/schema";
import type { JobHandlerContext } from "@/modules/jobs/jobs.types";
import { logger } from "@/utils/logger";

export interface IndexStreamEvent {
  status?: string;
  stage?: string;
  stats?: Record<string, unknown>;
  error?: string | null;
}

export interface StreamIndexNdjsonOptions {
  db: Pick<typeof defaultDb, "update">;
  indexJobId: string;
  body: ReadableStream<Uint8Array>;
  disconnectMessage: string;
  ctx?: Partial<JobHandlerContext>;
}

const activeIndexJobCondition = (indexJobId: string) =>
  and(
    eq(indexJobs.id, indexJobId),
    notInArray(indexJobs.status, ["CANCELLED", "FAILED"]),
  );

function toAbortError(reason?: unknown): Error {
  if (reason instanceof Error) {
    return reason;
  }
  const err = new Error(
    reason !== undefined ? String(reason) : "Indexing job aborted",
  );
  err.name = "AbortError";
  return err;
}

/**
 * Consumes an NDJSON indexing stream from apps/ai, updating `index_jobs`
 * stage/stats progress and renewing the job lease on each parsed event.
 * Guards updates so CANCELLED/FAILED rows are not overwritten after cancellation.
 */
export async function streamIndexJobNdjson(
  options: StreamIndexNdjsonOptions,
): Promise<void> {
  const { db, indexJobId, body, disconnectMessage, ctx } = options;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let lastStatus = "RUNNING";
  let lastError: string | null = null;

  while (true) {
    if (ctx?.signal?.aborted) {
      await reader.cancel(ctx.signal.reason).catch(() => {});
      throw toAbortError(ctx.signal.reason);
    }

    const { done, value } = await reader.read();
    if (done) break;

    if (ctx?.signal?.aborted) {
      await reader.cancel(ctx.signal.reason).catch(() => {});
      throw toAbortError(ctx.signal.reason);
    }

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";

    for (const line of lines) {
      if (ctx?.signal?.aborted) {
        await reader.cancel(ctx.signal.reason).catch(() => {});
        throw toAbortError(ctx.signal.reason);
      }
      if (!line.trim()) continue;
      let event: IndexStreamEvent;
      try {
        event = JSON.parse(line) as IndexStreamEvent;
      } catch {
        // ignore malformed ndjson line
        continue;
      }

      if (ctx?.renewLease) {
        await ctx.renewLease();
      }
      if (event.status) {
        lastStatus = event.status;
      }
      if (event.error) {
        lastError = event.error;
      }
      if (event.stage) {
        const isTerminal =
          event.status === "COMPLETED" || event.status === "FAILED";
        const effectiveStatus =
          ctx && event.status === "FAILED"
            ? "RUNNING"
            : event.status || "RUNNING";

        await db
          .update(indexJobs)
          .set({
            stage: event.stage,
            stats: event.stats || {},
            error: event.error || null,
            status: effectiveStatus,
            completedAt:
              isTerminal && effectiveStatus === event.status
                ? new Date()
                : undefined,
          })
          .where(activeIndexJobCondition(indexJobId));
      }
    }
  }

  if (lastStatus === "FAILED" && ctx) {
    throw new Error(lastError || "Indexing job failed");
  }

  if (lastStatus !== "COMPLETED" && lastStatus !== "FAILED") {
    logger.warn(disconnectMessage, { indexJobId });
    if (ctx) {
      throw new Error(disconnectMessage);
    }
    await db
      .update(indexJobs)
      .set({
        status: "FAILED",
        error: disconnectMessage,
        completedAt: new Date(),
      })
      .where(activeIndexJobCondition(indexJobId));
  }
}

/**
 * Links a request timeout AbortController to an optional worker shutdown signal.
 */
export function createLinkedAbortController(
  timeoutMs: number,
  workerSignal?: AbortSignal,
): { controller: AbortController; cleanup: () => void } {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  const onWorkerAbort = () => controller.abort(workerSignal?.reason);
  if (workerSignal) {
    if (workerSignal.aborted) {
      controller.abort(workerSignal.reason);
    } else {
      workerSignal.addEventListener("abort", onWorkerAbort, { once: true });
    }
  }

  return {
    controller,
    cleanup: () => {
      clearTimeout(timeoutId);
      workerSignal?.removeEventListener("abort", onWorkerAbort);
    },
  };
}
