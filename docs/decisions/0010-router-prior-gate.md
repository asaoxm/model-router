# 0010 — Router prior ship gate: rules stay

Date: 2026-11-23
Status: accepted
Related: [router-prior plan](../router-prior-plan.md), [0005](0005-zero-key-planning-and-gates.md)

## Context

The router-prior milestone ends with a ship gate (R5): compare the offline prior
against the rule-based static router on held-out **prompt clusters** with a
paired test and an effect threshold, and be allowed to conclude "rules stay".

The pieces exist: a hash-checked prior artifact
(`catalog/research/router-prior.v1.json`), the utility layer, the gate layer, the
evaluation harness (`server/router/prior/eval/**`), the CLI
(`npm run eval:prior`), and now a committed 192-prompt regression corpus at
`fixtures/router-prompts.jsonl` (16 prompts in each of the 12 research
categories; every hard gate — vision, tools, JSON schema, 120k-token context —
is exercised, guarded by `server/router/prior/eval/corpus.test.ts`).

What does not exist is the thing the gate measures: **graded outcomes**. This
environment has zero provider keys, the benchmark executor is not wired to a
live provider, and there are no human labels. `runEval` can plan and report
baseline picks, but it has no ground truth to score the prior against.

## Decision

1. **Do not execute the ship gate, and do not claim a quality improvement.**
   Inventing labels or quoting a number from an ungraded run would violate the
   milestone's own rule that no quality claim may come from mocks.
2. **Rules stay the default.** `defaults.strategy` remains `"static"` in
   `defaultPolicy()` and in `defaultPolicyYaml()`. `strategy: "learned"` remains
   available as an explicit opt-in for experiments; the prior does not decide
   requests by default.
3. **Ship the corpus and the harness.** `npm run eval:prior -- --corpus
   fixtures/router-prompts.jsonl` runs end to end against the committed
   catalog, research index and prior artifact, and reports per-prompt plans and
   baselines without contacting a provider.
4. **Record the gate as open, not passed.** The decision record is the place to
   reopen it; the gate must be re-run when graded data exists.

## How to close the gate later

1. Run the benchmark engine against a small, pinned suite with real provider
   keys (see `docs/benchmark-implementation-plan.md`), producing per-task
   outcomes.
2. Grade those outcomes (deterministic scorers first, judge only where needed),
   so each prompt cluster has a comparable pass/fail or score.
3. Evaluate prior-ordered versus rules-ordered candidates on the same frozen
   clusters, paired by prompt, with the project's existing statistics
   (McNemar exact or seeded bootstrap) and an effect threshold.
4. Replace this record with the numbers, or keep "rules stay" if the effect is
   not clear.

## Consequences

- The console and gateway stay deterministic and easy to explain: the static
  policy is the only default path.
- The prior remains useful for `router/best` experiments and for ordering when a
  policy explicitly asks for it, but it is not evidence of quality.
- The eval corpus is a fixture, not traffic: it contains no user data, no keys
  and no prompt logging.
