# 0006 — Chat execution, passive stats, and strict static defaults

Date: 2026-11-10
Status: accepted

## Context

The routing decision layer was complete, but nothing executed its attempt chain.
`POST /api/v1/chat/completions` was absent, the adapters were unreferenced, and
`sort: latency|throughput`, `:nitro` and `:exacto` had no measurements to sort on.
The default policy also selected `auto`, so a checkout with the committed ranker
silently used learned ordering even though the plan called static routing the
default. Policy files replaced the default tiers/virtual models and silently
stripped unknown keys, and `catalog:verify` passed the normalized snapshot to the
raw models.dev parser.

## Decision

1. **Chat execution path.** `POST /api/v1/chat/completions` and `/v1/chat/completions`
   validate the OpenAI-shaped body, call `planRoute`, execute the chain, and log
   the request. The executor implements the retry table, provider skip on
   401/402/403, per-attempt and total deadlines, streaming pass-through,
   first-real-payload-only failover, and an in-stream error chunk after commit.
   The existing OpenAI-compatible, Google, and Anthropic adapters are used.
2. **Passive stats.** Successful and failed attempts update an in-memory
   `EndpointStatsStore` with TTFB, throughput and error-rate EWMAs. The runtime,
   chat path, explain endpoint and CLI all pass the resulting map into
   `planRoute`. A cold install still has no measurements, and missing stats rank
   last rather than winning a speed sort.
3. **Static by default.** `defaults.strategy` is now `static`. `auto` and
   `learned` remain opt-in policy choices; `router/best` explicitly asks for
   learned ordering.
4. **Strict, merged policy files.** Policy objects use strict Zod schemas. A file
   is merged over `defaultPolicy()` (objects merge, arrays replace), so a partial
   file keeps tiers and virtual models and an unknown key fails loudly.
5. **Whole-catalog `router/best`.** `select: { all: true }` returns every
   reachable model instead of slicing the first 800 alphabetically. Tier
   selectors filter to an active, configured endpoint before applying their
   12-model limit.
6. **Catalog verification mode.** `catalog:verify` validates the normalized
   snapshot with `snapshotSchema` plus dangling-reference, duplicate-id, integer
   price and 1,000-endpoint checks. It no longer pretends the snapshot is a raw
   models.dev payload.
7. **Deterministic explain envelope.** Explain traces derive their id from the
   plan seed and carry a synthetic `createdAt: 0`, so identical requests return
   byte-identical decisions.

## Consequences

- A chat request can now be served, streamed and failed over. Benchmark execution
  and persistent endpoint stats are still separate work.
- Static routing is no longer silently upgraded to learned ordering. A user who
  wants the ranker must set `strategy: auto|learned` or use `router/best`.
- Partial policy files are safer, but they can no longer clear default tiers or
  virtual models by omission; an explicit empty list is required.
- Speed/quality sorting becomes meaningful only after this process has observed
  traffic. The UI must not present an unmeasured endpoint as fast.
