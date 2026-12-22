# GitAmi — Brutal Competitor Analysis & Complete UI Teardown

> Written: December 2026 · Branch: `v2` (`feat/maintainer-overview-and-perf` / PR #12)
> Purpose: Zero-sugar-coating market research + line-by-line UI audit before the next major workspace redesign.

---

## Executive Truth (Read This First)

1. **You cannot out-build CodeRabbit, Greptile, Sonar, T3 Code, and Graphify at once.** Every category winner owns **one unmistakable loop**, hides all plumbing, and makes every pixel serve that loop.
2. **GitAmi's backend substance is already stronger than its UI lets on.** On `AryanRacha/fair-hire#7` (9 planted cross-file security & reliability bugs), GitAmi caught **9/9 (`100/100 REQUEST_CHANGES`)** — yet it hides that value inside a shell that looks like an internal developer debug console.
3. **Why GitAmi feels "leagues behind" today:**
   - The sidebar reflects **backend tables** (`Repositories`, `Knowledge Sync`, `Knowledge Map`, `Intelligence Chat`, `PR Audits`, `Activity`, `Settings`) instead of **maintainer jobs** (triage PRs, manage repos & issues, understand impact, invite teammates).
   - **Internal plumbing leaks everywhere** (`Neo4j`, `ChromaDB`, `FastMCP`, `src/ai_service/prompts/*.py`, `0 Disk Writes`, `Installation ID`, dead `Pinecone`/`Qdrant` branches).
   - **Broken trust details:** `AdvancedSettings.tsx` literally claims edits persist to Python files when they are in-memory only; `activity/page.tsx` lists *every* GitHub App repo as "Repository connected" and defines `pr_reviewed` as dead code; mobile collapses nothing.

### The Wedge GitAmi Should Own

> **One-line positioning:** *A GitHub-native maintainer workspace that combines Greptile-grade codebase context, CodeRabbit-grade PR triage, and T3 Code-grade live sidebar/workspace UX — without forcing you to bolt 4 tools together.*

> **First 5 Minutes (aha-moment):** Connect a GitHub repo → within 60 seconds, land on **Overview** showing your riskiest open PRs, exact cross-file blast radius, real blocking security findings, and a one-click fix PR — zero infra jargon visible anywhere.

---

## Part 1: Brutal Competitor Deep-Dive

### Category A — AI PR Review & Codebase Context

| Competitor | Why People Pay for It | Killer UX Pattern to Steal | Real Weaknesses / Complaints | Pricing (2025–26) |
| --- | --- | --- | --- | --- |
| **CodeRabbit** | Fast, low-noise line comments, clear PR summaries, one-click fixes, **CodeRabbit Triage** (sorts PR queue by risk/value). | **Triage-first PR inbox** + concise collapsible walkthrough inside the PR thread. | Hourly per-dev review caps (5–8/hr); friction around auto-renewal & cancellation; feels bolted onto GitHub rather than a full workspace. | $24–$90/dev/mo (Essentials → Advanced); free public repos |
| **Greptile** | **Whole-codebase graph context** — actually catches cross-file bugs others miss; MCP integration pulls findings into Claude Code / Cursor. | **Zero-visible-graph UX:** users get the benefit of a repo graph without babysitting 87 filter buttons. Strong MCP bridge. | **Surprise "flex usage" billing** complaints when credit meters run unchecked; less focused on team/workspace management. | ~$1/review credit (pooled PAYG, no seat fee) |
| **Graphite (Agent / Diamond)** | Built for high-velocity teams using **stacked PRs** and merge queues; clean review inbox directly in their workspace. | **Review Inbox speed** — keyboard-first, calm density, GitHub-native state (checks, approvals, mergeability) front and center. | Heavy lock-in to stacked-PR workflow; opaque enterprise pricing for larger teams. | ~$40/user/mo (Team) |
| **Qodo (PR-Agent)** | Multi-agent quality: **test generation**, Linear/Jira ticket compliance, custom governance rules; self-hostable OSS core (`PR-Agent`). | **Governance rules as code** (human-readable policies, not raw Python system prompts). | Multi-agent runs burn credits fast; self-hosted OSS carries Docker/LLM-key maintenance burden. | Starts $30/mo pooled (~2,000 credits); OSS free |

**Brutal truth vs GitAmi:**
- GitAmi's **substance** (AST graph + cross-file review + `Copy AI Export` + `Fix Selected`) is genuinely competitive with Greptile/CodeRabbit.
- GitAmi's **packaging & GitHub depth** are far behind: no PR checks/CI status badges, no inline diff viewer with comment anchors, no mergeability/reviewer state, no Slack/Linear links, no GitHub PR comment posting loop visible in the UI.

---

### Category B — Code Health & Static Analysis

| Competitor | Why People Pay for It | Killer UX Pattern to Steal | Real Weaknesses / Complaints | Pricing / Model |
| --- | --- | --- | --- | --- |
| **SonarCloud / SonarQube** | Deterministic **Quality Gates** across 30+ languages (bugs, smells, duplication, coverage) that block merges predictably. | **Single pass/fail Quality Gate bar** on every repo & PR — instant executive/maintainer clarity. | **Notorious alert fatigue** and noisy low-value style warnings; teams end up muting rules. | Tiered SaaS / Enterprise |
| **Semgrep** | Fast, AST-based security rules that mimic the target language; excels at secrets, injection, and supply chain. | **Readable, concise rule cards** explaining *why* a rule fired and *how* to fix it — zero fluff. | Narrow security-only focus; deep cross-file dataflow requires paid Pro tier. | OSS + Paid Pro/Team |
| **CodeScene** | **Behavioral analysis via Git history** — identifies *Hotspots* (fragile files changed constantly) and prioritizes tech debt by business cost. | **Risk-by-churn prioritization** — stops drowning maintainers in flat rule counts. | Not an AppSec scanner; weaker on fresh repos with short commit history; steeper conceptual shift. | SaaS / Enterprise |

**Brutal truth vs GitAmi:**
- Steal **Sonar's single Quality Gate** + **Semgrep's crisp `why`/`fix` rule clarity** + **CodeScene's churn/hotspot signal** (GitAmi already has git access — computing file churn takes ~50 lines and immediately upgrades Blast Radius!).
- **Do NOT** copy Sonar's noisy wall of 400 trivial code smells.

---

### Category C — Agentic Workspace, Sidebar & GitHub UX (The Bar You Named!)

| Competitor | Why Users Love It | Exact UX Signature to Steal | Brutal Lesson for GitAmi |
| --- | --- | --- | --- |
| **T3 Code** | Local-first control plane unifying multiple agents (Claude Code, Codex, etc.) with **native Git worktrees**, live turn diffs, and one-click commit/push/PR. | **Rich, alive sidebar:** projects grouped with live thread/task status dots, active branch/worktree context, instant action buttons — zero dead navigation. | T3 Code's sidebar answers *"what is running, on which branch, and what needs me?"* at a glance. GitAmi's sidebar is just 8 static links. |
| **Linear** | Best-in-class triage speed, calm visual hierarchy, keyboard-first (`⌘K`), issue-to-agent dispatch (routes tickets to Devin/Cursor/Claude Code). | **`⌘K` command palette**, instant list filtering, calm monochrome + semantic status dots, issue/PR state pills. | Linear proves **density ≠ bloat**. High signal per pixel beats giant padded cards every time. |
| **Vercel** | Effortless project lifecycle: connect repo → live deployment status pill → logs drawer → clean **left sub-nav Settings** with zero infra noise. | **Deployment-style Sync Pill** (opens slide-over logs drawer), **left-rail Settings IA**, single-purpose Overview focused on latest status + errors. | Vercel *never* puts `Build Logs` as a giant permanent page competing with the main workflow when everything is green. |
| **Cursor Cloud Agents / Devin** | Async execution in isolated sandboxes returning **merge-ready PRs with logs & screenshots**. | **Transparent execution trail:** plan → approve → diff → tests passed → PR link. | GitAmi's `Code Agent` spec promises this exact loop — don't show fake/empty agent tabs until this loop actually works end-to-end. |

---

### Category D — Codebase Mapping & Exploration

| Competitor | Why People Use It | UX Pattern to Steal | Real Weaknesses |
| --- | --- | --- | --- |
| **Graphify** | Local-first Tree-sitter AST + Leiden clustering → crisp interactive `graph.html` + `GRAPH_REPORT.md` outlining god nodes and coupling. | **Canvas-first purity:** graph fills the viewport immediately; report highlights *what's fragile* (god nodes, cycles, surprising cross-module edges). | Manual re-indexing; single-repo scope; no PR/team workspace. |
| **Sourcegraph Cody** | Enterprise multi-repo code search & cited Q&A backed by a massive centralized graph. | **Cited exact file/line snippets** with zero visual graph clutter when you just want an answer. | Heavy infra footprint; expensive enterprise shift; opaque graph traversal. |

**Brutal truth vs GitAmi:**
- GitAmi's `Map` should behave like **Graphify** (full canvas, zero clutter, god-node/cycle insights) when you open it — and like **Sourcegraph** (invisible graph, instant cited answers) when you're in **Chat** or **PR Review**.

---

## Part 2: Brutal Page-by-Page UI Teardown (Every Route & Tab)

Ratings are **honest scores out of 10** compared against **Vercel / Linear / T3 Code / CodeRabbit / Greptile**.

| Page / Component | Score | Brutal Verdict | Delete / Cut Immediately | Fix / Rebuild |
| --- | :---: | --- | --- | --- |
| **Landing (`/`)** | `5/10` | Reads like a backend architecture whitepaper. | `0 Disk Writes`, `100% Strict Graph Equivalence`, `AST-Level Static Code Graphs`, `Governed Context Engine` jargon; awkward 2-line wrap on `"0 Disk Writes"`. | 1-sentence outcome headline + live screenshot/video of **PR #7 caught at `100/100`** + crisp `Sign in with GitHub`. |
| **Workspace (`/[team]`)** | `6/10` | Clean Vercel list when >1 project; auto-redirects straight into Overview when 1 project. | Leftover `"Building"` pill text (should be `"Syncing"`). | Add open PR count, blocking findings pill, and last sync commit SHA per project row. |
| **Overview (`/[team]/[project]`)** | `7/10` *(post-PR #12)* | Huge jump after PR #12! Quiet KPIs + **Needs Attention** + compact **Repositories** row. | Still missing a compact **Recent Activity** feed and real indexed commit SHA (currently shows `HEAD` or duration). | Add **GitHub CI/check status**, **repo churn hotspots**, and inline `Add Repo` / `Sync` actions so `Repositories` page can be deleted. |
| **Repositories (`/repositories`)** | `3/10` | **Redundant thin wrapper.** Only 1 row with 3 buttons — zero reason to exist as its own sidebar item. | Delete as a standalone page. | Merge completely into **Overview → Repositories** and **Settings → GitHub**. |
| **Knowledge Sync (`/builds`)** | `5/10` | Good live stepper, **wrong prominence** — indexing is plumbing, not a top-level destination. | Copy icon next to `Commit` literally copies `"HEAD"`. Remove from sidebar! | Demote to a **TopBar status pill** (`● Ready · 47def85` / `↻ Syncing 2/6`) that opens a slide-over drawer with run history, stage logs, `Cancel`, `Re-run`. |
| **Knowledge Map (`/graph`)** | `5.5/10` *(post-PR #12)* | Better with drawer collapsed, **still cramped** (`87` buttons, missing `<h1>`, `6.5s` cold / `884 KB` payload for 52 files). Breaks on mobile. | Redundant preset + scope + layout + zoom + spotlight buttons crowding one row. | Trim toolbar to **Search · Preset · Filters toggle · Graph/Report**. Make filter drawer a **bottom sheet on mobile**. Add **god nodes / cycles summary** in Report & gzip/trim JSON. |
| **Intelligence Chat (`/chat`)** | `6/10` | Clean empty state with 4 smart starters + live cited answers (`20s` Gemini). Missing `<h1>`. | **24s cold stall** on un-warmed `/api/repos` + duplicate `/api/config` fetch (fixed event-loop block in PR #12; still add loading/warm state + dedupe). | Add **thread list in sidebar/drawer**, quick agent action chips (`"Review PR #7"`, `"Explain auth.ts"`), and collapsible right-hand proof/citation drawer. |
| **PR Audits (`/prs`)** | **`8/10`** *(post-PR #12)* | **Strongest page in GitAmi.** Split-pane layout, radial gauge, Blast Radius, file-grouped findings, Copy AI Export, risk-sorted queue. | Redundant `100 / 100` pill beside the `100/100` radial gauge; broken `390px` mobile layout (fixed desktop Sidebar!). | Add **real GitHub state** (CI checks, mergeable, reviewers, PR comments), **inline diff preview** per finding, **category filter pills** (`Security`, `Reliability`, `Logic`), and file-level fallback in Blast Radius. |
| **Activity (`/activity`)** | **`2/10`** | **Broken & misleading.** Lists *all 11 GitHub App repos* (even unattached ones!) as `"Repository connected"`; `pr_reviewed` is **dead code**; leftover `"Build #..."` text. | Delete as a standalone page. | Replace with a real backend-backed **Recent Activity** feed (PR reviewed, fix PR opened, member invited, sync failed) folded into **Overview** / TopBar bell. |
| **Settings — Shell** | `3/10` | Cramped **6 horizontal top tabs** trying to mix Workspace settings, Project settings, and internal AI debug state. | Move off horizontal tabs into a **Vercel-style left sub-nav** separated into **Project** vs **Workspace**. | Only expose settings maintainers actually touch (General, Team & Access, GitHub, Review Rules, Models). |
| **Settings → `General`** | `4/10` | Has a self-link `"Team Settings →"` inside Settings; duplicates user profile already in bottom-left sidebar. | Remove redundant profile dump & self-link. | Keep **Project/Workspace name, slug, danger zone (delete)** — crisp 2-section form. |
| **Settings → `Project Details`** | `4/10` | Barely warrants its own tab. | Merge into `General`. | — |
| **Settings → `Team & Members`** | `5.5/10` | Actually works against the API (add/role/remove), **but** no email invites, no shareable invite link, no pending invites state, buried in a 584-line file mixing team rename/delete + switcher. | Extract team rename/delete to `General`. | Add **email / GitHub username invite + copyable invite link + pending list** + clean `Owner / Maintainer / Viewer` role picker. |
| **Settings → `GitHub App`** | `3.5/10` | Brochureware. Shows raw `Installation ID: 156380091` + static marketing cards (`Pull Request Reviews`, `Webhook Event Sync`). | Delete static capability cards and raw ID noise. | Show **attached repos, default branch, root dir, webhook health + last delivery timestamp, auto-review toggle, Sync/Disconnect**. |
| **Settings → `AI & Vector Engine`** | **`2/10`** | **Pure internal debug view** (`CHROMADB`, `qwen2.5-coder:1.5b`, dead `Pinecone Index` / `Qdrant Collection` fields, `Ollama / vLLM / LM Studio` card). | Delete vector DB & candidate model list dumps from user Settings! | Replace with clean **Models & Keys**: Orchestrator/Worker dropdown, provider status dot (`Connected` / `Missing key`), BYOK support later. |
| **Settings → `Advanced Prompts`** | **`2/10`** | **Actively misleading.** UI claims *"Edits persist to Python prompt definitions"* and displays dead path `src/ai_service/prompts/{key}.py`, while P0-C moved overrides to **in-memory** (lost on restart!). | Delete raw system-prompt editor from standard Settings. | Replace with **Review Rules** (auto-review on open/sync, blocking threshold, ignored globs, custom team conventions persisted in Postgres!). |

---

## Part 3: Locked Target Information Architecture

### Ideal Sidebar (5 Items + Settings, Alive Like T3 Code)

```text
[GitAmi]  [team / project ▾]
──────────────────────────────
  Overview                 ← KPIs + Needs Attention + Repos + Activity
  Pull Requests      [1]   ← live badge = high-risk open PRs
  Issues                   ← (ship only when Issue Agent backend is ready)
  Map                      ← full-canvas Graphify + Report toggle
  Chat                     ← Context Engine Q&A + recent threads list
──────────────────────────────
  Settings                 ← left sub-nav: General · Team & Access ·
                             GitHub · Review Rules · Models
```

**TopBar (ultra-thin, Vercel + T3 Code style):**
`team / project` breadcrumb · **`⌘K` Command Palette** (jump to PR, symbol, repo, page) · **Sync Pill** (`● Ready · 47def85` → slide-over drawer) · Notifications Bell · Avatar.

**Mobile (`< md`):**
- Sidebar collapses to a **hamburger drawer** (fixes crushed `390px` layout completely).
- Map filter panel becomes a **bottom sheet**.
- PR Audits switches cleanly between List view and Detail view with a back button.

---

## Part 4: Recommended Execution Roadmap

| Phase | Scope | Why Now |
| :---: | --- | --- |
| **Phase 1 — Quick Cleanup & Real Trust** *(1–2 days)* | Collapse sidebar on mobile; delete `Repositories` & `Activity` pages (fold into Overview); demote `Builds` into a **TopBar Sync Drawer**; remove misleading `AdvancedPrompts` / dead `Pinecone`/`Qdrant` UI; add real commit SHA instead of `"HEAD"`. | Immediately removes ~50% of the bloat and every misleading screen. |
| **Phase 2 — Settings Redesign & Team Invites** *(2–3 days)* | Left sub-nav Settings (`General`, `Team & Access`, `GitHub`, `Review Rules`, `Models`). Wire real **DB-backed invites** (shareable invite link + pending state) and **Postgres-backed Review Rules** (ignored paths, auto-review toggle, team conventions). | Makes GitAmi genuinely usable by a real team of maintainers. |
| **Phase 3 — T3 Code-Grade GitHub Depth** *(3–5 days)* | Sync real GitHub **CI check runs, mergeability, reviewer state, PR comments** into PR Audits; add **inline diff viewer** anchored to findings; add **file-level caller + git-churn hotspot fallback** to Blast Radius; add **`⌘K` command palette**; live status dots in sidebar. | Crosses the gap from "nice PR reviewer" to **"real maintainer workspace"**. |
| **Phase 4 — Close the Loop (Code + Issue Agents)** | Test & polish **Fix Selected using AI** end-to-end (plan → approve → draft PR with diff); build real **Issue Agent** triage tab; run [BENCHMARK_GUIDE.md](file:///home/aryanracha/Coding/projects/gitami/docs/product/BENCHMARK_GUIDE.md) against CodeRabbit/Greptile on 10–20 real PRs. | Turns GitAmi's multi-agent architecture into an undeniable wedge. |
