# Researched catalog and smart static routing

1. Import the research CSVs into a versioned overlay. Keep the existing provider configuration and catalog IDs. Show sourced model facts, links, benchmark evidence and lifecycle in Models. Keep entries with no compatible endpoint visible for research.
2. Add a deterministic recommendation mode to the planner. It uses the existing hard gates, measures the cost of the estimated request, and ranks eligible models using task fit and available benchmark evidence. Retain the configured-provider and whole-catalog views. Use the same ranking for live requests that explicitly select router/smart.
3. Add a request assessment to the routing preview. It identifies the task, modalities, structured output requirements, and whether external research, planning or separate work items could help. The preview uses request text and attachment types. It runs locally without sending the prompt to a provider.

Acceptance covers the catalog overlay, distinct recommendations for short greetings, conservative gating for mixed inputs, fallback when evidence is missing, and a comparison of configured and catalog-wide recommendations. New model endpoints use existing provider configuration and published prices. Native API capabilities are labeled where support differs from the gateway's Chat Completions surface.

## Catalog

`npm run catalog:import-research -- <csv-directory>` reads the research export and creates `catalog/research/routing-catalog.json`. It is an offline build. The local gateway and the local export CLI add this file to the normal snapshot on load. A custom `CATALOG_PATH` uses its own snapshot unless an overlay is passed in `ROUTING_RESEARCH_PATH`.

Research model IDs join on exact ID or an unambiguous developer namespace alias. Direct provider options join on model ID, existing provider ID and provider model ID. New options are limited to the audited OpenAI and Gemini Chat Completions surfaces. The Models page keeps other models available for inspection. Published model capabilities and individual provider options are shown in separate sections.

Epoch AI's selected benchmark and training facts come from [Capabilities & benchmarking](https://epoch.ai/benchmarks/use-this-data) and [Data on AI Models](https://epoch.ai/data/ai-models-documentation) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The model inventory also uses [Models.dev](https://github.com/anomalyco/models.dev) under the MIT license and the provider sources listed in the imported records.

Since 2026-12-22, Smart ranks by predicted value when `catalog/research/router-value.v1.json` is loaded. See [value routing](value-routing.md). The scoring rules described below are the fallback without that file.

## Explaining a request

`POST /admin/api/routing/recommend` accepts a prompt and attachment types, or chat messages with content parts. It returns a task assessment and up to three distinct models per available, overall, or native API group. The routing preview works without provider credentials. Posted content and attachment types may affect recommendations, but the preview does not fetch or interpret attachment contents. Exact media costs and attachment token counts need provider-specific data.

The executable `router/smart` route applies provider, capability, lifecycle, context and output-limit gates before ranking. It weighs task complexity, model size class, estimated text cost, and measured gateway latency and errors where recent samples exist. It prefers independently measured conservative affinities for tasks with comparable evidence. Coding can use a single independent MirrorCode result at the same reported effort as a weaker signal. A model with no comparable evidence receives a catalog-fit explanation. The scoring rules depend on public catalog facts and configured gateway observations.

Gemini video and PDF requests with inline base64 data URLs can execute through the gateway. Use a `video_url` part with a `data:video/mp4;base64,...` URL or a `file` part with `file_data` set to `data:application/pdf;base64,...`. The gateway translates those requests to Gemini's native generate-content API and returns Chat Completions JSON or SSE. This path handles text and structured JSON without tools. Keep the combined inline data and text under 19 MB of encoded input. [Gemini content API](https://aistudio.google.com/api-reference/generate-content)

The local console starts with real data and defaults new Playground sessions to Smart static. The Worker build loads the same researched snapshot from Static Assets. Both targets run the same SDK conformance suite against a local upstream. The rules and learned routes remain independently selectable.

`npm run routing:init -- --style balanced|cheapest|fastest|quality` generates ordered rules from configured cloud providers or reachable local runtimes. It prints the evidence for each pick and shows changed lines before replacing an existing policy. Use `--dry-run` to preview and `--force` to apply an existing-file update. Fastest uses published throughput where present and labels missing measurements.

## Workers AI smoke comparison

`npm run bench:router-smoke` plans 60 identical tasks for Smart static, static rules, and three pinned Workers AI models. `npm run bench:router-smoke -- --live --out=router-smoke.json` runs the comparison from Node, with deterministic scoring, measured gateway latency, nominal provider cost, paired quality retention, and Holm correction across baseline comparisons. The live run uses only Workers AI, with a $0.10 nominal run limit. Set `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_WORKERS_AI_TOKEN` in the environment or `.env.local`. Plan-only results contain model picks without quality or latency claims. [Workers AI REST setup](https://developers.cloudflare.com/workers-ai/get-started/rest-api/) · [Cloudflare pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/)
