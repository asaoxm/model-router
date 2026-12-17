# 0015 — Queue dispatch from `/start`, local D1 and queue suite

Date: 2026-11-27
Status: accepted

## Context

Decision 0014 wired the Queues consumer, but nothing produced a message: the
console drove runs through `/step`, and the Worker's D1 binding carried a
placeholder `database_id` that had never been exercised. This change turns on
dispatch and proves D1 + queue behaviour locally, without a Cloudflare account.

## Decisions

1. **`/start` dispatches, `/step` steps aside** (`server/gateway/bench-api.ts`,
   `server/runtime.ts`).
   - `BenchApiDeps.dispatch` exposes `mode()` and `enqueue(runId)`.
   - `POST /start` enqueues the first message after the run reaches `running`;
     `POST /resume` does the same. A repeat `/start` on an already running run
     does not enqueue twice.
   - When `mode()` is `"queue"`, `POST /step` reports the run without executing
     a step. Two drivers can otherwise claim different items in parallel and
     race `finalize`, which throws outside `finalizing`. The console keeps
     polling, so it still shows progress.
   - Only Worker runtimes probe for a binding (`getCloudflareContext`); locally
     `mode()` is always `"client"`, so `next dev` and tests are unchanged.

2. **Local D1 is the real store, the id is deploy-only.**
   - `wrangler dev` runs Miniflare's local D1 at `.wrangler/`; the
     `database_id` in `wrangler.jsonc` is ignored there.
   - Creating the remote database needs a Cloudflare account, which this
     milestone deliberately does not touch. The placeholder stays, with the
     comment now stating it is deploy-only and how to replace it.

3. **Repeatable local suite** (`scripts/d1-dev-suite.ts`, `npm run test:d1`).
   - Builds nothing itself: run `npm run build:worker` first.
   - Starts `wrangler dev` with a local queue and `ADMIN_TOKEN`, creates and
     starts a run through the admin API, and asserts the run completes without
     any `/step` call — i.e. the queue consumer did the work.
   - Restarts the worker against the same persist directory and asserts the run
     and its item counts are still in D1.
   - Items fail in this environment because the Worker has no catalog; the
     suite asserts they were processed and persisted, not that they passed.

## Consequences

- A Worker deployment with `BENCH_QUEUE` now starts runs headlessly.
- If the queue binding is missing, the console still drives runs, and the
  consumer acknowledges stray messages instead of retrying them.
- A queued run does not progress if the consumer is down; the console only
  polls. This is the accepted trade for not double-driving.
- Deploying still requires `npx wrangler d1 create modelrouter-bench` and
  pasting the returned id.

## Verification

- `npm run test:d1` passes against `wrangler dev`:
  `QUEUE modelrouter-bench 1/1`, run `completed` with 6/6 items processed, and
  identical counts after a worker restart.
- `server/gateway/bench-dispatch.test.ts`: queue start dispatches, queue step
  does not execute, client mode still steps, resume dispatches.
- `npm run typecheck`, `npm run lint`, `npm test`, `npm run build` pass.
