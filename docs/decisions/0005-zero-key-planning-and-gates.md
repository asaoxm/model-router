# 0005 — Zero-key planning, three availability states, and hard gates

Date: 2026-11-06
Status: accepted

## Context

Routing was honest about keys but not about local providers. `filterEndpoints`
accepted every endpoint with `local: true`, so a machine with no key and no
Ollama/LM Studio process still produced a confident plan pointing at a port
nothing was listening on. Two consequences:

1. `route --explain` could not answer "what can I actually run right now?".
2. Every candidate reached the learned ranker with a fabricated `0.3` affinity
   when its category had no evidence, so "no data" looked like "mediocre".

The language-blind `chars / 4` estimate also underestimated CJK prompts by
roughly 2.5×, which is exactly where the context gate matters.

## Decision

1. **Three availability states.** A provider is available when a key is set
   (`keyed`) or its local runtime answered discovery (`local-up`). A catalog
   local provider with no answer is `local-down`: reported, counted, and never
   planned against. Discovery lives in `server/runtime.ts` and `scripts/route.ts`
   (short, parallel, 300 ms timeout); `planRoute` keeps taking a set.
2. **Planning-only override.** `RouteContext.assumeAvailable` plans over the
   whole catalog for "best overall". It never reaches execution; an attempt still
   needs a real key or a live local runtime to be served.
3. **Per-script estimator `estimate-v2`.** Latin 4.0 chars/token, digits 3.0,
   CJK 1.5, emoji 1.0, other 2.5, same 1.1 margin and 4 tokens per turn. ASCII
   counts are byte-identical to v1, so only non-Latin traces move.
4. **Evidence floor is a mask, not a score.** `rankModels` skips a model with no
   profile, no category entry, or D-level evidence, and the plan falls back to
   the static ordering when nothing survives. Zeros from a missing profile are
   never treated as a measured low score.
5. **Gate composition.** Lifecycle (research status), data policy (provider and
   research), capability, context and staleness live in `server/router/gates.ts`
   as pure functions. Unknown facts never reject. Staleness is a flag unless
   `strictFreshness` is set; deprecated/retired is hard unless `allowDeprecated`.
6. **Fallback diversity.** The primary pick never moves, the second attempt
   prefers another model family, and one provider contributes at most two
   endpoints to a chain.
7. **One comparison API.** `planComparison` returns available and overall plans,
   the missing credential names, and the availability report; `explain.ts` owns
   the wording, so the CLI and tests share it.

## Consequences

- **The console changes behavior.** Local providers no longer show as `ready`
  just because the catalog lists them; they need discovery. That is the point,
  but it is a visible difference on machines without a local runtime.
- **Chains can be shorter.** A provider cap of two trades breadth for a real
  fallback path. A single-provider model now yields at most two attempts even
  when `maxAttempts` is four.
- **Some routes disappear with zero keys.** `router/tiny` and similar tiers
  return 404 until a key is set or a local runtime answers, instead of naming a
  phantom endpoint.
- **CJK prompts may cross the context boundary.** They now count more tokens,
  so a request that used to fit can be rejected. That is a correctness fix, and
  the trace records `estimate-v2` through the classifier version constant.
- **Stale facts are visible, not fatal.** `trace.gateFlags = ["stale_fact"]` and
  `staleCandidates` report them; only `strictFreshness` excludes.
- **The availability report never assumes.** `--assume-available` exists for
  programmatic planning and the CLI accepts it, but the report and the available
  plan always use real keys plus detected local runtimes. A trace that claimed
  197 keyed providers on a machine with zero keys would be worse than no trace.

## Not in this decision

No prior training, utility presets, calibration or ship gate (R2–R5). No change
to the benchmark engine or storage.
