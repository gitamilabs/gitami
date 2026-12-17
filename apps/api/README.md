# Gitami Control Plane (`apps/api`)

The Bun + Hono Control Plane for **Gitami**. It is the single gateway between `apps/web` (Next.js 19), GitHub (OAuth + App Webhooks), PostgreSQL (Drizzle ORM), and `apps/ai` (FastAPI Intelligence Worker, Neo4j, ChromaDB).

> **Deep Dive:** Open [docs/architecture/api-service-architecture.html](../../docs/architecture/api-service-architecture.html) in any browser for interactive diagrams of the topology, request pipeline, route graph, 12-table Drizzle ERD, lease worker, and circuit breaker.

---

## Core Architecture

- **Strict 3-Plane Boundary:** `apps/web` communicates exclusively with `apps/api`; only `apps/api` communicates with `apps/ai` via `fetchAIService()` (`X-Gitami-Internal-Auth` HMAC-SHA256 with a 60s replay window).
- **Modular 5-File Domain Layout:** Every module under `src/modules/<domain>/` (`auth`, `teams`, `projects`, `builds`, `github`, `pr`, `intelligence`, `jobs`) is organized into `*.types.ts`, `*.schema.ts` (Zod), `*.service.ts` (DI-enabled class + default singleton), `*.routes.ts`, and `*.test.ts`.
- **Uniform Response & Error Contract:** All endpoints return `ApiResponse` (`{ success: true, data, message? }` / `{ success: false, error: { code, message, details?, stack? } }`) with `http-status-codes` (`StatusCodes`) and centralized `AppError` handling.
- **Durable PostgreSQL Lease Worker (`ADR-0004`):** Async tasks (`INDEX_FULL`, `INDEX_INCREMENTAL`, `PR_REVIEW`, `PR_SYNC`) are persisted in `background_jobs` and claimed atomically via `FOR UPDATE SKIP LOCKED` with lease heartbeats, exponential backoff, and graceful `SIGTERM`/`SIGINT` shutdown.
- **Fault Tolerance:** Interactive AI calls are protected by `aiCircuitBreaker` (`CLOSED` → `OPEN` 503 fast-fail → `HALF_OPEN`), while long-running Indexing NDJSON streams bypass the breaker.

---

## Commands

```bash
# Development (watch mode)
bun run dev

# Production
bun run start

# Database migrations (Drizzle)
bun run db:generate
bun run db:migrate

# Verification
bun test           # 208 tests across 21 files (no live DB/AI required)
bun run typecheck  # tsc --noEmit (strict, noUncheckedIndexedAccess, noUnusedLocals)
bun run build      # bundles dist/index.js
```
