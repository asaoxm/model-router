# 0017 — Chunked pairwise judging, and the research index on Workers

- Status: accepted
- Date: 2026-11-27

## Context

Decision 0016 added pairwise judging at finalization, and the claims view. Two
deployment realities were left open:

1. **Subrequest budget.** Every judged task costs two model calls (both
   presentation orders). A single `finalize` on a 100-task head-to-head suite
   asks for 200 subrequests; Workers Free allows 50 per invocation, so the run
   fails partway with verdicts lost.
2. **No filesystem on Workers.** The claims view needs the research index, which
   the local runtime reads from `catalog/research/index.json`. The Worker had no
   way to read it, so `/admin/api/bench/claims` returned 503 there.

## Decision

**Chunked, resumable judging.**

- `judgeRunPairs` accepts `existing` verdicts and `maxTasks`. It returns the new
  `verdicts` and a `pending` count for tasks it did not reach. Money and task
  limits are independent: budget exhaustion counts tasks as `skipped` and ends
  the work, while a task limit leaves them pending.
- The engine passes `pairwiseJudgeTasks`, default 20 (40 grader calls, under the
  50-subrequest ceiling), and persists each new verdict through `saveJudgment`
  with the id `pair:<taskId>`, rubric `pairwise` (or `pairwise:error` for a
  failed grader). Write failures are tolerated so a retried chunk cannot fail
  finalization.
- When `pending > 0`, `finalize` updates the run's spend and returns it still
  `finalizing`. The summary is written only by the chunk that finishes the work,
  so a reader never sees a verdict computed from half the tasks.
- Drivers: the queue scheduler re-sends the message; the local in-process
  driver drains chunks in a bounded loop (1,000 iterations); the console calls
  `/finalize` on a 1.5 s interval while the run is finalizing and client-driven.
- Budget remaining is recomputed per chunk from the persisted spend, so chunks
  cannot jointly overshoot the hard cap.

**Bundled research index.**

- On the Worker path, `initialize` imports `catalog/research/index.json` (a
  build-time JSON module) and builds a `ProfileIndex` from it. It is validated
  by type at build time, not parsed text at runtime.
- The index is 1.5 MB of JSON; the Worker bundle goes from ~1.78 MB to
  ~2.21 MB gzip, still under the Free plan's 3 MB compressed limit. A KV
  binding is the right home when the catalog moves there; the claims view only
  needs this one artifact, so bundling it now avoids a deploy dependency.

## Consequences

- A large pairwise suite now takes several queue messages, or several client
  polls, instead of one long invocation. Progress is visible as `finalizing`
  without a partial summary.
- Grader failures are persisted and counted as errors, so a chunk does not
  retry the same failing task forever.
- The bundle carries the index even for deployments that never open the claims
  view; that cost is accepted until the catalog moves to KV.
- Verified by `server/bench/pairwise.test.ts` (chunk boundary, resume from
  stored verdicts, one verdict per task through two finalize calls) and
  `server/bench/scheduler.test.ts` (queue re-send, local drain), plus a live
  `wrangler dev` request returning 999 claims / 63 measured from the bundled
  index.
