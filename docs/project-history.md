# Project history and current state

This is a concise record of work completed during the ModelRouter build conversation. It describes implemented artifacts and documented experimental results. It is not a claim that every planned research gate has been passed.

## Product foundation

- Built a local-first Next.js console and Hono-backed gateway surface with a model catalog, model detail views, routing preview, Playground, activity, settings, auth controls, and benchmark screens.
- Added OpenAI-compatible routing and adapter behavior, public discovery endpoints, catalog export, Admin API routes, local storage paths, and an optional Cloudflare Worker build path.
- Added the documented OpenRouter compatibility matrix and conformance-oriented routing behavior. The source of truth for compatibility decisions is `docs/openrouter-compat-matrix.md`.

## Catalog and research knowledge base

- Replaced mock model information with a normalized provider catalog generated from public sources. The committed snapshot contains 1,711 canonical models, 201 providers, and 7,310 provider endpoints.
- Added a research overlay in `catalog/research/` with 999 canonical chat-capable profiles, source records, raw-fetch cache support, validation, reporting, capability affinities, evidence labels, lifecycle and pricing facts where known.
- Added catalog and research scripts for collection, normalization, validation, reporting, export, and research import.
- Preserved uncertainty. The current profile evidence is largely level C. Only 63 models have the permitted third-party measured evidence recorded in the research report. The router labels this distinction rather than treating all affinity data as benchmark proof.

## Static router

- Implemented a pure, deterministic planner with parse, expand, resolve, filter, order, chain, and execute stages.
- Added model reference variants, `models[]` fallback, provider preferences, seeded balancing, virtual models, policy YAML validation, DecisionTrace, and explain-only CLI and API support.
- Added deterministic prompt classification and assessment for task type, modality, complexity, structured output, research, planning, and decomposition advice.
- Added hard gates for availability, capability, context, policy constraints, data policy, pricing, health, lifecycle, freshness, and evidence when those options are enabled.
- Added `router/smart` Top-3 recommendations using catalog metadata, research evidence where available, cost, capacity, modality support, and observed endpoint health. Static routing remains the default behavior.
- Added retry, cooldown, streaming first-data fallback, circuit breaker, and OpenAI-style failure metadata to execution.

Read [Static routing](static-routing.md) for the detailed behavior.

## Benchmarking and evaluation

- Added task suites, import paths, scorers, budget checks, resumable item leasing, provider limits, retry handling, metrics, routing reports, Admin API, CLI commands, and a console workflow for benchmarking.
- Added pure statistical utilities including Wilson and bootstrap intervals, McNemar exact test, Holm correction, cost and latency summaries, and clearly labelled energy estimates.
- Added tests and mock-provider scenarios for budget, pinning, retry, resume, scorer edges, routing traces, and related behavior.

## RouterLM and local Ollama work

- Kept learned-routing work additive. It does not replace the static router. The policy default remains `strategy: static`.
- Added a local Qwen-backed prompt-rewrite preview in Playground, alongside a deterministic editor and static Top-3 recommendations for both original and rewritten prompts.
- Built frozen data, pilot, panel, public-development, local-study, published diagnostic, and catalog-preview workflows with explicit release gates.
- Added a portable local score collector that can shard work, resume safely, write atomic scores, validate imports, merge outputs, and create evaluation snapshots for eight local Ollama builds.
- Added a release-corpus inventory from GSM8K, CLINC150, and SQuAD. It found 32,888 prospective prompts after filtering and deterministic split assignment.
- Improved the collector to record a known Ollama repeat-limit abort as a scored no-answer instead of crashing an entire long collection.

The local runs are valuable diagnostics and data-collection infrastructure. They do **not** yet satisfy the documented release gate for automatically shipping a learned router. The gate requires approved comparable outcomes, independent development evaluation, calibration, and a measured improvement over static rules. Details and reproducible commands are in [RouterLM plan](routerlm-plan.md), [score collection](routerlm-score-collection.md), and [end-to-end local collection](routerlm-run-local-end-to-end.md).

## Deliberate non-changes

- Static routing was kept intact while learned-routing and local-model features were added around it.
- LLM weights are external runtime artifacts, not project files.
- No hosted provider key is required to inspect catalog data or obtain an explain-only routing plan.
- Cloudflare remains optional. Local Node plus WSL Ollama is the recommended current development path.

## Remaining planned work

1. Complete and independently review the release-quality RouterLM corpus and development split.
2. Compare a calibrated learned ranker against static rules and baselines.
3. Ship learned routing only if it clears the documented held-out evaluation gate. Otherwise retain static routing.
4. Continue catalog freshness checks and research coverage improvements, especially outside the currently measured code, tool-use, and general-chat categories.

This sequence is intentional. A reliable static system is more useful than a learned system with unmeasured quality.
