# GitAmi v2 — End-to-End Pipeline Walkthrough

A shareable walkthrough of **every GitAmi pipeline** running live after our P0/P1/P2 hardening pass (PRs [#1](https://github.com/gitamilabs/gitami/pull/1)–[#9](https://github.com/gitamilabs/gitami/pull/9)), the PR Reviewer UI redesign, and live end-to-end bug fixes caught during testing.

- **Demo workspace:** `power-rangers` / `fair-hire-demo`
- **Target repository:** [`AryanRacha/fair-hire`](https://github.com/AryanRacha/fair-hire) (full-stack TypeScript/Node + React + Python ML service)
- **Stress-test PR:** [`AryanRacha/fair-hire#7`](https://github.com/AryanRacha/fair-hire/pull/7) — 5 files, +124/−69 lines, **9 planted cross-file security & reliability bugs** (do not merge)

---

## System Architecture & Strict Data Flow

GitAmi enforces a single direction across services (`apps/web` → `apps/api` → `apps/ai`). Only the Bun control plane talks to the Python intelligence service, signing every request with HMAC-SHA256 over the canonical path and sorted query string.

```mermaid
flowchart LR
  User["Browser (User / Reviewer)"] --> Web["apps/web\nNext.js 15 / React 19\n:3000"]
  Web -->|"JWT + REST / SSE"| API["apps/api\nBun / Hono Control Plane\n:5000"]
  API -->|"Drizzle ORM"| PG[("PostgreSQL\nUsers, Orgs, Projects,\nSync Jobs, PRs, Issues")]
  API -->|"HMAC-SHA256\n(canonical path + sorted query)"| AI["apps/ai\nFastAPI Intelligence Service\n:8000"]
  AI -->|"Tree-sitter + Cypher"| Neo[("Neo4j\nCode Knowledge Graph\n& Leiden Communities")]
  AI -->|"Project-scoped embeddings"| Chroma[("ChromaDB\nknowledge_base\nVector Store")]
  AI -->|"GitHub App token"| GH["GitHub API\n(Tarballs, Diffs, PRs)"]
  AI -->|"DualLLMClient\n(Gemini / Groq)"| LLM["LLM Providers\nOrchestrator: Gemini 3.5 Flash Lite\nWorker: Groq gpt-oss-120b"]
```

---

## What Was Hardened Before Recording

| Phase | PRs | Highlights |
| --- | --- | --- |
| **P0 — Security & Data Isolation** | [#1](https://github.com/gitamilabs/gitami/pull/1), [#2](https://github.com/gitamilabs/gitami/pull/2), [#3](https://github.com/gitamilabs/gitami/pull/3) | Eliminated cross-tenant Neo4j/ChromaDB wipes; fixed NumPy truthiness & collection recreation; strict `project_id` + lowercase `fullName` scoping across GitHub/graph/retrievers; single-pass `%2F` HMAC canonicalization; prod secret guard; stripped sensitive infra config from `/api/config`; removed runtime `.py` prompt writes. |
| **P1 — Correctness & Outage Resilience** | [#4](https://github.com/gitamilabs/gitami/pull/4), [#5](https://github.com/gitamilabs/gitami/pull/5), [#6](https://github.com/gitamilabs/gitami/pull/6) | Aligned web PR contracts (`0–100` risk, `APPROVE`, `blocking`/`suggestion` badges); base64url JWT callback fix; `LLMUnavailableError` → explicit `503` / SSE error state (no fake canned summaries); cooperative `AbortController` cancel; worker concurrency `2` + transactional PR review persistence; constant-time webhook HMAC. |
| **P2 — Architecture & PR Reviewer UI** | [#7](https://github.com/gitamilabs/gitami/pull/7), [#8](https://github.com/gitamilabs/gitami/pull/8), [#9](https://github.com/gitamilabs/gitami/pull/9) | Split-pane redesigned PR Reviewer UI (`prHelpers.ts`, radial `0–100` gauge, collapsible Blast Radius & Evidence, file-grouped filterable Findings, Copy AI Export); Leiden community colors in `VisGraph`; `FULL` vs `INCREMENTAL` stage definitions; read-only `GET /api/prs`; `repository_index_states` persistence; canonical sorted-query HMAC + 25 MB cap; `UNWIND` batching & traversal guards. |
| **Live E2E Fixes (Caught in This Run)** | *this PR* | Fixed non-reactive Zustand getter selectors (`getActiveProject` / `getActiveBuilds`) across 7 web files that froze `Knowledge Sync`, `Knowledge Map`, `PR Audits`, `Sidebar`, and `TopBar`; added explicit **Sync PRs** CTA on `/prs` (after making `GET /api/prs` read-only); styled Knowledge Map markdown reports without `@tailwindcss/typography`; fixed `ReviewAgent` diff truncation (`6k → 16k`), enabled `json_mode=True`, prompted for security/auth/SSRF/data-leak bugs, and surfaced parse/empty failures in `checks_degraded`. |

### Automated Verification Baseline

- **`apps/api`:** `233 pass, 0 fail` (`1,270` assertions across 21 files) + `tsc --noEmit` clean
- **`apps/web`:** `72 pass, 0 fail` (`432` assertions across 11 files) + `tsc --noEmit` clean
- **`apps/ai`:** `321 pass, 0 fail, 1 skipped` (`ruff check` clean)

---

## 1. Project Creation & Repository Connection

Creating a project (`fair-hire-demo`) under `power-rangers`, connecting `AryanRacha/fair-hire` via the two-step GitHub App import wizard (Repository → Root Directory picker), and kicking off the first `INITIAL` Knowledge Sync run automatically.

```mermaid
flowchart LR
  Org["Workspace (/power-rangers)"] --> Create["Create Project Modal\nPOST /api/v1/teams/:slug/projects"]
  Create --> Overview["Project Overview\n(Empty Onboarding)"]
  Overview --> Step1["Connect Repo Modal\nStep 1: Select Repo"]
  Step1 --> Step2["Step 2: Root Directory Picker\nGET /github/repos/:id/directories"]
  Step2 --> Attach["Attach Repo & Auto-Trigger\nPOST /builds (type: INITIAL)"]
```

<video src="./media/01-project-and-repo-setup.mp4" controls muted playsinline width="100%">
  Your viewer does not support inline video. Watch: [01-project-and-repo-setup.mp4](./media/01-project-and-repo-setup.mp4)
</video>

| Create Project | Connect Repository | Root Directory Picker | Connected |
| --- | --- | --- | --- |
| ![Create project modal](./media/01b-create-project-modal.png) | ![Connect repo modal](./media/01d-connect-repo-modal.png) | ![Root directory picker](./media/01d2-root-directory-modal.png) | ![Repositories connected](./media/01e-repositories-connected.png) |

---

## 2. Full Ingestion (Knowledge Sync)

After connecting `AryanRacha/fair-hire`, the background worker (`JobsWorker`, concurrency `2`) streams NDJSON stage progress from `apps/ai` `POST /api/ingest`, persists stage updates to PostgreSQL, writes the structural AST graph to Neo4j, embeds project-scoped chunks into ChromaDB, and records `READY` in `repository_index_states`.

```mermaid
flowchart TD
  API["POST /api/v1/projects/:id/builds"] --> Queue["PostgreSQL background_jobs\n(JobsWorker, concurrency: 2)"]
  Queue -->|"POST /api/ingest\n(NDJSON stream)"| S1["1. SNAPSHOT\nDownload tarball (<=100 MB)"]
  S1 --> S2["2. DISCOVERY\nFilter & scope source files"]
  S2 --> S3["3. AST_ANALYSIS\nTree-sitter parse (TS/JS/Python)"]
  S3 --> S4["4. GRAPH_INDEXING\nBatch UNWIND → Neo4j\n(project_id scoped)"]
  S4 --> S5["5. SEMANTIC_INDEXING\nEmbeddings → ChromaDB\n(repo + branch + project_id)"]
  S5 --> S6["6. VALIDATION\nCleanup orphaned Package/Inferred\n& persist repository_index_states=READY"]
```

### Live Metrics (`fair-hire` Initial Sync `#f7f88636`)

- **Duration:** `40.19s` (`COMPLETED`, 6/6 stages)
- **Parsed:** `52` files · `246` symbols · `1,917` graph edges
- **Neo4j nodes:** `52` File · `25` Directory · `60` Function · `11` Method · `6` Interface · `6` Router · `78` Variable · `59` Package · `220` Inferred · `4` Test
- **ChromaDB vectors:** `151` entries in `knowledge_base` (zero `ChromaStore` warnings)
- **`repository_index_states`:** `main` → `READY`

![Knowledge Sync completed](./media/02b-ingestion-completed.png)

---

## 3. Reindexing (On-Demand Knowledge Sync)

Clicking **Re-run** on `#f7f88636` launches a second full indexing run (`#88eb6693`) while showing live progress badges across the **TopBar** (`SNAPSHOT`), **Sidebar** (`1 active`), and **Stage Stepper**. It replaces stale project-scoped data cleanly without affecting other projects or tenants.

- **Run `#88eb6693`:** `COMPLETED` in **`37.5s`** (`52` files · `246` symbols · `1,917` edges)
- **`repository_index_states`:** updated in place (`main` → `READY`)

<video src="./media/03-reindexing.mp4" controls muted playsinline width="100%">
  Your viewer does not support inline video. Watch: [03-reindexing.mp4](./media/03-reindexing.mp4)
</video>

| Live Reindexing (`1 active`) | Reindexing Completed (`RUNS (2)`) |
| --- | --- |
| ![Reindexing running](./media/03a-reindexing-running.png) | ![Reindexing completed](./media/03b-reindexing-completed.png) |

---

## 4. Knowledge Map & Architectural Report

`GET /api/v1/projects/:id/graph` fetches the project-scoped Neo4j graph, computes **Leiden communities**, **god nodes**, **cross-community edges**, and **import cycles**, and renders both an interactive `vis-network` canvas and a formatted architectural report.

```mermaid
flowchart LR
  UI["Knowledge Map (/graph)"] --> API["GET /api/v1/projects/:id/graph\n& GET /intelligence/graph-report/:repo"]
  API -->|"HMAC-signed + project_id"| AI["apps/ai /api/graph & /api/graph-report"]
  AI --> Neo[("Neo4j\nproject_id-scoped Cypher")]
  AI --> Analysis["Leiden Communities\nGod Nodes · Import Cycles"]
  Analysis --> Canvas["VisGraph Canvas\n+ Search & Filters"]
  Analysis --> Report["Markdown Report View"]
```

- **Graph summary:** `525` nodes · `1,335` edges · `12` Leiden communities · `26` folders · `52` files · `71` functions · `9` classes · `6` schemas · `82` variables · `59` packages · `220` inferred · `900` calls · `88` imports
- **Search verified:** typing `screenCandidate` instantly locates `screenCandidate (FUNCTION)` in `backend/src/utils/...`
- **Known follow-up:** uncached `GET /graph` took `15.3s` on `fair-hire` (candidate for caching community/analysis results per `indexed_commit_sha`).

<video src="./media/04-knowledge-map.mp4" controls muted playsinline width="100%">
  Your viewer does not support inline video. Watch: [04-knowledge-map.mp4](./media/04-knowledge-map.mp4)
</video>

| Interactive Knowledge Map | Symbol Search (`screenCandidate`) | Architectural Report |
| --- | --- | --- |
| ![Knowledge Map](./media/04a-knowledge-map.png) | ![Knowledge Map search](./media/04b-knowledge-map-search.png) | ![Knowledge Map report](./media/04c-knowledge-map-report.png) |

---

## 5. Intelligence Chat & Context Engine

Streaming Q&A over the indexed codebase via `POST /api/v1/intelligence/chat/stream` (SSE). The orchestrator combines Neo4j call-graph traversal, ChromaDB semantic retrieval, and source-snippet verification before streaming grounded citations back to the UI.

```mermaid
flowchart LR
  User["Prompt:\nTrace submitCandidate → screenCandidate"] --> API["POST /api/v1/intelligence/chat/stream"]
  API --> AI["apps/ai AutonomousAgentLoop"]
  AI --> Neo[("Neo4j Call Graph")]
  AI --> Chroma[("ChromaDB Vectors")]
  AI --> Src["Source Retriever\n(path-traversal guarded)"]
  Neo & Chroma & Src --> LLM["Gemini 3.5 Flash Lite\n(Orchestrator)"]
  LLM -->|"SSE thoughts + deltas + sources"| UI["ChatWindow.tsx\n5 sources & proof"]
```

- **Response time:** `20.24s` (live Gemini 3.5 Flash Lite — **no canned fallback**)
- **Grounding:** accurately traced `submitCandidate` (`backend/src/controllers/candidate.ts`) → `screenCandidate` (`backend/src/utils/mlService.ts`), error handling (`PENDING_REVIEW` fallback with score `0`), and attached **`5 sources & proof`**.
<video src="./media/05-intelligence-chat.mp4" controls muted playsinline width="100%">
  Your viewer does not support inline video. Watch: [05-intelligence-chat.mp4](./media/05-intelligence-chat.mp4)
</video>

![Intelligence Chat response with sources](./media/05a-intelligence-chat.png)

---

## 6. Redesigned PR Reviewer UI & Hard Stress Test (`fair-hire#7`)

Because `GET /api/prs` is now strictly read-only (P2-B), the UI exposes an explicit **Sync** button calling `POST /api/prs/sync`. Clicking **Sync** pulled all 7 pull requests from `AryanRacha/fair-hire`, including our intentionally buggy cross-file PR **[#7](https://github.com/AryanRacha/fair-hire/pull/7)**.

```mermaid
flowchart TD
  Sync["Click Sync → POST /api/prs/sync"] --> List["Master-Detail List\n(7 PRs loaded)"]
  List --> Review["Click Run / Re-review\nPOST /api/prs/:id/review"]
  Review --> Diff["Parse git diff (13,085 chars)\n& extract changed symbols"]
  Diff --> BR["Neo4j Blast Radius\n(5 files, 4 symbols)"]
  Diff --> Static["Deterministic Scans\n(Security · Conventions · Test Gap · AI Code)"]
  Diff --> LLM["Worker LLM Deep Review\n(Groq gpt-oss-120b, json_mode=True,\n16k diff window)"]
  BR & Static & LLM --> Score["Deterministic Risk Score (0–100)\n+ Verdict + Claude Code Export"]
  Score --> DB["PostgreSQL Transaction\n(pr_reviews + pr_issues)"]
  DB --> UI["Hero Gauge · Blast Radius Panel\n· File-Grouped Findings · Blocking Filter"]
```

### Live Evaluation Scorecard — `AryanRacha/fair-hire#7`

> **Verdict:** **`REQUEST_CHANGES`** · **Risk Score:** **`100 / 100` (High Risk)** · **Findings:** **`13` (`5` blocking, `8` warning)** · **Console/HTTP errors:** **`0`**

Before our `review_agent.py` fix, PR #7 returned `25/100 COMMENT` with only `1` warning (`test_gap`) because the diff was truncated at 6,000 chars and Groq output wasn't constrained with `json_mode=True`. After fixing those three lines, GitAmi caught **9 out of 9 planted bugs**:

| # | Planted Bug in `fair-hire#7` | Caught? | Severity | Reported Location |
| --- | --- | --- | --- | --- |
| 1 | `x-recruiter-id` header auth bypass | Yes | `blocking` | `backend/src/middlewares/auth.ts:12` |
| 2 | `token.slice(0, 24)` JWT cache collision | Yes | `blocking` | `backend/src/middlewares/auth.ts:22` |
| 3 | Unbounded `authCache` with no expiry | Yes | `warning` | `backend/src/middlewares/auth.ts:8` |
| 4 | SSRF via client-supplied `req.body.mlEndpoint` | Yes | `blocking` | `backend/src/controllers/candidate.ts:55` |
| 5 | `scoreCache` omits `requirements` (stale rescoring on `updateForm`) | Yes | `warning` | `mlService.ts:31` & `controllers/form.ts:84` |
| 6 | Mass assignment + dropped owner filter in `Form.findOneAndUpdate` | Yes | `blocking` | `backend/src/controllers/form.ts:71` |
| 7 | Premature `$inc: { candidatesCount: 1 }`, missing email normalization & orphaned Cloudinary cleanup | Yes (all 3) | `warning` | `backend/src/controllers/candidate.ts:27,30,38` |
| 8 | Unauthenticated `GET /:formId/export` PII exposure | Yes | `blocking` | `backend/src/routes/form.ts:9` |
| 9 | Unbounded `Promise.all` concurrency in batch scoring | Yes | `warning` | `backend/src/utils/mlService.ts:71` |
| + | *Bonus deterministic check:* source modified without tests | Yes | `warning` | `backend/src/controllers/candidate.ts:1` |

*(Honest note: Neo4j Blast Radius reported `LOW / 0 downstream` because the newly added/renamed symbols weren't called from existing indexed code on `main`. That's expected for new entrypoints, though symbol-to-file caller fallback would improve blast radius visibility when diffing controllers/middleware.)*

<video src="./media/06-pr-review-redesigned.mp4" controls muted playsinline width="100%">
  Your viewer does not support inline video. Watch: [06-pr-review-redesigned.mp4](./media/06-pr-review-redesigned.mp4)
</video>

| Synced PR List | Verdict Hero (`100/100 REQUEST_CHANGES`) | Blast Radius & Evidence |
| --- | --- | --- |
| ![PR list synced](./media/06a-prs-list.png) | ![PR #7 review hero](./media/06b-pr-review-hero.png) | ![Blast radius panel](./media/06c-pr-review-blast-radius.png) |

| Findings & Expanded Suggested Fix | Blocking Filter (`5`) |
| --- | --- |
| ![Findings with suggested fix](./media/06d-pr-review-findings.png) | ![Blocking filter view](./media/06e-pr-review-blocking-filter.png) |

---

## Quick-Start Notes (Environment Config)

1. **`INTERNAL_API_SECRET` in production / Docker:** `apps/api` and `apps/ai` refuse to boot when `NODE_ENV=production` without a shared `INTERNAL_API_SECRET` (32+ chars, not the dev default). Set it in your `.env` before running `docker compose up`.
2. **Model overrides:** Older defaults (`gemini-2.5-flash`, `llama-3.3-70b-versatile`) are retired on newer provider accounts. Override them via environment variables:
   ```bash
   LOCAL_LLM_URL=""
   ORCHESTRATOR_PROVIDER=gemini
   GEMINI_MODELS="gemini-3.5-flash-lite,gemini-3-flash-preview"
   WORKER_PROVIDER=groq
   GROQ_MODELS="openai/gpt-oss-120b,openai/gpt-oss-20b"
   ```
3. **Demo PR cleanup:** `AryanRacha/fair-hire#7` is intentionally left open for re-testing; close it whenever you no longer need it.
