# Benchmarking: audit and implementation plan

Date: 2026-10-31
Status: **awaiting approval — no source code written for this milestone.**
Source of truth: the benchmarking brief. `docs/BACKEND_BENCHMARK_PLAN.md` is background
and its earlier milestone numbering is superseded where it disagrees.

---

## 1. Audit

### 1.1 What already exists

The benchmark feature is **not greenfield**. Roughly half the backend exists and is
tested; the execution path, persistence drivers, CLI, and console do not.

| Area | State | Evidence |
| --- | --- | --- |
| Domain schemas | **Exists**: suites, tasks, candidates (model/router), run config, run/item states, manifest. Budget is required (`budgetUsd` positive). Judge config carries the self-grading override. | `server/bench/core/schemas.ts` |
| Factories | **Exists**: deterministic suite ids/hash, seeded task sampling, idempotent item ids `${run}|${task}|${candidate}|${repeat}`. | `server/bench/core/factory.ts` |
| Storage port | **Exists**: suites/tasks/runs/items/judgments, `claimItems`, `releaseExpiredLeases`, `requeueItem`, filters, counts. | `server/bench/core/storage.ts` |
| SQL schema | **Exists**: D1/SQLite-compatible migration statements, including `UNIQUE (run_id, task_id, candidate_key, repeat_idx)`. | `server/bench/core/migrations.ts` |
| Storage drivers | **Missing**: only `MemoryBenchStore`. No SQLite or D1 implementation, no D1 binding. | `server/bench/core/memory.ts`, `wrangler.jsonc` |
| Engine | **Mostly exists**: `ready → running ↔ paused → completed/cancelled`, lease + expiry, step limit, budget stop, per-provider caps, retry/requeue, pause/resume/cancel/clone, estimate, manifest, routing report. | `server/bench/engine/engine.ts` |
| Executor | **Missing**: runtime injects `unavailableExecutor`, so every item fails today. There is no chat-completions route. | `server/runtime.ts` |
| Scheduler | **Missing** as a port. Only the ClientDriven `/step` endpoint exists; no InProcess loop, no Queue driver, no scheduled finalization. | `server/gateway/bench-api.ts`, engine |
| Task sources | **Exists**: 60-task built-in smoke set (10 × 6 categories), JSONL/CSV parsers with 5 MB / 10k caps, HF sampler (allowlisted host, 100-row pages, 500 cap, seed, license/attribution, cache by suite id). | `server/bench/sources/{builtin,parse,huggingface}.ts` |
| Scorers | **Exists**: exact, contains, regex, numeric, choice, json-schema, judge parsing + guard + pairwise helper, `none`; local-only code execution. | `server/bench/scorers/*` |
| Judge runtime | **Missing**: no model caller, no rubric/temperature wiring, no pairwise run mode, no judge cost source in production. | `server/bench/scorers/judge.ts` has helpers only |
| Stats | **Exists and tested**: Wilson, seeded bootstrap, McNemar exact, Holm, Pareto, oracle + regret, energy table with caveat, summary, templates that never overclaim. | `server/bench/stats/*` |
| Routing report | **Exists**: quality retained, cost/latency/energy saved, oracle regret (including routing accuracy), headline template. | `server/bench/stats/report.ts` |
| Admin API | **Exists**: suites CRUD, HF import, dry-run estimate, runs list/detail, start/pause/resume/cancel/clone/step, items, JSON/CSV export, report, compare. | `server/gateway/bench-api.ts` |
| CLI | **Missing**. No `bench` commands, no CLI entry point. | `package.json`, `scripts/` |
| Console | **Missing**. No `/benchmarks` route, no nav entry, no wizard, no run page, no MSW bench handlers. | `src/app`, `src/components/shell/nav-items.ts`, `src/lib/mock` |
| Config | **Partial**: step items (20 default), output cap, code-exec flag, HF token. | `server/config/config.ts` |
| Tests | 231 passing overall. Bench coverage: engine (resume, budget, pin, concurrency, retries, control, estimate), stats (hand-computed), scorers (edge cases), sources, API contract. | `server/bench/**/*.test.ts`, `server/gateway/app.test.ts` |

### 1.2 What is missing against the brief

1. **Nothing can execute.** No gateway chat route / executor, so a run produces only failed items.
2. **No durable storage driver.** Crash-resume is proven only against an in-memory store; a process restart loses everything. D1/SQLite drivers and bindings are absent.
3. **No scheduler port or three drivers.** ClientDriven exists implicitly; InProcess and Queue-driven do not.
4. **No judge execution** (rubric call, temperature 0, retries, cost) and no pairwise run mode.
5. **Finalization runs inside a request handler**, including bootstrap resampling — explicitly forbidden by the brief and risky on Workers Free.
6. **Holm correction is not applied** in `POST /runs/:id/compare`; `adjustedPValue` is just the raw McNemar p-value.
7. **Routing report lacks a top-level routing-accuracy/Pareto payload** for the UI; routing accuracy is nested under `oracleRegret`, Pareto is only in the run summary. No per-task labels export for router training.
8. **Energy is not configurable and ignores size class** (always `unknown`), so routing energy comparisons are coarse.
9. **Upload body is parsed before the 5 MB check**; only the parser enforces the limit.
10. **Candidate validation is weak**: no catalog existence, provider-configured, rubric-existence, or judge-model checks at creation.
11. **`none`-graded tasks inflate accuracy** (score 1 counted as correct) in summary/pass metrics.
12. **No CLI**, **no console**, **no MSW bench mocks**, **no axe/screenshot coverage** for bench routes.
13. **No known-answer validation suite** (mock providers with fixed accuracy/price) and no end-to-end run on local + `wrangler dev`.
14. **No "Do the claims hold?" view**, though `catalog/research/models.jsonl` exists (999 models) so the brief makes it in scope.

### 1.3 Environment / repo reality

- Single Next.js app with **npm**, code under `server/` and `src/`; there is no `packages/` or `apps/` workspace and no pnpm.
- `AGENTS.md` describes a pnpm monorepo. Previous work already runs in this repo as `server/bench`, `npm run verify`.
- Workers config has no D1, Queue, or Durable Object bindings.
- `npm run verify` = typecheck + lint + test + build; it currently passes (231 tests).
- Playwright is configured for one Chromium project at 1280 px; screenshot specs exist for current routes only.

---

## 2. Conflicts to resolve before coding

| # | Conflict | Evidence | Proposed resolution | Needs approval |
| --- | --- | --- | --- | --- |
| C1 | Brief says `packages/bench`, pnpm workspaces, `pnpm verify`. Repo is one Next app with npm and `server/bench`; `AGENTS.md` describes the monorepo. | `package.json`, folder layout, `AGENTS.md` | Keep `server/bench` and add `npm run verify`; record the deviation in `docs/decisions/`. Moving 5k lines into a fake workspace adds risk without changing behavior. | Yes |
| C2 | Brief says Benchmarks is the fifth destination. The nav already has five (Home, Playground, Models, Routing, Activity). | `src/components/shell/nav-items.ts` | Move Activity to a Home tab (URL `/activity` still highlights Home) and give Benchmarks the fifth slot, exactly as `docs/FRONTEND_PLAN.md` amendment A2 says. | Yes |
| C3 | Brief forbids heavy statistics in request handlers, but the engine computes the full summary (including 2,000-resample bootstrap) inside `runStep`, which `/step` calls. | `engine.ts` `finishIfIdle`/`stopAtBudget` → `summarize` | Add a finalize step: `runStep` only marks the run `finalizing` when work is exhausted; a separate finalize call/queue message computes and caches the summary. Keep an inline fallback for local mode. | Yes |
| C4 | Brief requires resumable runs; storage is memory-only, so a restart loses items. | `server/runtime.ts`, only `MemoryBenchStore` | Implement the existing SQL schema as a SQLite driver (local) and D1 driver (Worker), plus a memory driver for tests. Select by runtime. | Yes |
| C5 | Brief requires three schedulers; only the client step endpoint exists. | `bench-api.ts` has `/step`; no `JobScheduler` | Add a `JobScheduler` port with `InProcess` (local/CLI), `ClientDriven` (default on Workers), and `Queue` (optional, requires a Queues binding and plan check). Queue failure must fall back to ClientDriven. | Yes |
| C6 | Brief: judge cost counts toward budget and self-grading is guarded. Helpers exist, but nothing calls a judge model, so cost is always zero. | `scorers/judge.ts` unused by engine | Wire a judge executor through the same gateway executor, temperature 0, rubric JSON, one retry, cost recorded per judgment and added to spend. | No (required) |
| C7 | Brief: Holm correction and "clearly better" only below 0.05. `compare` returns raw p as adjusted. | `bench-api.ts` `adjustedPValue: pValue` | Apply `holm.ts` across the selected comparisons; store both raw and adjusted; template already gates on adjusted p. | No (required) |
| C8 | Brief: energy from a configurable table. Table is hard-coded and reports use `unknown` size class. | `stats/energy.ts`, `stats/report.ts` | Make the table a versioned config value; pass candidate size class from the catalog; label every surface. | Yes (config shape) |
| C9 | Brief: 5 MB upload cap. API Zod body has no max; parser checks after the whole body is in memory. | `bench-api.ts` `createSuiteBody.text` | Add a byte cap at the Hono boundary and reject `Content-Length` over 5 MB before parsing. | No (required) |
| C10 | Brief: CLI at `bench run|status|compare|export`. No CLI exists and no workspace for `apps/cli`. | `package.json`, `scripts/` | Add `scripts/bench.ts` + `npm run bench -- ...` now; split into `apps/cli` only if C1 flips to a real workspace. | Yes |
| C11 | Brief: pin by default. Engine sets `pinProvider`, but only when the candidate has a provider; the wizard must choose one. | `engine.ts`, candidate schema | Require a provider for model candidates in the wizard/API when pinning; return 400 if absent. Router candidates keep normal routing and record the served endpoint. | No (required) |
| C12 | Brief: routing accuracy and Pareto in the routing report. They exist but routing accuracy is nested and Pareto only in summary. | `stats/report.ts`, `stats/summary.ts` | Return `routingAccuracy`, `pareto`, and per-task labels from the report/export paths; keep the existing numbers unchanged. | No (required) |
| C13 | `none`-graded tasks count as correct, inflating pass rate and cost per correct answer. | `stats/summary.ts` excludes only `judge` | Exclude `none` from correctness, pass rate, and cost-per-correct; still report score/latency/cost. | No (required) |
| C14 | HF registry ids/licenses were written from prior knowledge; brief says verify at implementation. Seed sampling always fetches offset 0 before seeded pages. | `sources/huggingface.ts` | Live-verify every dataset/config/split/license, store the verified source and date; document the fixed first page in the method note or seed it too. | Yes (license acceptance) |
| C15 | Brief: "Do the claims hold?" only if `catalog/research/models.jsonl` exists. It does (999 models), so the view is in scope. | `catalog/research/models.jsonl` | Add the view, comparing claimed affinity with measured scores, and show evidence level; never claim A-level evidence. | No |

---

## 3. Proposed architecture (delta only)

- **Executor port** (`server/gateway/execute.ts`): one function the engine and judge both call, returning output, usage, cost, endpoint/provider served, latency, and retry classification. No HTTP self-call.
- **Storage drivers**: `server/bench/core/sqlite.ts` (local) and `.../d1.ts` (Worker) implement `BenchStore`; migrations run on startup; memory stays for tests.
- **Scheduler port** (`server/bench/scheduler.ts`):
  - `InProcessScheduler` — loop until paused/completed; local server and CLI.
  - `ClientDrivenScheduler` — existing `/step`; UI keeps the tab open; K=20 on Free.
  - `QueueScheduler` — optional; enqueue `{ runId }`, step, re-enqueue while work remains; verify plan support, else refuse and fall back.
- **Finalization** (`POST /runs/:id/finalize` or a finalize job): computes `summary` once, caches it on the run, and never runs inside a step. `runStep` returns `needsFinalize`.
- **Statistics**: Holm applied to the comparison family; summary/energy computed at finalization only.
- **Validation suite**: mock providers with fixed accuracy/price, deterministic costs, hand-computed expected results.

No per-token path changes; the router is untouched.

---

## 4. Workstreams and folder ownership

| WS | Owns | Deliverables | Depends on |
| --- | --- | --- | --- |
| A. Executor and gateway | `server/gateway/execute.ts`, adapters wiring, `server/runtime.ts` | Chat completion execution used by bench + judge; pin/fallback behavior; served endpoint recorded | — |
| B. Bench core and storage | `server/bench/core` | SQLite + D1 drivers, migration runner, contract tests, atomic lease on both | A (for e2e) |
| C. Sources | `server/bench/sources` | Body cap, verified HF registry, seed fix, license/attribution in suite | — |
| D. Scorers and judge | `server/bench/scorers`, `server/bench/judge` | Judge runner (temperature 0, rubric, retry, cost), pairwise mode, code-exec opt-in gate, scorer tests | A |
| E. Engine and scheduler | `server/bench/engine`, `server/bench/scheduler.ts` | Finalize-off-handler, three schedulers, candidate validation, cancel semantics | B, D |
| F. Stats, report, export | `server/bench/stats` | Holm wiring, configurable energy with size class, routing accuracy + Pareto, labels JSONL export | E |
| G. API and CLI | `server/gateway/bench-api.ts`, `scripts/bench.ts` | Missing routes (finalize, labels export), validation, CLI `run/status/compare/export` on the same engine | E, F |
| H. Console | `src/app/benchmarks/**`, `src/components/benchmarks/**`, `src/lib/api/bench.ts`, `src/lib/mock/handlers.ts`, nav | List, 3-step wizard, run page, one leaderboard, one scatter, tasks/setup tabs, claims view, MSW mocks | G mocks |
| I. Validation | `server/bench/validation`, `e2e/` | Known-answer suite, crash/budget/pin e2e, axe, screenshots at 390/720/1280 light+dark | all |

Parallelism: A and C start immediately; B in parallel; D after A's interface lands; E after B/D; F can start with E's types; G after E/F; H mock-first against the frozen Zod contract (can start in wave 1); I last.

---

## 5. Waves and gates

**Wave 0 — unblock execution (must pass before UI work):**
A (executor), B (SQLite/D1 drivers), C3 (finalize off request handler), C11 (pin provider requirement), C12/C13 (metrics correctness), C6 (judge runner).
Gate: existing 231 tests green; new executor, storage-contract, judge, and finalize tests; `npm run verify`; `npm run research:validate` still 0 hard findings.

**Wave 1 — engine and schedulers:**
Finalize endpoint/job, InProcess + ClientDriven + optional Queue, candidate validation, budget-step test on real executor, crash-resume against SQLite.
Gate: crash-resume, budget, pin, per-provider concurrency, retry-after tests pass on SQLite and memory; no summary work inside a step.

**Wave 2 — API and CLI:**
Missing routes, Holm in compare, labels export, body cap, CLI commands.
Gate: API contract tests, CLI end-to-end against the mock executor, JSON/CSV/labels round-trip.

**Wave 3 — console (mock-first, then real):**
Nav change, Benchmarks list, 3-step wizard with estimate + spend limit + provider disclosure, run page (progress, spend, one leaderboard ≤6 columns, one scatter, template sentence), Tasks tab with "they differ" filter, Setup tab with manifest/export.
Gate: MSW handlers validated against shared schemas; axe zero serious; screenshots 390/720/1280 light+dark; keyboard and 48 dp checks.

**Wave 4 — claims view and validation:**
"Do the claims hold?" against `catalog/research/models.jsonl`; known-answer validation suite; e2e on local and `wrangler dev`; optional real $0.50 smoke run if keys exist.
Gate: reported scores/costs/Pareto/oracle equal hand-computed values; conformance on both runtimes; full `npm run verify`.

Each wave ends with `npm run verify` (C1) and a written summary; no wave starts before the previous gate passes.

---

## 6. Acceptance mapping

| Brief requirement | Proof |
| --- | --- |
| Mock providers with known accuracy/price equal hand-computed results | `server/bench/validation/known-answer.test.ts` + fixture table |
| Crash-resume, no duplicates/lost items | Engine test restarted over SQLite store; item count and unique keys |
| Budget cap | Existing test plus SQLite variant; spend ≤ limit + one step, skipped labeled |
| Pin test | Mock executor that fails the pinned provider; no fallback, served endpoint recorded |
| Scorer edge cases | Existing table-driven tests extended (`#### 1,234`, `\boxed{}`, ambiguous letters, malformed judge JSON, timeout) |
| Holmes/Holm + no overclaim | Compare route uses adjusted p; template tests |
| Statistics correctness | Existing hand-computed Wilson/McNemar/bootstrap/oracle tests |
| HF limits/license | Fixture tests for 100-row pages, 500 cap, cache, allowlist; license surfaced |
| Code-exec local/opt-in | Unavailable on Worker; warning text; timeout test |
| Admin API + CLI parity | Contract tests + CLI e2e on the same engine |
| Console UX rules | One leaderboard ≤6 columns, one scatter, one sentence; axe zero serious; screenshots |
| Do claims hold | View + API over research JSONL with evidence levels |

---

## 7. Risks

1. **Executor is a prerequisite.** Without it every benchmark item fails; this wave must land first, and it is also the largest hidden dependency.
2. **Workers CPU/subrequests.** Free plan: 20 items/step and 10 ms CPU. Finalization and resampling must move out of the handler; Queue support is plan-dependent. Fallback is ClientDriven.
3. **D1/SQLite parity.** Atomic claim must be tested on both; a subtly different lease query can duplicate items.
4. **Budget overshoot** is bounded by one step by design; the UI must say so and never imply an exact cap.
5. **Provider variance** (quantization, serving stack) makes pinned results provider-specific; the manifest records endpoints.
6. **Judge bias and cost.** Self-grading guard, order swap, temperature 0, separate cost line; malformed JSON retried then counted as error.
7. **Public datasets**: contamination, gated access, license terms; verify each registry entry live before shipping, and show attribution.
8. **Code execution is not a sandbox**; local-only and opt-in, with a visible warning.
9. **Console scope** is the largest new surface; mock-first against frozen schemas, one table + one chart, axe and screenshots as gates.
10. **Nav change** (C2) touches every route's shell; do it once, early, with the existing screenshot suite.
11. **Repository drift** (C1): no pnpm workspace; commands in the brief must be translated or they will not run.

---

## 8. Out of scope

Billing, public leaderboard, embeddings, learned-router retraining, a real security sandbox for code execution, team accounts, and any change to routing behavior itself.

---

## 9. Approval checklist

1. **C1**: keep `server/bench` + npm (`npm run verify`), or stop and create a pnpm workspace first?
2. **C2**: approve moving Activity to a Home tab so Benchmarks becomes the fifth destination?
3. **C3**: approve the separate finalize step (summary computed off the request path, cached in `bench_runs.summary`) with an inline local fallback?
4. **C4**: approve SQLite + D1 drivers now (recommended), or ship memory-only with a documented limitation?
5. **C5**: approve ClientDriven + InProcess now and Queue behind a flag that falls back when unbound?
6. **C8**: approve an energy config shape (table version + Wh/1k by size class) now, or keep the fixed table for this milestone?
7. **C10**: `scripts/bench.ts` for the CLI now, or create `apps/cli` as a workspace?
8. **C14**: approve live re-verification of HF dataset ids/licenses during implementation (and accept the listed licenses), or restrict imports to the built-in suite?
9. **C15**: confirm the "Do the claims hold?" view should use the existing 999-model research artifact and show evidence level C/D explicitly where it applies.

Approval of this plan means C1–C15 as proposed. On approval I start Wave 0 only, run `npm run verify`, and report before Wave 1.
