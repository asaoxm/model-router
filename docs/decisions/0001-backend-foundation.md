# 0001: Backend foundation, Admin API and benchmark engine

Date: 2026-10-21
Status: Accepted

## Context

Plan 3 (`docs/BACKEND_BENCHMARK_PLAN.md`) assumes the Phase 1 gateway core
(M1 types, M3 adapters, M4 router, M5 gateway app, M6 storage) already exists.
The repository at the start of this work contained **only the console**: no
`packages/`, no `apps/`, no `catalog/`, no Hono app, no storage, and no
workspace file. The audit against those prerequisites is therefore:

| Prerequisite | State |
| --- | --- |
| M1 core types, ports, model-ref parser | missing |
| M3 adapters | missing |
| M4 static router | missing |
| M5 gateway app (`createApp` with chat routes) | missing |
| M6 storage (SQLite/D1) | missing |
| Catalog snapshot | missing |

Building all of that plus B10–B14 and BM1–BM6 in one change would be a rewrite,
not a milestone. This change builds the **portable foundation the plan's wave 1
asks for** (BM1, B14) plus the benchmark engine and the backend-completion
features that do not depend on a catalog (B10, B11, B13), and mounts them in
the existing app so the work is usable and testable today.

## Decisions

1. **Backend lives in `server/`, not `packages/`.** The repository is a single
   Next.js application with npm and no workspace. Introducing a pnpm monorepo
   would restructure the whole repo for this slice. `server/` keeps the same
   boundaries the plan describes: `core`, `config`, `router`, `gateway`,
   `bench/{core,scorers,stats,engine,sources}`. Runtime-specific code is only
   `server/runtime.ts` and `server/**/local/**`.
2. **Hono is mounted through a Next route handler.** `createApp(deps)` returns
   a plain Hono app; `src/app/admin/api/[[...path]]/route.ts` forwards requests
   to it. `/health` and `/ready` are separate route handlers. The same app
   object can be served by `apps/worker` or a Node server later without changes.
3. **Storage is behind ports.** `AdminStore` and `BenchStore` are the contracts.
   `MemoryAdminStore` and `MemoryBenchStore` are implemented and tested. SQL
   migrations for both SQLite and D1 are checked in at
   `server/bench/core/migrations.ts` and applied against real SQLite
   (`node:sqlite`) in tests. SQLite/D1 adapters are the next storage step;
   until then state is per process (or per isolate), which the README states.
4. **The benchmark engine never calls a provider directly.** It takes a
   `BenchExecutor` port. Tests inject a fake executor, and the runtime now plugs
   in `server/bench/executor.ts`, which builds a routing plan and runs it through
   the same `executePlan()` as the chat route. No HTTP self-call and no engine
   change were needed. Model candidates pin their provider with fallbacks off;
   the served endpoint and exact cost are recorded per item.

   *Update 2026-11-12:* the executor port is now wired. Durable storage and the
   schedulers from decision 3 remain the open backend work.
5. **Budget, pinning and leasing are enforced in the engine, not the UI.**
   `budgetUsd` is required by the run config schema; a step checks the spend
   before claiming each item, skips the rest, and marks the run
   `stoppedAtBudget`. Pinning passes `pinProvider` and the provider id to the
   executor and the engine never retries a pinned failure on another provider.
   Item ids and the SQL unique key make creation idempotent across crashes.
6. **Statistics stay pure and deterministic.** Wilson, seeded bootstrap,
   exact McNemar, Holm, Pareto, oracle regret, and summary templates have no
   I/O. The console must use the same templates so it cannot claim a difference
   the statistics do not support.
7. **Hugging Face import keeps only one allowlisted host.** Dataset ids,
   configs, splits and licenses were verified against the public viewer and
   dataset cards on 2026-10-21. Sampling is capped at 500 tasks and 100 rows
   per request, with seeded page offsets.
8. **Admin authentication refuses to be insecure.** Local mode accepts only
   loopback hosts when no token is set. Workers with no `ADMIN_TOKEN` and no
   Cloudflare Access refuse `/admin/*` with a 503 instead of serving it open.

## Shared-interface changes (per AGENTS.md)

- `src/lib/api/schemas.ts` is the shared Admin API contract. Two additive,
  optional fields were added: `settingsSchema` gained probe/code-exec/HF/cap
  fields, and `accessKeySchema` gained `rateLimitPerMin`, `monthlyCapUsd` and
  `revokedAt`. Existing mock payloads remain valid because the fields are
  optional.
- `tsconfig.json` gained the `@server/*` path alias so app route handlers can
  import the backend.

## Known gaps (not marked as done)

- M1/M3/M4/M5/M6 and catalog ingestion are still missing. `/admin/api/models`
  is empty and `/ready` stays 503 until a catalog is loaded.
- No SQLite or D1 implementation of `AdminStore`/`BenchStore`; no Cloudflare
  D1/KV bindings in `wrangler.jsonc`.
- Probes (B11 opt-in paid probing), the scheduled jobs (B12: catalog refresh,
  retention, rollup compaction, probes), and local config hot-reload are not
  implemented. The `TokenBucketRateLimiter` and monthly spend cap exist and are
  tested but are not attached to a gateway request path, because there is no
  chat route yet.
- Queue-driven and in-process schedulers are not wired. ClientDriven stepping
  (`POST /runs/:id/step`) works today.
- `code-exec` runs only in local mode and is off by default. The timeout is
  tested; the memory cap is passed to the child process but is not proven by a
  test, and it is not a security boundary.
- Access-key hashes are computed with SHA-256 and secrets are returned once,
  but key-based gateway authentication is not wired because there is no
  gateway request path yet.
- Energy numbers are estimates from a fixed table and are labeled as such.
