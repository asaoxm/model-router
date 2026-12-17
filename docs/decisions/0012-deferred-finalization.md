# 0012 — Finalization runs off the step path

Date: 2026-11-23
Status: accepted

## Context

`runStep` computed the full run summary when the last item finished, including a
2,000-resample bootstrap. `/step` is a request handler, and on Workers it runs
inside an invocation that also has to stay under its CPU limit. The plan's C3
forbids heavy statistics in a request handler.

## Decision

1. **A new run status, `finalizing`.** When a step finds no pending or leased
   items, or when the budget cap is reached, the run is marked `finalizing`.
   `StepResult` gains `needsFinalize` (true for those steps) and `done` stays
   false until the summary exists.
2. **`BenchEngine.finalize(runId)`** computes the summary and the
   served-endpoint manifest once and moves the run to `completed` with
   `finishedAt`. Calling it on a completed run returns the cached run, so a
   retried queue message or HTTP call is safe. Calling it on any other status is
   an error.
3. **`POST /runs/:id/finalize`** exposes that call; it is idempotent and returns
   400 for runs that are not finalizing.
4. **Inline fallback stays the default.** `inlineFinalize` on `BenchApiDeps`
   defaults to true, so `/step` finalizes as soon as work is exhausted. The local
   client-driven mode has no scheduler yet and must not strand runs; a future
   InProcess/Queue driver will pass `inlineFinalize: false`.
5. **`cancel` is unchanged.** It still attaches a summary immediately because a
   cancelled run is terminal and cannot be retried through finalize. If that
   becomes a latency problem it gets the same treatment.

## Consequences

- Step latency no longer grows with run size, and a Worker step does not risk its
  CPU budget on resampling.
- A run observed between exhaustion and finalization shows `finalizing` with a
  null summary. Clients must treat `finalizing` as "still settling", not as an
  error, and may call `/finalize` themselves.
- The resumed-after-crash path works in deferred mode: an orphaned `finalizing`
  run is finalized by the next `/finalize` regardless of which process wrote the
  items.
