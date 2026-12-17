# 0014 — Worker queue consumer for benchmark runs

Date: 2026-11-27
Status: accepted

## Context

Decision 0013 described `QueueScheduler` but left the consumer unwired:
`wrangler.jsonc` pointed `main` at the generated `.open-next/worker.js`, which
only exports `fetch`, so a Queues delivery would have been discarded. This
milestone wires the consumer and the binding. It stays local-first: nothing is
deployed to Cloudflare.

## Decisions

1. **Custom Worker entry** (`worker.ts`, `wrangler.jsonc` `main`).
   - Re-exports the generated `fetch` handler and adds `queue(batch, env)`.
   - This is the adapter's documented custom-worker pattern; the generated
     worker exports only `fetch`.

2. **Queues binding.** `wrangler.jsonc` declares a producer and consumer for
   `modelrouter-bench` as `BENCH_QUEUE`, with `max_batch_size: 1` and
   `max_retries: 5`. One message drives exactly one step, which keeps a
   consumer invocation inside the Workers subrequest limit and matches the
   step budget the plan sets.

3. **Portable consumer glue** (`server/bench/queue.ts`).
   - `consumeBenchQueueBatch` builds one `QueueScheduler` per batch and handles
     each message sequentially, so the consumer shares the engine, store and
     re-enqueue rules the driver tests already cover.
   - Message bodies are validated (`{ runId: string }`, max 128 chars).
     Malformed messages are skipped and acknowledged rather than retried
     forever.
   - Failed steps are counted; the Worker entry throws so Queues redelivers the
     batch, bounded by `max_retries`.

4. **Bindings as arguments** (`server/runtime.ts`).
   - `getRuntime(env?)` accepts an explicit env map. A queue invocation has no
     Next request context, so `getCloudflareContext` cannot resolve `DB`
     there; the entry passes `env` directly, and `openBenchStore` prefers the
     injected `DB` binding.
   - The same env is used for `BENCH_QUEUE`, so the scheduler built on the
     queue path has `kind: "queue"`.
   - The HTTP path still calls `getRuntime()` and keeps resolving `DB` through
     the adapter's request context, so request behaviour is unchanged.

## Consequences

- A Queues delivery now runs a real step and finalizes off the request path
  when the run settles.
- `/start` still does not send a message: the console keeps stepping an open
  run, and dispatching from the route as well would double-step. Switching the
  producer on is the remaining step for a fully headless run.
- The consumer reads D1 through its injected env, so it sees the same store the
  HTTP routes use. This is verified for bundling only; it has not been run
  against a deployed account.
- Without `BENCH_QUEUE` (for example `next dev`, or a Worker without queues)
  the entry logs once and acknowledges, and the client-driven path is used.

## Verification

- `npm run typecheck` pass; `npx eslint worker.ts server/runtime.ts server/bench/queue.ts` clean.
- `npx vitest run server/bench/queue.test.ts` 4 passing (re-enqueue/finalize,
  malformed bodies, failure counting, message parsing).
- `npx wrangler deploy --dry-run` bundles the entry and reports `BENCH_QUEUE`
  and `DB` bindings. No deployment was attempted.
