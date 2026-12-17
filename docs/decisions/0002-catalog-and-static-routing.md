# 0002: Catalog snapshot and static routing

Date: 2026-10-21
Status: Accepted

## Context

Plan 3 assumed Phase 1 M2/M4 already existed. They did not: there was no
catalog, no model-ref parser, and no router pipeline. This change adds both, so
`sort: price|latency|throughput`, `:nitro`, `:floor`, provider preferences,
policy rules, and the three baseline virtual models are real rather than
console mock behavior.

## Catalog

- **Source:** `https://models.dev/api.json` (MIT). The committed snapshot also
  carries attribution. Verified on 2026-10-21: 232 providers, 9,168
  provider-model offerings in the raw payload.
- **Result:** `catalog/snapshot.json` contains **201 providers, 1,711 canonical
  models, 7,310 endpoints** after pruning providers/models we cannot serve.
  `catalog/report.md` records coverage, skipped providers, tool/vision counts,
  size-class distribution, and the 1,000-endpoint gate.
- **Normalization:** prices are integer pico-USD per token. Model ids are
  canonicalized with `canonical_model_id`; provider-specific ids become aliases
  only when a single owner exists and the alias does not shadow another
  canonical id. Unpriced cloud offerings are dropped; local offerings are kept
  at price 0.
- **Base URLs:** models.dev omits the API base for SDK-known providers
  (OpenAI, Anthropic, Google, Mistral, Together, DeepInfra, Vercel). Those use a
  fixed table. Templated or account-specific hosts (Bedrock, Vertex, Azure,
  Cloudflare gateway) are skipped: a base URL derived from a request would be an
  SSRF risk. This is why `providers` is smaller than the raw payload.
- **Size classes** (`tiny..frontier`) are a routing heuristic: parameter count
  in the model name when present, otherwise the highest output price per million
  tokens across providers. Overrides are not implemented yet; the heuristic is
  documented in the report so it is not mistaken for a benchmark result.
- **Local providers** (`lmstudio`, `privatemode-ai`, `lynkr`, `atomic-chat`) are
  detected by a loopback API host, priced at zero, marked `local`, and treated
  as configured without a key. That is what makes offline routing possible.

`npm run catalog:sync` fetches and regenerates the snapshot and report;
`--input <file>` replays a downloaded payload. The snapshot is validated with
Zod before it is written and again at load. Tests assert no dangling references,
unique endpoint ids, integer prices, and at least 1,000 endpoints.

## Static router

- **Pure pipeline:** `parseModelRef` → expand virtual/tier → resolve canonical →
  filter → order → chain. `planRoute(request, context)` has no I/O. The context
  carries the catalog, policy, configured providers, endpoint stats, a health
  snapshot, a seed, and the current time.
- **Hard filters:** provider availability (key or local), status, `only`,
  `ignore`, required parameters (`tools`, `response_format`), image/PDF
  modality, context fit (`promptTokensEst + max_tokens`), `max_price`, `zdr`,
  `data_collection`, `quantizations`, and open circuits.
- **Ordering:** explicit `provider.order` wins; otherwise price, measured
  latency/throughput (missing stats last, as in `router/stats.ts`), or the
  default weighted balance. The default ordering is seeded, so a replay is
  identical; it is a load-balancing heuristic, not a quality claim.
- **Tier reachability:** tier selection only considers models that have at least
  one endpoint reachable with the configured keys or local providers. Without
  that, cheap unconfigured providers would fill every tier slot and an offline
  gateway would route nowhere while local models were available.
- **Defaults:** `defaults.maxAttempts` caps the chain (4). `allow_fallbacks:
  false` restricts attempts to the first model. Unknown models and catalog
  variants return 404; `:online` and `:exacto` return a clear 400 until
  implemented.
- **Policy:** `routing.config.yaml` is Zod-validated. The default policy defines
  `tiny`, `medium`, `large`, the three baselines (`router/tiny`, `router/large`,
  `router/rules`), plus `router/cheapest` and `router/fastest`. Rules are
  first-match and ordered (vision, short-simple, code, math-reasoning).
- **Explain:** `POST /admin/api/routing/explain` returns the decision trace in
  the console's existing `RoutingTrace` shape, backed by the real plan. It only
  uses configured providers: with no cloud keys it plans to local providers.

## Not done

- Superseded in part by `0006-execution-stats-and-config.md`: adapters,
  `execute()`, `POST /api/v1/chat/completions` and passive endpoint stats now
  exist.
- No active probes, no health persistence across isolates, no cross-restart
  endpoint stats.
- `/api/v1/models` is a read-only listing; it does not implement every
  OpenRouter filter yet.
