# 003 — Evidence-driven static router with a trained ranker

Date: 2026-10-31
Status: accepted

## Context

The router already parsed OpenRouter model ids, applied provider preferences and
ordered endpoints with deterministic, testable stages. Two things were missing
for "complete" routing:

1. It knew nothing about what a model is actually good at. Ordering was price and
   measured reliability only, so a request for hard code could be sent to a
   cheap general model with no evidence either way.
2. There was no way for a trained model to make the decision, and no honest data
   to train one on.

## Decision

1. Build a research knowledge base (`catalog/research/`) from public sources and
   score capability categories with a fixed formula and explicit evidence
   levels (see `docs/research-method.md`).
2. Ship `router/best` and `defaults.strategy: auto` so the trained ranker is used
   whenever both artifacts are loaded, while `static` remains available and an
   explicit `provider.sort` / `:floor` / `:nitro` / `:exacto` always wins.
3. Train a linear pairwise ranker (13 → 14 fixed features per category) offline
   and commit the weights, not a runtime training path.
4. Keep `plan(req, ctx) -> { attempts, trace }` unchanged; the ranker is a pure
   scoring function inside the `order` stage, behind the same `Router` seam.

## Why a tiny linear ranker

- Deterministic, reviewable in a diff, and runs on Workers with no native
  dependency and no per-request allocation beyond a 14-element dot product.
- A larger model would need training data we do not have. Labels here are the
  documented evidence-based utility, not fake user preferences; saying so is more
  honest than presenting a neural model trained on invented clicks.
- The hard constraints live in `filter`, so a learned ranking cannot cause an
  unsafe route. The ranker only reorders survivors.

## Safety rails

- Price weights are bounded to `[-0.35, 0]`; quality weights may only be
  positive. A cheap model cannot outrank a materially better evidenced one.
- Missing artifacts degrade to the existing static ordering with a trace note;
  a corrupt artifact is rejected at startup, never silently ignored.
- `learned` is not a public model-id variant. It is reachable only through
  policy or the `router/best` virtual model.
- Trace records category, ranking, affinity, evidence and price for every pick.

## Consequences

- Requests through `router/best` are optimized for evidenced quality with a
  small price penalty, not for the absolute cheapest endpoint. `router/cheapest`
  is unchanged.
- The committed research artifact is 999 canonical chat models. The 1,000 target
  was not met honestly and is reported as 999; no duplicates or invented entries
  were added.
- Retraining is a deliberate command (`npm run train:router`), so a model change
  is a reviewable diff of both the research artifact and the weights.
