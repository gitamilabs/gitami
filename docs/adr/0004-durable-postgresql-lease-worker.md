# ADR 0004: Durable PostgreSQL Lease Worker for Control Plane Async Jobs

> **Status:** Accepted  
> **Date:** December 2026  
> **Deciders:** Aryan Racha, System Architect  
> **Consulted:** `GLOSSARY.md`, `docs/architecture/knowledge-base.md`, `docs/adr/0001-unified-zero-disk-incremental-ingestion.md`

---

## Context & Problem Statement

The Control Plane (`apps/api`) executes several long-running or external-service-bound operations asynchronously:
- Full repository Indexing (`ProjectsService.executeBackgroundBuild`)
- Incremental PR-merge Indexing (`WebhookService.triggerTrackedIncrementalReindex`)
- AI PR evaluation (`WebhookService` / `PRService.evaluatePRWithAIService`)
- Pull request synchronization (`GitHubAppService.syncPullRequestsForRepo` / `PRService`)

Currently, all of these are dispatched as untracked, in-process fire-and-forget `Promise`s (`.catch(...)`). If the Bun process restarts, crashes, or redeploys while a job is in flight:
1. The promise is lost permanently.
2. Any corresponding `index_jobs` row remains stuck in `RUNNING` indefinitely with no timeout, retry, or recovery.
3. Transient failures (network blips, `apps/ai` restarts, GitHub rate limits) silently drop work instead of retrying with backoff.

---

## Decision Drivers

- **Zero New Infrastructure:** `docker-compose.yml` runs PostgreSQL, Neo4j, and ChromaDB — introducing Redis solely for job queuing is unnecessary operational overhead at Gitami's current scale.
- **Crash & Restart Recovery:** Any job whose worker dies mid-execution must be automatically reclaimed after its lease expires.
- **Unified Async Dispatch:** All Control Plane background work (Indexing, PR evaluation, PR sync) must flow through one durable queue rather than ad-hoc `.catch()` promises.
- **Drizzle & TDD Native:** Schema, queries, and worker loop must integrate cleanly with Drizzle ORM and allow deterministic unit testing via injected clocks and executors.

---

## Considered Options

1. **Option 1: Redis + BullMQ**
   - *Rejected:* Adds a new stateful infrastructure service (`redis`) to local dev, Docker Compose, and production deployments when PostgreSQL is already available and sufficient.
2. **Option 2: `pg-boss` Library**
   - *Rejected:* Manages its own `pgboss.*` schema outside Drizzle migrations and adds an opaque dependency over a small, well-understood pattern.
3. **Option 3: PostgreSQL Lease Worker (`background_jobs` + `FOR UPDATE SKIP LOCKED`) (Selected)**
   - Uses PostgreSQL as the durable queue with explicit lease ownership, heartbeat renewal, exponential backoff retries, and dead-letter (`FAILED`) terminal state.

---

## Decision Outcome

We selected **Option 3**. The Control Plane will implement a `jobs` deep module with:

1. **Durable Queue Table (`background_jobs`):**
   - Stores `id`, `type` (`INDEX_FULL`, `INDEX_INCREMENTAL`, `PR_REVIEW`, `PR_SYNC`), `payload` (jsonb), `status` (`QUEUED`, `RUNNING`, `COMPLETED`, `FAILED`), `attempts`, `maxAttempts`, `runAfter`, `lockedBy`, `leaseExpiresAt`, `lastError`, `createdAt`, `startedAt`, `completedAt`.
2. **Atomic Claiming (`FOR UPDATE SKIP LOCKED`):**
   - Workers atomically claim due `QUEUED` jobs (`runAfter <= now`) or expired `RUNNING` jobs (`leaseExpiresAt < now`), incrementing `attempts` and setting `lockedBy` + `leaseExpiresAt`.
3. **Lease Heartbeat & Stale-Job Recovery:**
   - Long-running handlers (such as NDJSON streaming from `apps/ai`) renew `leaseExpiresAt` periodically via a heartbeat callback; if a process crashes, expired leases are reclaimed by the next poll cycle.
   - If `attempts >= maxAttempts`, the job transitions to `FAILED` (and any linked `index_jobs` record is marked `FAILED` as well).
4. **Graceful Shutdown:**
   - On `SIGTERM`/`SIGINT`, the worker stops claiming new jobs, waits for active handlers up to a shutdown grace period, and releases any uncompleted leases back to `QUEUED` if interrupted.

---

## Consequences

### Positive
- Zero new infrastructure services required.
- Eliminates orphaned `RUNNING` `index_jobs` on server restarts or crashes.
- Provides automatic exponential backoff retries and observability for all async Control Plane tasks.

### Negative / Trade-Offs
- Polling interval introduces sub-second to few-second dispatch latency (acceptable for Indexing, PR reviews, and syncs; mitigated with configurable poll interval).
- If throughput eventually exceeds PostgreSQL queue capacity, the `JobQueue` interface allows swapping to a dedicated broker without changing callers.
