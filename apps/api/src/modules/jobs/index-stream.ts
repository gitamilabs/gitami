import { and, eq, notInArray } from "drizzle-orm";
import type { db as defaultDb } from "@/db";
import { indexJobs, repositoryIndexStates } from "@/db/schema";
import type { JobHandlerContext } from "@/modules/jobs/jobs.types";
import { logger } from "@/utils/logger";

export interface IndexStreamEvent {
  status?: string;
  stage?: string;
  stats?: Record<string, unknown>;
  error?: string | null;
}

export interface IndexStreamRepositoryContext {
  repositoryId: string;
  branch?: string;
  commitSha?: string;
  projectId?: string;
}

export interface StreamIndexNdjsonOptions {
  db: Pick<typeof defaultDb, "update"> &
    Partial<Pick<typeof defaultDb, "select" | "insert">>;
  indexJobId: string;
  body: ReadableStream<Uint8Array>;
  disconnectMessage: string;
  ctx?: Partial<JobHandlerContext>;
  repository?: IndexStreamRepositoryContext;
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

function resolveIndexStateStatus(
  event: IndexStreamEvent,
): "READY" | "DEGRADED_VECTOR" | "FAILED" | null {
  if (event.stage === "DEGRADED_VECTOR" || event.status === "DEGRADED_VECTOR") {
    return "DEGRADED_VECTOR";
  }
  if (event.status === "COMPLETED" || event.stage === "COMPLETED") {
    return "READY";
  }
  if (event.status === "FAILED" || event.stage === "FAILED") {
    return "FAILED";
  }
  return null;
}

async function persistRepositoryIndexState(
  db: StreamIndexNdjsonOptions["db"],
  repository: IndexStreamRepositoryContext | undefined,
  event: IndexStreamEvent,
): Promise<void> {
  if (!repository?.repositoryId) return;
  if (typeof db.select !== "function" || typeof db.insert !== "function") {
    return;
  }
  if (!repositoryIndexStates) return;

  const stateStatus = resolveIndexStateStatus(event);
  if (!stateStatus) return;

  const branch = repository.branch || "main";
  const commitSha = repository.commitSha || "HEAD";
  const stats = event.stats ?? {};
  const now = new Date();

  const existingRows = await db
    .select({ id: repositoryIndexStates.id })
    .from(repositoryIndexStates)
    .where(
      and(
        eq(repositoryIndexStates.repositoryId, repository.repositoryId),
        eq(repositoryIndexStates.branch, branch),
      ),
    )
    .limit(1);

  const existing = Array.isArray(existingRows) ? existingRows[0] : undefined;

  if (existing?.id) {
    await db
      .update(repositoryIndexStates)
      .set({
        indexedCommitSha: commitSha,
        status: stateStatus,
        stats,
        updatedAt: now,
      })
      .where(eq(repositoryIndexStates.id, existing.id));
  } else {
    await db.insert(repositoryIndexStates).values({
      repositoryId: repository.repositoryId,
      branch,
      indexedCommitSha: commitSha,
      status: stateStatus,
      stats,
      updatedAt: now,
    });
  }
}

/**
 * Consumes an NDJSON indexing stream from apps/ai, updating `index_jobs`
 * stage/stats progress, persisting terminal/degraded `repository_index_states`,
 * and renewing the job lease on each parsed event.
 * Guards updates so CANCELLED/FAILED rows are not overwritten after cancellation.
 */
export async function streamIndexJobNdjson(
  options: StreamIndexNdjsonOptions,
): Promise<void> {
  const { db, indexJobId, body, disconnectMessage, ctx, repository } = options;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let lastStatus = "RUNNING";
  let lastError: string | null = null;

  const processLine = async (line: string): Promise<void> => {
    if (ctx?.signal?.aborted) {
      await reader.cancel(ctx.signal.reason).catch(() => {});
      throw toAbortError(ctx.signal.reason);
    }
    if (!line.trim()) return;
    let event: IndexStreamEvent;
    try {
      event = JSON.parse(line) as IndexStreamEvent;
    } catch {
      // ignore malformed ndjson line
      return;
    }

    if (ctx?.renewLease) {
      await ctx.renewLease();
    }
    if (event.status) {
      lastStatus = event.status;
    } else if (event.stage === "DEGRADED_VECTOR") {
      lastStatus = "COMPLETED";
    }
    if (event.error) {
      lastError = event.error;
    }
    if (event.stage) {
      const isTerminal =
        event.status === "COMPLETED" ||
        event.status === "FAILED" ||
        event.stage === "DEGRADED_VECTOR";
      const effectiveStatus =
        ctx && event.status === "FAILED"
          ? "RUNNING"
          : event.status ||
            (event.stage === "DEGRADED_VECTOR" ? "COMPLETED" : "RUNNING");

      await db
        .update(indexJobs)
        .set({
          stage: event.stage,
          stats: event.stats || {},
          error: event.error || null,
          status: effectiveStatus,
          completedAt:
            isTerminal &&
            (effectiveStatus === event.status ||
              (!event.status && event.stage === "DEGRADED_VECTOR"))
              ? new Date()
              : undefined,
        })
        .where(activeIndexJobCondition(indexJobId));
    }

    await persistRepositoryIndexState(db, repository, event);
  };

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
      await processLine(line);
    }
  }

  // Flush any trailing bytes/line lacking a final newline.
  buffer += decoder.decode();
  if (buffer.trim()) {
    await processLine(buffer);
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
