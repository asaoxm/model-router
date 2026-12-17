# 0013 — Benchmark drivers, D1 storage, live judge and reporting additions

Date: 2026-11-27
Status: accepted

## Context

`docs/benchmark-implementation-plan.md` left the execution drivers, D1 storage,
live grading, and several reporting/validation gaps open. The portable SQL
store, deferred finalization and the gateway executor already existed. This
change closes the remaining backend gaps that do not depend on the console.

## Decisions

1. **Scheduler port** (`server/bench/scheduler.ts`).
   - `InProcessScheduler` steps and finalizes in a background loop; used by the
     local server and the CLI.
   - `QueueScheduler` sends one message per step, re-enqueues while the run is
     running, and finalizes inside the queue consumer so no request handler
     computes the bootstrap summary.
   - `ClientDrivenScheduler` is the explicit fallback when no queue binding
     exists on Workers.
   - `createScheduler` picks by runtime and available binding. Queue support is
     still opt-in: the Worker has no queue consumer wired yet.

2. **D1 storage** (`server/bench/core/d1.ts`).
   - A four-method adapter maps D1 prepared statements onto the existing
     `BenchSqlExecutor`; `SqlBenchStore` is reused unchanged.
   - `wrangler.jsonc` declares a `DB` D1 binding with a placeholder id. The
     Worker runtime resolves it through `getCloudflareContext` and migrates on
     startup; without a working binding it keeps the memory store.
   - The placeholder `database_id` must be replaced after `wrangler d1 create`.

3. **Live judge** (`server/bench/judge.ts`).
   - Calls the run's judge model at temperature 0, with a rubric prompt, one
     retry by default, and cumulative cost across attempts.
   - The engine supplies the judge only when the run has a judge config, so a
     run without one keeps failing `judge` tasks with a clear message.
   - Each judgment's rationale is saved through `BenchStore.saveJudgment`.
   - Judge cost is summed into `judgeCostPico`, the run spend and the budget
     stop, as the benchmark brief requires.

4. **Energy table** (`server/bench/stats/energy.ts`, `server/config/config.ts`).
   - The coefficient table is versioned config: `bench.energy.tableVersion`
     plus `bench.energy.whPer1kTokens` overrides. Defaults stay
     `estimate-v1`.
   - Summary and report estimate energy per item from the served model's
     catalog size class. Every surface still carries the estimate caveat.

5. **Reporting and exports.**
   - `RoutingReport` now exposes `routingAccuracy`, `pareto` (all candidates)
     and the energy table version alongside the existing numbers.
   - `GET /runs/:id/labels` and `npm run bench -- labels` export one JSONL row
     per item for router training. Prompts stay out of the file.
   - Paired comparison moved to `server/bench/compare.ts` so the HTTP route and
     the CLI cannot drift.

6. **Run validation** (`validateCandidates` in `server/gateway/bench-api.ts`).
   - Refuses unknown models, unknown providers, a provider that does not serve
     the model, a pinned provider with no key, an unknown judge model, an
     unknown judge rubric, and judge-scored tasks with an unknown rubric.
   - Validation is skipped when no catalog is wired, so tests and local
     pre-catalog installs keep working.

7. **CLI** (`scripts/bench.ts`, `npm run bench -- ...`).
   - `run`, `status`, `compare`, `report`, `export`, `labels` on the same
     engine, store and scheduler as the server. Local runtime only.

## Consequences

- A local run can be started and driven without a browser tab.
- Worker runs persist only after the D1 binding is created; the fallback is
  memory and is logged as such.
- No summary or bootstrap work runs inside `/step` when `inlineFinalize` is
  false; the queue/CLI drivers finalize out of band.
- Pairwise judge run mode (grading two answers head to head as a run type) is
  still open; the pairwise helpers exist but no run mode uses them.

## Verification

- `npm run typecheck` pass.
- `npm run lint` 0 errors (3 pre-existing warnings).
- `npm test` 396 passing, including scheduler, judge, D1 adapter, run
  validation, configurable-energy and known-answer tests.
- `npm run build` pass.
