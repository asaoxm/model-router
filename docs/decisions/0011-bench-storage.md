# 0011 — Durable benchmark storage: portable SQL store, SQLite locally

Date: 2026-11-23
Status: accepted

## Context

Benchmark runs were stored only in `MemoryBenchStore`. A restart lost every
suite, run and item, so the brief's crash-resume requirement could only be
tested in-process. The existing SQL migration set (`0002_bench`) already runs on
SQLite and D1, but no driver implemented `BenchStore`.

The plan (`docs/benchmark-implementation-plan.md`, C4) proposed a SQLite driver
for local installs and a D1 driver for the Worker.

## Decision

1. **One portable implementation, `SqlBenchStore`** (`server/bench/core/sql.ts`).
   It talks to a small `BenchSqlExecutor` (`run` / `all` / `get`) and only uses
   `?` placeholders. No `node:*` import lives in it.
2. **`node:sqlite` binding** (`server/bench/core/local/sqlite.ts`, Node-only,
   lazily imported by `server/runtime.ts`), matching the auth store's pattern.
3. **Local default is durable**: `data/bench.db` (WAL, foreign keys on).
   `BENCH_DB_PATH` overrides it; `BENCH_DB_PATH=memory` restores throwaway mode.
4. **Workers stay in memory for now.** A `d1BenchExecutor(db)` adapter ships so
   a D1 binding can be passed to the same store, but no D1 database id exists in
   this repository, and a half-configured binding must not silently lose runs.
   Tests keep using `MemoryBenchStore` unless they specifically exercise SQL.
5. **Leasing is one statement** (`UPDATE ... WHERE id IN (SELECT ... LIMIT ?)
   RETURNING ...`), so two workers cannot lease the same row. This relies on
   SQLite's `RETURNING`, which both `node:sqlite` and D1 support.
6. **Item idempotency is enforced by the database**, not by a read-then-write in
   the store: `ON CONFLICT (run_id, task_id, candidate_key, repeat_idx) DO
   NOTHING`.

## Consequences

- Crash-resume is now provable against a real file database: a reopened store
  still lists the suite, run and leased items, and expired leases return to
  pending. Covered by `server/bench/core/sql.test.ts`.
- The Worker still loses runs on restart until `wrangler.jsonc` gains a D1
  binding and `openBenchStore` selects `d1BenchExecutor` for `runtime =
  "worker"`. That is the remaining half of C4.
- Suites deleted while their runs still exist leave those run rows behind (the
  run table has no foreign key). This matches the previous memory behaviour and
  is intentional: a finished run is evidence and should outlive its suite.
