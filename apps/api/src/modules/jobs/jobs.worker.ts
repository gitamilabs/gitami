import { env, type Env } from "@/configs/env";
import jobsService from "@/modules/jobs/jobs.service";
import type {
  JobHandler,
  JobType,
  JobsWorkerLogger,
  JobsWorkerOptions,
  JobsWorkerQueue,
  JobsWorkerTimers,
  TypedBackgroundJob,
} from "@/modules/jobs/jobs.types";
import { logger as defaultLogger } from "@/utils/logger";

const DEFAULT_POLL_INTERVAL_MS = 2_000;
const DEFAULT_LEASE_MS = 60_000;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 20_000;
const DEFAULT_SHUTDOWN_GRACE_MS = 10_000;
const DEFAULT_CONCURRENCY = 1;
const DEFAULT_SHARED_WORKER_CONCURRENCY = 2;

const defaultTimers: JobsWorkerTimers = {
  setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
  clearInterval: (id) => globalThis.clearInterval(id as ReturnType<typeof setInterval>),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id as ReturnType<typeof setTimeout>),
};

interface ActiveJob {
  controller: AbortController;
  promise: Promise<void>;
  indexJobId: string | null;
}

function extractIndexJobId(payload: unknown): string | null {
  if (
    typeof payload === "object" &&
    payload !== null &&
    "indexJobId" in payload &&
    typeof (payload as { indexJobId?: unknown }).indexJobId === "string"
  ) {
    const id = (payload as { indexJobId: string }).indexJobId.trim();
    return id.length > 0 ? id : null;
  }
  return null;
}

/**
 * Polls PostgreSQL for durable background jobs, renews active leases via
 * periodic heartbeats while handlers execute, and shuts down gracefully.
 */
export class JobsWorker {
  private readonly jobsService: JobsWorkerQueue;
  private readonly workerId: string;
  private readonly pollIntervalMs: number;
  private readonly leaseMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly shutdownGraceMs: number;
  private readonly concurrency: number;
  private readonly timers: JobsWorkerTimers;
  private readonly log: JobsWorkerLogger;
  private readonly handlers = new Map<JobType, JobHandler<JobType>>();
  private readonly activeJobs = new Map<string, ActiveJob>();
  private readonly activeClaims = new Set<Promise<void>>();

  private pollTimer: unknown = null;
  private pollPromise: Promise<void> | null = null;
  private running = false;
  private stopping = false;

  constructor(options: JobsWorkerOptions = {}) {
    this.jobsService = options.jobsService ?? jobsService;
    this.workerId =
      options.workerId ?? `worker-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
    this.heartbeatIntervalMs =
      options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
    this.shutdownGraceMs = options.shutdownGraceMs ?? DEFAULT_SHUTDOWN_GRACE_MS;
    const requestedConcurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
    this.concurrency =
      Number.isInteger(requestedConcurrency) && requestedConcurrency >= 1
        ? requestedConcurrency
        : DEFAULT_CONCURRENCY;
    this.timers = options.timers ?? defaultTimers;
    this.log = options.logger ?? defaultLogger;
  }

  /**
   * Returns the maximum number of jobs this worker executes concurrently.
   */
  getConcurrency(): number {
    return this.concurrency;
  }

  /**
   * Cooperatively aborts any active in-flight job associated with indexJobId.
   * Returns true if at least one matching job was signalled to abort.
   */
  abortByIndexJobId(indexJobId: string, reason?: unknown): boolean {
    let aborted = false;
    for (const entry of this.activeJobs.values()) {
      if (entry.indexJobId === indexJobId) {
        entry.controller.abort(reason);
        aborted = true;
      }
    }
    return aborted;
  }

  /**
   * Registers a typed handler for a specific background job type.
   */
  register<T extends JobType>(type: T, handler: JobHandler<T>): this {
    this.handlers.set(type, handler as JobHandler<JobType>);
    return this;
  }

  /**
   * Starts the periodic polling loop if not already running.
   */
  start(): void {
    if (this.running) {
      return;
    }

    this.running = true;
    this.stopping = false;
    this.pollTimer = this.timers.setInterval(() => {
      void this.pollTick();
    }, this.pollIntervalMs);
  }

  /**
   * Stops polling for new jobs, awaits in-flight handlers up to the shutdown
   * grace period, and releases any uncompleted leases back to QUEUED.
   */
  async stop(): Promise<void> {
    this.stopping = true;
    this.running = false;

    if (this.pollTimer !== null) {
      this.timers.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }

    if (this.activeJobs.size === 0 && this.activeClaims.size === 0 && !this.pollPromise) {
      return;
    }

    const activePromises: Promise<unknown>[] = Array.from(
      this.activeJobs.values(),
      (entry) => entry.promise,
    );
    for (const claim of this.activeClaims) {
      activePromises.push(claim);
    }
    if (this.pollPromise) {
      activePromises.push(this.pollPromise);
    }

    let graceTimer: unknown = null;
    const gracePromise = new Promise<"timeout">((resolve) => {
      graceTimer = this.timers.setTimeout(() => {
        resolve("timeout");
      }, this.shutdownGraceMs);
    });

    const outcome = await Promise.race([
      Promise.allSettled(activePromises).then(() => "drained" as const),
      gracePromise,
    ]);

    if (graceTimer !== null) {
      this.timers.clearTimeout(graceTimer);
    }

    if (outcome === "timeout" && this.activeJobs.size > 0) {
      const remaining = Array.from(this.activeJobs.entries());
      for (const [jobId, entry] of remaining) {
        entry.controller.abort();
        try {
          await this.jobsService.releaseLease(jobId, this.workerId);
        } catch (err) {
          this.log.warn("Failed to release lease during shutdown", {
            jobId,
            workerId: this.workerId,
            error: toErrorMessage(err),
          });
        }
      }
    }
  }

  private pollTick(): Promise<void> {
    if (this.stopping || this.pollPromise) {
      return this.pollPromise ?? Promise.resolve();
    }

    const run = (async () => {
      try {
        await this.fillSlots();
      } catch (err) {
        this.log.error("JobsWorker poll cycle failed", {
          workerId: this.workerId,
          error: toErrorMessage(err),
        });
      } finally {
        this.pollPromise = null;
      }
    })();

    this.pollPromise = run;
    return run;
  }

  private async fillSlots(): Promise<void> {
    while (
      !this.stopping &&
      this.activeJobs.size + this.activeClaims.size < this.concurrency
    ) {
      let claimedJob = false;
      const claimPromise = (async () => {
        const job = await this.claimOne();
        if (!job) {
          return;
        }
        claimedJob = true;
        this.startJob(job);
      })();

      this.activeClaims.add(claimPromise);
      try {
        await claimPromise;
      } finally {
        this.activeClaims.delete(claimPromise);
      }

      if (!claimedJob) {
        return;
      }
    }
  }

  private async claimOne(): Promise<TypedBackgroundJob | null> {
    if (this.stopping) {
      return null;
    }

    const job = await this.jobsService.claimNextJob(this.workerId, this.leaseMs);
    if (!job) {
      return null;
    }

    if (this.stopping) {
      await this.jobsService.releaseLease(job.id, this.workerId);
      return null;
    }

    return job;
  }

  private startJob(job: TypedBackgroundJob): Promise<void> {
    const handler = this.handlers.get(job.type);
    if (!handler) {
      const controller = new AbortController();
      const failPromise = (async () => {
        try {
          await this.jobsService.failJob(
            job.id,
            this.workerId,
            `No handler registered for job type ${job.type}`,
          );
        } catch (err) {
          this.log.error("Failed to record missing-handler failure", {
            jobId: job.id,
            type: job.type,
            workerId: this.workerId,
            error: toErrorMessage(err),
          });
        } finally {
          this.activeJobs.delete(job.id);
        }
      })();
      this.activeJobs.set(job.id, {
        controller,
        promise: failPromise,
        indexJobId: null,
      });
      return failPromise;
    }

    const controller = new AbortController();
    const renewLease = () =>
      this.jobsService.renewLease(job.id, this.workerId, this.leaseMs);

    const heartbeatId = this.timers.setInterval(() => {
      void renewLease().catch((err) => {
        this.log.warn("Failed to renew job lease", {
          jobId: job.id,
          workerId: this.workerId,
          error: toErrorMessage(err),
        });
      });
    }, this.heartbeatIntervalMs);

    const stopHeartbeat = () => {
      this.timers.clearInterval(heartbeatId);
    };
    controller.signal.addEventListener("abort", stopHeartbeat, { once: true });

    const execution = (async () => {
      try {
        await handler(job, {
          renewLease,
          signal: controller.signal,
        });
        if (!controller.signal.aborted) {
          try {
            await this.jobsService.completeJob(job.id, this.workerId);
          } catch (completeErr) {
            this.log.error("Failed to mark background job completed", {
              jobId: job.id,
              type: job.type,
              workerId: this.workerId,
              error: toErrorMessage(completeErr),
            });
          }
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          const errorMessage = toErrorMessage(err);
          this.log.error("Background job handler failed", {
            jobId: job.id,
            type: job.type,
            workerId: this.workerId,
            error: errorMessage,
          });
          try {
            await this.jobsService.failJob(job.id, this.workerId, errorMessage);
          } catch (failErr) {
            this.log.error("Failed to mark background job failed", {
              jobId: job.id,
              type: job.type,
              workerId: this.workerId,
              error: toErrorMessage(failErr),
            });
          }
        }
      } finally {
        stopHeartbeat();
        this.activeJobs.delete(job.id);
      }
    })();

    this.activeJobs.set(job.id, {
      controller,
      promise: execution,
      indexJobId: extractIndexJobId(job.payload),
    });

    return execution;
  }

  /**
   * Claims and executes at most one due job. Returns true if a job was claimed.
   */
  async processOnce(): Promise<boolean> {
    const job = await this.claimOne();
    if (!job) {
      return false;
    }

    await this.startJob(job);
    return true;
  }
}

function toErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message || err.name;
  }
  return String(err);
}

export interface WorkerLifecycleDeps {
  nodeEnv?: Env["NODE_ENV"];
  onSignal?: (signal: "SIGTERM" | "SIGINT", handler: () => void) => void;
  exit?: (code: number) => void;
  logger?: JobsWorkerLogger;
}

/**
 * Starts the worker in non-test environments and hooks SIGTERM/SIGINT to
 * drain in-flight jobs and release uncompleted leases before exiting.
 */
export function attachWorkerLifecycle(
  worker: Pick<JobsWorker, "start" | "stop">,
  deps: WorkerLifecycleDeps = {},
): void {
  const nodeEnv = deps.nodeEnv ?? env.NODE_ENV;
  if (nodeEnv === "test") {
    return;
  }

  const onSignal =
    deps.onSignal ??
    ((signal, handler) => {
      process.on(signal, handler);
    });
  const exit = deps.exit ?? ((code) => process.exit(code));
  const log = deps.logger ?? defaultLogger;

  worker.start();
  log.info("JobsWorker started", { nodeEnv });

  let shuttingDown = false;
  const handleShutdown = (signal: "SIGTERM" | "SIGINT") => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    log.info("Shutting down JobsWorker", { signal });

    void worker
      .stop()
      .then(() => {
        exit(0);
      })
      .catch((err) => {
        log.error("JobsWorker shutdown failed", { error: toErrorMessage(err) });
        exit(1);
      });
  };

  onSignal("SIGTERM", () => handleShutdown("SIGTERM"));
  onSignal("SIGINT", () => handleShutdown("SIGINT"));
}

export const jobsWorker = new JobsWorker({
  concurrency: DEFAULT_SHARED_WORKER_CONCURRENCY,
});
