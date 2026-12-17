# Static routing

## Purpose and default

Static routing is ModelRouter's default request planner. It produces a deterministic ordered attempt chain from the request, catalog snapshot, policy, configured providers, health data, and a seed. It does not call an LLM to make the choice and it does not inspect attachment contents. That makes it usable with zero API keys for planning and explanation.

The entry point is `planRoute` in `server/router/plan.ts`. The same plan is used by the gateway, the console's routing preview, and the CLI explanation. The only effectful part is the executor after a plan has been made.

```text
request
  -> parse and classify
  -> expand aliases, virtual models, rules, and models[]
  -> resolve catalog endpoints
  -> hard-filter ineligible endpoints
  -> order remaining endpoints
  -> make a diverse, bounded fallback chain
  -> execute only when the caller asks to send the request
```

`POST /admin/api/routing/explain` and `pnpm route -- --explain ...` stop before execution. Their DecisionTrace shows candidates, rejections, ordering, and the attempt chain without sending a prompt upstream.

## Catalog scope

The checked-in catalog snapshot currently contains:

| Catalog artifact | Count | Meaning |
| --- | ---: | --- |
| `catalog/snapshot.json` | 1,711 canonical models | Distinct model identities used by routing |
| `catalog/snapshot.json` | 201 providers | Provider records |
| `catalog/snapshot.json` | 7,310 endpoints | Provider-specific offers with their own price, context, and capabilities |
| `catalog/research/models.jsonl` | 999 chat-capable models | Research overlays with provenance and capability profiles |

The catalog and research overlay are different datasets. A model can be routable from the catalog without a research profile. Conversely, research facts are not enough to execute an API request until a provider endpoint and credentials or local runtime are available.

The catalog source report is [catalog/report.md](../catalog/report.md). The research coverage and limitations are in [catalog/research/report.md](../catalog/research/report.md).

## Request understanding

The classifier is deterministic. It estimates prompt tokens, counts user turns, detects declared or inline image input, tools, JSON schema, code fences, and math-symbol density. Keyword scores classify a request as `code`, `math`, `reasoning`, `knowledge`, `summarization`, or `general`. The `x-router-task` header can provide an explicit task override.

An accompanying assessment detects simple chat, structured output, image, audio, video, or PDF input, likely complexity, and whether the text suggests research, planning, or decomposition. These recommendations are advisory. The router never browses the web and never claims that it has analyzed an attachment just because an attachment type was declared.

For example, a short greeting normally becomes a small-tier, low-cost request. Code tends toward medium then large. Math and reasoning tend toward large. Image input requires an image-capable endpoint. The default rules are policy, not hidden model judgment.

## Hard eligibility gates

Before ranking, every candidate must pass the following applicable gates:

- A configured provider key, an available local runtime, or explicit `--assume-available` planning mode
- Active endpoint and provider status
- Required input modality, tools, structured-output support, and requested parameters
- A context fit using a conservative token estimate and safety margin
- Provider `only`, `ignore`, `require_parameters`, `data_collection`, `zdr`, `quantizations`, and `max_price` constraints
- Circuit-breaker and provider-health state
- Optional lifecycle, freshness, evidence, and diversity gates

The planner records why each rejected endpoint was removed. A candidate that fails a hard gate cannot be reintroduced by a later ranking rule.

## Ordering and fallback behavior

Provider preferences use OpenRouter-compatible public request semantics:

- `order` gives provider priority
- `only` and `ignore` constrain providers
- `allow_fallbacks` decides whether later attempts may be used
- `sort` accepts price, throughput, or latency
- `:free` selects only an existing free catalog variant
- `:nitro` and `:floor` request throughput and price behavior respectively

When a caller supplies `sort` or `order`, the router does not load-balance. Otherwise it uses seedable, price-weighted balancing among healthy endpoints. For `:nitro`, latency, and throughput, recent local endpoint observations are used when sufficient data exists. Unknown measurements do not get invented.

The chain is normally capped at four attempts. It prefers family diversity so a single family or provider outage is less likely to exhaust the whole chain. The executor retries transient network failures, 408, 429, and 5xx responses on the next eligible attempt with cooldown handling. It skips a provider on 401, 402, or 403 and returns client-caused 4xx responses without treating them as candidate failure. A streaming request can fall back only before its first real data chunk. SSE keepalive comments do not commit a stream.

## Default policy and virtual models

`routing.config.yaml` is validated with Zod. A partial file merges over the default policy, so changing one default does not silently delete built-in tiers. The default static policy has these tiers and virtual models:

| Virtual model | Intended selection |
| --- | --- |
| `router/tiny` | tiny and small catalog tiers |
| `router/large` | large and frontier tiers |
| `router/rules` | first matching policy rule, then medium and large fallback |
| `router/cheapest` | eligible catalog endpoints ordered by price |
| `router/fastest` | eligible catalog endpoints ordered by observed throughput |
| `router/smart` | evidence-aware Top 3 ranking over eligible catalog candidates |
| `router/best` / `router/auto` | optional learned-ranker path, falling back when unavailable |

Built-in rules are evaluated in order and first match wins:

1. Vision input requires image support and uses the large tier.
2. A short general or knowledge request with no tools uses tiny then medium.
3. Code uses medium then large.
4. Math or reasoning uses large.

Rules can be changed in YAML through conditions on token length, task type, media, tools, and JSON-schema use. Static remains the policy default. The experimental learned route is not silently enabled on a fresh install.

## How `router/smart` recommends three models

`router/smart` first runs the same hard eligibility gates as every route. It then ranks candidates by:

- Request complexity matched against catalog size class
- Direct research affinity for the relevant category where available
- A measured research-index profile when enough measurements exist
- Active lifecycle status and reasoning capability for complex work
- Estimated request cost, including published long-context rates where present
- Recent local error and first-token observations only when enough fresh data exists
- Provider priority and modality surface compatibility

It returns at most one provider option per canonical research identity and explains each recommendation. A recommendation reports whether its reason is benchmark-backed or catalog-backed. When task-specific evidence is absent, it says that it is using catalog capacity and cost rather than pretending there is a benchmark result.

The result has both **best overall** and **best available** views. Overall can include an otherwise suitable cloud endpoint whose key is missing. Available is restricted to configured provider keys and discovered local runtimes.

## Research data used by static recommendations

The research overlay supplies structured, sourced facts including lifecycle, modalities, context, feature support, pricing, data policy, parameter class, provider offers, capability affinities, evidence level, and routing hints. Every non-null researched fact retains source, retrieval date, and confidence.

For this snapshot, the evidence distribution is deliberately conservative: 63 models have permitted third-party measured evidence at level B and 936 have explicitly labelled level-C family or tier priors. The usable measured coverage is mainly code, tool use, and a portion of general chat. Other categories are not treated as measured benchmarks. Read the research report before using affinity values for high-stakes decisions.

Pricing, context, modality, and provider-specific support are evaluated at the endpoint level because they can differ for the same model at different providers. The model research profile augments that endpoint data. It does not override a hard incompatibility.

## Operational commands

```powershell
# Explain without provider keys or an upstream request.
$request = @{ model = 'router/smart'; messages = @(@{ role = 'user'; content = 'Design a JSON API and tests' }) } |
  ConvertTo-Json -Depth 5 -Compress
pnpm route -- --explain $request --assume-available --no-local --json

# Validate the committed catalog.
pnpm catalog:verify
```

For startup and provider configuration, see [Project setup](../README.md).
