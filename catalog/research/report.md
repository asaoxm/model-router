# Model research report

Generated: 2026-10-31T08:13:32.227Z
Artifact version: `research-20261031-bee4ed78`
Retrieved live from public sources; raw payloads are cached under `catalog/research/raw/` for offline replay.

## Coverage

| Metric | Value |
| --- | --- |
| Canonical chat-capable models | **999** |
| Models with a capability profile | 999 |
| Models with measured benchmark evidence | 63 |
| Vendors | 151 |
| Provider offerings seen | 8936 |
| Rows without a canonical id (skipped) | 614 |
| OpenRouter entries matched to an existing model | 426 / 456 |
| Models added from OpenRouter only | 30 |
| Aider rows matched | 54 / 69 (20 ambiguous) |
| SWE-bench Verified rows matched | 108 / 158 (48 ambiguous) |

Counting rule: one canonical model per identity, not per provider replica. A row
only becomes a record when the source states a canonical id; resellers are
offerings, not extra models. Nothing was padded to reach a count.

## Evidence distribution

| Level | Models | Share |
| --- | --- | --- |
| B | 63 | 6.3% |
| C | 936 | 93.7% |

B = reputable third-party leaderboard. C = explicitly labelled inference (family
inheritance or tier prior). D = unknown. No A-level provider-published eval was
collected in this pass, so no model is claimed as A.

## Per-category measured coverage

| Category | Measured | Total | Coverage |
| --- | --- | --- | --- |
| code | 63 | 999 | 6.3% |
| math | 0 | 999 | 0.0% |
| reasoning | 0 | 999 | 0.0% |
| knowledge | 0 | 999 | 0.0% |
| summarization | 0 | 999 | 0.0% |
| long-context | 0 | 999 | 0.0% |
| tool-use | 63 | 999 | 6.3% |
| instruction-following | 0 | 999 | 0.0% |
| multilingual | 0 | 999 | 0.0% |
| vision | 0 | 999 | 0.0% |
| creative | 0 | 999 | 0.0% |
| general-chat | 63 | 999 | 6.3% |

Only `code`, `tool-use` and part of `general-chat` have permitted public
benchmarks in this pipeline. Every other category is a C-level prior, and is
labelled as such in the record. This is the honest state, not a gap to paper
over with invented numbers.

## Benchmark sources

- **SWE-bench Verified** (resolved, anchors 0–85) — <https://www.swebench.com/>. Agent+scaffold score; the scaffold, not only the model, decides part of the result.
- **Aider polyglot** (pass_rate_2, anchors 0–85) — <https://aider.chat/docs/leaderboards/>. Second-attempt pass rate over 225 Exercism-style tasks.

Weights per category (renormalised over the metrics a model actually has):

- code: SWE-bench Verified 0.45, Aider polyglot 0.55
- tool-use: SWE-bench Verified 0.7, Aider polyglot 0.3
- general-chat: SWE-bench Verified 0.25, Aider polyglot 0.25

## Vendor coverage (top 25)

- alibaba: 112
- openai: 106
- google: 63
- mistral: 58
- anthropic: 37
- deepseek: 37
- meta: 30
- x-ai: 28
- cohere: 28
- nvidia: 26
- z-ai: 23
- minimax: 18
- zhipuai: 18
- moonshotai: 17
- bytedance-seed: 13
- deepseek-ai: 12
- tencent: 12
- thedrummer: 12
- xiaomi: 12
- amazon: 11
- bytedance: 11
- fastino: 10
- inclusionai: 9
- perplexity: 7
- trustedrouter: 7

## Tier rule

Parameter count when disclosed (>=200B frontier, >=30B large, >=8B medium,
>=3B small), otherwise cheapest output price per 1M tokens (>= $30 frontier,
>= $8 large, >= $2 medium, >= $0.40 small). Tier priors used for unmeasured
categories: tiny 0.35, small 0.45, medium 0.55, large 0.68, frontier 0.8.

## Conflicts and gaps

- **SWE-bench is a system score.** Each row includes an agent/scaffold, so two
  entries for the same model can differ. We keep the highest verified score and
  record the agent in the metric note; this is not a pure model measurement.
- **Name matching is conservative.** Leaderboard names are matched by token
  signature; anything ambiguous is counted and skipped rather than guessed.
- **Provider prices differ.** The record stores the cheapest offering; the
  per-provider table keeps every offer.
- **No live latency/throughput measurement** was collected. Performance fields
  are null rather than estimated, and `:nitro` still uses this gateway's own
  observed stats.
- **Deprecated models** remain in the catalog when the upstream still lists
  them, marked `deprecated`.

## Sources

- S1 — models.dev public model API <https://models.dev/api.json> (MIT (models.dev))
- S2 — OpenRouter public model list <https://openrouter.ai/api/v1/models> (Public API; attribution required)
- S3 — Aider polyglot leaderboard <https://raw.githubusercontent.com/Aider-AI/aider/main/aider/website/_data/polyglot_leaderboard.yml> (Public leaderboard; metric + link only)
- S4 — SWE-bench leaderboard (Verified split) <https://www.swebench.com/> (Public leaderboard; metric + link only)
