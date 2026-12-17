# 0025: Prompt-variant tests and cascade replay

## Context

Phases 5 and 6 of the [guide roadmap](../guide-roadmap.md) measure prompts and
model strategies against the user's own examples. Both must keep the benchmark
money rules: a required limit, a hard cap, and an estimate that is never weakened.

## Decisions

1. **`POST /admin/api/prompts/test`.** It takes 2–4 variants, 1–10 examples,
   at most 20 calls, and `budgetUsd` ≤ $5. It runs on one model, using the
   cheapest ready provider option with the provider pinned and no fallbacks,
   at temperature 0. The test is refused unless the limit covers the estimate
   plus the largest single call's hold.
2. **Shared interface change.** `BenchExecutor.execute` takes an optional
   `promptTokenBound`. When it is set, the spend hold uses
   `min(contextLength, bound)` prompt tokens instead of `contextLength`.
   Prompt tests set it to UTF-8 bytes + 64. A token never covers less than one
   byte under byte-level BPE or byte fallback, so the bound holds. Benchmarks
   do not set it, so their reservations are unchanged.
3. **Verdicts.** Each variant is compared with variant 1 by exact McNemar on
   paired examples, with Holm correction across variants. "Clearly better" or
   "clearly worse" appears only when the adjusted p is below 0.05. Summary
   text comes from templates.
4. **Cascade replay.** `GET /admin/api/bench/runs/:id/cascade` is pure and makes
   no provider calls. The acceptance check never reads `expected`, so the
   replay matches what a live cascade could do. When the cascade escalates, it
   counts the cost of both calls. Comparisons with each fixed model use exact
   McNemar with Holm across the two tests.

## Limits

- Prompt tests use stored scorers (contains, exact, regex) only, with no AI grader.
- On free-text tasks the cascade escalates rarely, because only shape can be
  checked. A self-reported confidence step would need extra calls and is out
  of scope.
