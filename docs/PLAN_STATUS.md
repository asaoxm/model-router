# Plan status and sequencing

Last updated: 2026-11-27

This page tracks the four implementation plans that were previously marked
"awaiting approval / no code written". It records what is actually shipped, what
is still open, and the evidence for each claim. Update it whenever a plan moves
forward; do not mark a plan complete without a test or command that proves it.

## Ordering

Dependencies decide the order. The static router and its public API are the base
that everything else plans against, then the router prior, then benchmarks
(which need execution and grading), then the auth/homepage verification pass.

| # | Plan | Status | Evidence |
| --- | --- | --- | --- |
| 1 | [`static-router-plan.md`](static-router-plan.md) | **Complete** | model/endpoint route tests; SDK conformance on the Node target; `npm run verify` |
| 2 | [`router-prior-plan.md`](router-prior-plan.md) | **Complete except the R5 ship gate**, which is recorded as open with "rules stay" | corpus tests; `eval:prior` run; [0010](decisions/0010-router-prior-gate.md) |
| 3 | [`benchmark-implementation-plan.md`](benchmark-implementation-plan.md) | **Shipped** — engine, storage, drivers, queue consumer, live and pairwise judge, reporting, the `/benchmarks` console and the claims view | 427 tests incl. scheduler, judge, pairwise chunks, estimate, queue, claims, D1-adapter, validation and known-answer tests |
| 4 | [`auth-homepage-plan.md`](auth-homepage-plan.md) | **Shipped, needs an acceptance pass** | JWT auth, `/control`, `apps/web`; not yet re-audited item by item |

Verification baseline for the whole repo at this update:
`npm run typecheck` pass · `npm run lint` 0 errors (3 pre-existing warnings) ·
`npm test` 427 passing · `npm run build` pass · `npm run test:conformance`
local 7/7 · `npm audit` 0 vulnerabilities.

---

## 1. Static router — complete

The audit's gap list is closed:

- **Model refs**: `:batch` is a catalog variant, `:exacto` an active routing
  variant (quality sort), `:online` a deprecated 400 with a pointer to
  `openrouter:web_search`. `server/router/model-ref.ts`.
- **Staged router, gates, ordering, adapters, executor, chat route**: all present
  under `server/router/**` and `server/gateway/**`.
- **OpenRouter public surface added in this pass** (`server/gateway/catalog-api.ts`):
  - `GET /api/v1/model/{author}/{slug}` — routing variants resolve to the base
    entry; unknown model or absent catalog variant is a 404.
  - `GET /api/v1/models/{author}/{slug}/endpoints` — model fields plus every
    provider option; an unknown model returns `{ data: { id, endpoints: [] } }`.
  - `GET /api/v1/generation?id=` (`server/gateway/app.ts`) — mapped from the
    request log; 400 without `id`, 404 for unknown.
- **CLI**: `npm run routing:init` writes the default `routing.config.yaml`
  (`scripts/routing-init.ts`), refusing to overwrite without `--force`.
- **SDK conformance harness** (`scripts/conformance.ts`, decision 0018):
  `npm run test:conformance` boots a mock OpenAI-compatible upstream plus a
  synthetic catalog, then drives the real `openai` SDK against `next start`
  (models, non-stream, streaming, tools, bearer forwarding, typed 404). It
  also boots `wrangler dev` and runs a preflight there; the Worker chat suite
  is reported as **not run** because the Worker has no catalog yet, and
  `--require-worker` makes that a failure. Local: 7/7 checks pass.

Remaining: none against this plan. The Worker conformance gap is catalog
hosting, tracked under the deploy item below. The matrix still marks `GET /api/v1/models`
as `partial` (documented subset only), which is a deliberate scope note, not an
unfinished task.

## 2. Router prior — complete except the ship gate

Shipped:

- Pure router with `assumeAvailable` plan mode, hard gates, utility presets,
  lower-confidence-bound ranking, Pareto pruning and verifier escalation
  (`server/router/{gates,stages,plan,utility}.ts`).
- Hash-checked prior artifact `catalog/research/router-prior.v1.json`, trainer,
  evaluation harness and CLIs (`train:prior`, `eval:prior`, `prior:collect`).
- **Evaluation corpus committed**: `fixtures/router-prompts.jsonl` — 192 prompts,
  16 in each of the 12 research categories; vision, tools, JSON-schema and
  120k-token context gates all exercised. Guarded by
  `server/router/prior/eval/corpus.test.ts`.
- `npm run eval:prior -- --corpus fixtures/router-prompts.jsonl` runs end to end
  offline.

Ship gate (R5): **not executed, and not claimed.** Graded outcomes need live
providers and a judge; neither exists in this environment. The decision record
[`0010-router-prior-gate.md`](decisions/0010-router-prior-gate.md) keeps
`defaults.strategy: "static"` (rules stay) and documents the four steps that
would close the gate with real data.

## 3. Benchmarks — in progress

Already present before this pass: domain schemas, factories, storage port,
SQL migration text, engine (budget stop, leases, retries, pause/resume/cancel),
scorers, judge helpers, statistics (Wilson, bootstrap, McNemar, Holm, Pareto,
oracle regret), routing report, Admin API and the 60-task built-in suite.

Closed in this pass:

- **Ungraded tasks no longer inflate accuracy.** `buildRunSummary` excluded
  `judge` tasks from the pass rate but not `none` tasks, whose placeholder score
  of 1 counted as a pass. Mean score, pass rate and correct count now exclude
  both; latency and cost still count. Test in `server/bench/stats/stats.test.ts`.
- **Upload limit enforced before parsing.** `POST /admin/api/bench/suites`
  checks `content-length`, then the raw body, against the 5 MB upload limit
  before `JSON.parse`, returning 413 via `GatewayError.payloadTooLarge`.
  Request-level test in `server/gateway/app.test.ts`.
- **Durable benchmark storage.** `SqlBenchStore` implements the full
  `BenchStore` contract over a tiny async SQL executor, so the same queries run
  on SQLite and D1. A `node:sqlite` binding backs local installs at
  `data/bench.db` (`BENCH_DB_PATH` overrides; `=memory` opts out), opened
  lazily so the Worker bundle never imports it. A `d1BenchExecutor` adapter is
  ready for a D1 binding. Contract tests in
  `server/bench/core/sql.test.ts` cover suite/task/run round-trips, atomic
  leases, filters, crash-resume across a reopen, and parity with the memory
  store; persistence across a real server restart was also checked by hand.
  Recorded in [0011](decisions/0011-bench-storage.md).
- **Finalization off the request path (C3).** A step that finds no claimable
  work now marks the run `finalizing` instead of computing the summary; the
  budget stop does the same. `BenchEngine.finalize` computes and caches the
  summary plus the served-endpoint manifest once, is idempotent, and never runs
  inside a step. `/step` still finalizes inline by default (local fallback) and
  returns `needsFinalize`; drivers that finalize out of band pass
  `inlineFinalize: false` and call `POST /runs/:id/finalize`. Summary stays null
  until finalize. Recorded in [0012](decisions/0012-deferred-finalization.md).
- **Validated locally against a live server**: `[bench] SQLite store at …`, the
  built-in suite served from the database, a run created through
  `POST /admin/api/bench/runs`, and that run still returned by
  `GET /admin/api/bench/runs/:id` after killing and restarting `next dev`.

Closed on 2026-11-27 (see [0013](decisions/0013-bench-drivers-and-judge.md)):

- **Scheduler port** (`server/bench/scheduler.ts`): in-process loop for local
  and CLI, queue driver that re-enqueues and finalizes in the consumer, and a
  client-driven fallback when no queue is bound. Tests in
  `server/bench/scheduler.test.ts`.
- **D1 storage**: `server/bench/core/d1.ts` adapts prepared statements onto
  `SqlBenchStore`; `wrangler.jsonc` declares the `DB` binding and the Worker
  runtime opens and migrates it, keeping memory as the fallback. Adapter test
  in `server/bench/core/d1.test.ts`.
- **Live judge** (`server/bench/judge.ts`): rubric call at temperature 0, one
  retry, cost summed across attempts, rationale saved per item, judge cost in
  the run spend and budget stop. Tests in `server/bench/judge.test.ts` and the
  known-answer suite.
- **Configurable energy**: versioned `bench.energy` config; summary and report
  use the served model's catalog size class. Tests in
  `server/bench/stats/stats.test.ts`.
- **Reporting and export**: `routingAccuracy`, `pareto` and
  `energy.tableVersion` on the routing report; `GET /runs/:id/labels` and
  `npm run bench -- labels` JSONL export; shared paired-comparison module.
- **Candidate validation**: unknown model/provider, provider not serving the
  model, pinned provider without a key, unknown judge model/rubric and invalid
  task rubric are refused at run creation (`server/gateway/bench-validation.test.ts`).
- **CLI**: `npm run bench -- run|status|compare|report|export|labels` on the
  same engine, store and scheduler (`scripts/bench.ts`).
- **Known-answer validation**: `server/bench/validation/known-answer.test.ts`
  proves hand-computed accuracy, cost, energy and judge spend.

Note on Holm: `POST /runs/:id/compare` sets `adjustedPValue` equal to the raw
McNemar p-value. For a single pairwise comparison Holm is the identity, so this
is correct; a family-wide correction only becomes meaningful with a
multiple-comparison endpoint.

Closed on 2026-11-27 (console destination):

- **`/benchmarks` destination shipped.** The fifth nav slot is Benchmarks
  (`science` icon); Activity moved to a Home tab (`/dashboard` + `/dashboard/activity`
  share the Home destination) per conflict C2. `HomeTabs`, `isNavItemActive` and
  `titleFor` were updated together and covered by `nav-items.test.ts`.
- **List, three-step wizard and run page.** `/dashboard/benchmarks` lists runs
  with status/spend/limit; `/dashboard/benchmarks/new` picks a task set, up to six
  model or router candidates (provider pinned per model, estimate via dry run)
  and a required spending limit; `/dashboard/benchmarks/[id]` has Overview,
  Tasks and Setup tabs, live progress until the run settles, pause/resume/cancel,
  clone/run-again, leaderboard, scatter, paired comparison, routing report and
  JSON export.
- **MSW handlers** cover suites, runs, dry run, control, step, items (with
  filter and candidate query params), compare, report, export and clone, so the
  UI is fully usable mock-first. The run page drives `/step` while the tab is
  open and finalizes a `finalizing` run, matching the ClientDriven driver.
- Verified with `npm run typecheck`, `npm run lint` (0 errors), `npm test`
  (427 passing) and `npm run build` (all bench routes are in the route table).
- **Visual and a11y gate closed** for the four bench routes. `e2e/screenshots.spec.ts`
  and `e2e/smoke.spec.ts` now include `/dashboard/benchmarks`,
  `/dashboard/benchmarks/new`, `/dashboard/benchmarks/run_mock_smoke` and
  `/dashboard/benchmarks/claims`; 24 screenshots (2 themes x 3 widths) and 8
  axe scans pass with zero serious or critical violations. The gate caught two defects, both fixed: the wizard's
  task-set `ul role="radiogroup"` orphaned its `li` children (now a `div`
  group), and the quality-vs-cost scatter clipped the rightmost candidate
  label (labels now flip to the left of the dot near the plot edge).

Closed on 2026-11-27 (queue, pairwise judging, claims view, shell fixes):

- **Queue-driven progress.** `GET /runs/:id` reports the driver, and the run
  page polls without calling `/step` or `/finalize` when the queue owns the run,
  showing a "Queue-driven" badge. One driver, no racing items or finalization.
- **Pairwise judge run mode.** `mode: "pairwise"` grades two answers in both
  presentation orders at finalization, averages the verdicts, caches wins/ties
  and the exact p-value in `summary.pairwise`, and charges the grader's cost to
  what is left of the limit (unaffordable verdicts are counted as skipped).
  Judging is chunked: 20 tasks per finalize, verdicts persisted in
  `bench_judgments`, and the queue message is re-sent until the run completes,
  so a large suite stays inside the Workers subrequest budget. The wizard has a
  head-to-head switch and grader field, cleared when the candidate count leaves
  two or the grader is a candidate; the run page shows a head-to-head card that
  says "clearly better" only under p < 0.05. Decisions 0016, 0017.
- **"Do the claims hold?" view.** `/dashboard/benchmarks/claims` shows each
  category's claimed affinity, its evidence level (A/B measured, C/D prior) and
  any locally measured score, with a template note and an honest coverage
  count. The Worker loads the research index from the copy bundled at build
  time (999 models, 63 measured), so the view works deployed as well as
  locally; a runtime without an index still returns 503 rather than an empty
  table.
- **Queue consumer wired.** `worker.ts` is the custom Worker entry: it
  re-exports the generated `fetch` handler and adds `queue`, which runs one step
  per message through `consumeBenchQueueBatch` (`server/bench/queue.ts`) and
  throws on failure so Queues retries. `wrangler.jsonc` declares the
  `BENCH_QUEUE` producer/consumer pair with `max_batch_size: 1`; `getRuntime(env)`
  now accepts bindings explicitly because a queue invocation has no Next request
  context. See decision 0014. `npx wrangler deploy --dry-run` bundles the entry
  and lists both the queue and D1 bindings; nothing was deployed.
- **Task-set radio group is keyboard operable.** Arrow keys move selection and
  focus with wrap-around, Home/End jump to the ends, and only the selected
  option is in the tab order. Covered by
  `e2e/flows.spec.ts` "benchmark task set radio group moves with arrow keys".
- **Runs dispatch to the queue.** `POST /start` (and `/resume`) send the first
  message when a producer binding exists, and `POST /step` reports instead of
  stepping in that mode, so the consumer and the console cannot race items or
  double-finalize. Local runtimes stay client-driven. Decision 0015.
- **D1 and the queue are exercised end to end locally.** `npm run test:d1`
  (`scripts/d1-dev-suite.ts`) boots `wrangler dev` with the local queue and D1,
  starts a run through the admin API, and asserts it completes with no `/step`
  call (`QUEUE modelrouter-bench 1/1`, 6/6 items processed), then restarts the
  worker and finds the run and its counts still in D1. No account, deploy or
  remote database is involved; the `database_id` stays deploy-only.
- **App bar title no longer truncates at 720 px.** The search field used
  `w-full`, which squeezed the title to an ellipsis; `flex-1` lets it yield
  space instead. Verified in the 720 px light/dark screenshots for Benchmarks
  and Playground.

Remaining (largest open work):

1. Before any deploy: run `npx wrangler d1 create modelrouter-bench` and paste
   the returned id into `wrangler.jsonc`. Local `wrangler dev` needs nothing;
   the binding and store are already proven by `npm run test:d1`.
2. Console audit item not yet done: a decision on the top-level
   routing-accuracy/Pareto panels (both currently live in the Overview tab rather
   than as separate panels). Screenshots/axe for the bench routes are done.

## 4. Auth + homepage — shipped, needs verification

Present in the tree: `jose`-based HS256 access tokens, PBKDF2 passwords, refresh
rotation with reuse detection, `admin_users`/`refresh_tokens` migrations,
`/control` sign-in, account menu, session bootstrap and silent refresh, and the
separate `apps/web` landing app with its own build.

Remaining: re-read `docs/auth-homepage-plan.md` and walk its acceptance list
(rate limiting, demo credentials, `stats.json`/OG image, `_headers`, PBKDF2 cost
measurement on `wrangler dev`, Lighthouse budgets) and either close each item or
record why it is out of scope. No code changes have been made against this plan
in this pass.

---

## Related decision records

- [0007](decisions/0007-catalog-export.md) — catalog export (JSON/CSV).
- [0009](decisions/0009-xlsx-catalog-export.md) — XLSX export, full export fields.
- [0010](decisions/0010-router-prior-gate.md) — prior ship gate: rules stay.
- [0011](decisions/0011-bench-storage.md) — durable benchmark storage.
- [0012](decisions/0012-deferred-finalization.md) — finalization off the request path.
- [0013](decisions/0013-bench-drivers-and-judge.md) — scheduler drivers, D1, live judge and reporting additions.
