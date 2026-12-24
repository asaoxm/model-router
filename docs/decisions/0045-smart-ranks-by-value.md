# 0045: Smart ranks by predicted value

Status: accepted (2026-12-22).

## Context

Smart ranked models by hand-set points for size class, benchmark affinity and cost. The size class
comes from price, so it called DeepSeek V3 "small". On 203 open questions Smart spent nearly nine times
as much as the best single model for the same quality. On eight local models it chose
the second best. It also had no way to place a model that had just been released.

## Decision

- `rankSmartCandidates` scores each model by its predicted chance of a right answer minus its cost,
  when the value artifact is loaded. [Value routing](../value-routing.md) has the method and results.
- What an answer is worth follows the existing `utility` policy setting. There is no new setting.
- Gates, provider order, Compare top 3 picks and live endpoint statistics work as before.
- `RouteContext` gains an optional `value`. Without it Smart keeps the older rules, so a custom
  deployment that lacks the artifact still routes.
- A $0 price for a paid model is not believed unless the provider is local or connected. The offer
  is ranked at the model's middle paid price, and the reason is shown.
- `CatalogModel` gains optional `releaseDate` (from the catalog sync) and `paramsB` (from Ollama).
- The code is portable and runs on Node and Workers. It needs no encoder and calls no model.
- `ROUTER_VALUE_PATH` overrides the artifact path.

## Consequences

- Smart's picks change. With cloud providers connected it now favours strong, cheap models over flagships
  unless `utility` is `quality`.
- Predictions are only as current as the artifact's index table. Unlisted models get a cautious estimate.
- Ranking the whole catalog in the preview takes about 30 ms on Node, and a few connected providers take 1–5 ms.
- The Worker conformance run failed for older reasons: its client did not send the token that decision
  0041 requires, and the deployment's account ID added Workers AI models to the synthetic catalog.
  The harness now sends the token and clears the account ID. No check was loosened.
- `router/best`, `router/rules` and the other virtual models are unchanged.
- Update, 2026-12-23: the prompt weights also learn from 768 short or easy prompts (848 since 2026-12-24), and the artifact gains an
  optional `tokenSlope`, because the spread of long answers does not apply to short ones. Older artifacts still load.
