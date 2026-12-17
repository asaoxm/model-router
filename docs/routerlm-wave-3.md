# RouterLM Wave 3 evaluation

November 29, 2026. The offline evaluator ran six fixed policies against the frozen AutoBench panel. **Neither training gate passed.** The freeze yielded zero approved training outcomes and zero comparable held-out development outcomes. The training threshold is 20,000 deduplicated prompts with eligible outcomes across at least eight models. The headroom gate also needs a practical effect threshold fixed before evaluating the development split. [Wave plan](routerlm-plan.md)

## External results

The panel has 248 English, single-turn text prompts in 248 prompt clusters and 4,854 published judge scores across 20 canonical models. The planner's active-offer gate excluded two models whose offers are marked deprecated in the frozen catalog, Gemini 3.7 Flash and Kimi K2.6. That leaves 18 eligible models and scores for 4,373 of 4,464 eligible prompt–model pairs. [Publisher dataset and license](https://huggingface.co/datasets/AutoBench/router-benchmark-2026-10#license) · [Publisher methodology](https://www.autobench.org/reports/do-llm-routers-pay-for-themselves.pdf)

**Always-largest averaged 95.04 out of 100 on the 235 prompts scored for every fixed policy. Smart averaged 94.80.** The paired difference was 0.24 points with a 95% interval of −0.69 to 1.18, giving no clear difference on this diagnostic. Always-largest picked Qwen3.8 Max on all 248 prompts. The observed oracle averaged 98.20 on the same 235 prompts, a 3.16-point gap to always-largest with a 95% interval of 2.55 to 3.93. Restricting the analysis to the 200 prompts with all 20 published scores gave a gap of 2.61 points with a 95% interval of 2.04 to 3.41.

| Policy | Scored top-1 picks | Mean score / 100 | Paired oracle gap, points (95% interval) |
| --- | ---: | ---: | ---: |
| Always-largest | 242/248 | 94.78 | 3.34 (2.67–4.11) |
| Smart | 246/248 | 94.58 | 3.47 (2.75–4.30) |
| Rules | 242/248 | 92.57 | 5.58 (4.48–6.81) |
| Frozen prior with rules fallback | 242/248 | 92.57 | 5.58 (4.48–6.81) |
| Legacy ranker | 243/248 | 91.91 | 6.18 (5.10–7.40) |
| Seeded random | 243/248 | 90.84 | 7.26 (5.94–8.73) |

Each table row uses that policy's own scored prompts. The prior's confidence margin test sent all 248 prompts to rules. Popularity, matrix factorization, and kNN have implementations and synthetic tests. They yielded no measured result because the freeze contains no licensed, comparable training outcomes.

Smart supplied three models on all 248 prompts. All three had scores on 235 prompts, with an exact observed-oracle hit on 29.8% and mean NDCG@3 of 0.965. Rules and the legacy ranker supplied one or two unique models from their attempt chains. The machine report records that list coverage alongside the ranking metrics.

### Stratified results

These are paired oracle gaps for the fixed always-largest control. The machine report contains each policy's gaps and coverage across all 10 publisher domains and five publisher difficulty buckets, plus the router's task, estimated length, and input format.

| Stratum | Scored / total | Gap, points (95% interval) |
| --- | ---: | ---: |
| Up to 128 estimated input tokens | 59/60 | 1.82 (1.43–2.26) |
| 129–512 estimated input tokens | 142/146 | 3.05 (2.37–3.84) |
| 513 or more estimated input tokens | 41/42 | 6.52 (3.89–10.08) |
| Publisher's very simple questions | 50/50 | 1.55 (1.16–1.99) |
| Publisher's very difficult questions | 42/44 | 4.82 (3.29–6.64) |
| Text with a code fence | 17/17 | 3.46 (1.74–5.44) |

The 513+ bucket contains the longer prompts in this panel. The panel supplies no direct evidence about very long context, other languages, attachment processing, tool calls, or schema-constrained output. The publisher's agentic tool-use topic describes the question content. Requests in this replay carry text only.

## Method and limits

- `pnpm routerlm:eval` verifies the frozen corpus, catalog snapshot, research overlay, and publisher question metadata. It calls the existing planning functions with a fixed clock and seed, restricted to the publisher's canonical model pool. The planner assumes the catalog's providers are available for selection. Every run is offline, with zero provider requests and zero inference spend.
- Rules and the legacy ranker use the first distinct IDs in their actual attempt chains. Smart uses its recommendation list. The prior ranks commonly eligible, evidence-backed candidates and applies its frozen confidence switch. Always-largest orders by catalog tier, then the lowest eligible blended catalog price, then model ID. Random shuffles the eligible IDs with a prompt-specific deterministic seed. Each policy makes its choice before joining to observed scores.
- The oracle is the highest observed score among the eligible models for a prompt. A missing score stays missing. Gaps are paired only where the relevant first pick and oracle are both observed. The intervals use 2,000 whole-cluster resamples at seed 20261129. The intervals describe this historical panel and include neither judge uncertainty nor a correction for selecting the strongest comparator from the panel. Exact oracle hits differ from the publisher's near-best threshold metric. [Publisher scoring method](https://www.autobench.org/reports/do-llm-routers-pay-for-themselves.pdf)
- The November catalog and October prior are replayed against August publisher scores. The replay measures historical judge scores at canonical-model level. It establishes neither current endpoint quality nor speed, price, or cost savings. Keep this examined panel out of fitting and calibration. Freeze a separate final test before model development. [AutoBench release and license](https://huggingface.co/datasets/AutoBench/router-benchmark-2026-10#license)

The generated [evaluation JSON](../training/data/exports/wave-3-evaluation.json) includes input hashes, per-policy coverage, pooled and stratified estimates, and selections keyed by prompt hash. The exported report excludes prompt text, model answers, and per-prompt judge scores. [Reproduction and data provenance](../training/data/README.md)
