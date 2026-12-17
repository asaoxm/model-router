# ModelRouter, Phase 1 Plan: Static-Routing Gateway

TypeScript-only. Runs on Cloudflare Workers and fully locally. OpenRouter-compatible API. 1000+ catalog entries.

---

## 0. How to use this document (Antigravity)

- Place `AGENTS.md` at the repo root (standing rules) and this file at `docs/PHASE1_PLAN.md`.
- Work milestone by milestone (section 9). Each milestone lists deliverables, owned packages, and acceptance tests.
- After M1 merges, M2, M3, M4 and M6 can run as parallel agents in Manager view. File ownership is split so they do not collide.
- Do not mark a milestone done until its acceptance tests pass under `pnpm verify`.

## 1. Goal and scope

**Goal:** a drop-in gateway where a client changes only its `baseURL` and can call any model in a 1000+ entry catalog. Routing is static, deterministic, and explainable. Everything needed to train a learned router in Phase 2 is recorded from day one.

**In scope**
- OpenRouter-compatible `chat/completions` (streaming and non-streaming), `models`, model endpoints, providers, generation lookup.
- Catalog of 1000+ endpoints built from open data sources, reproducible via one command.
- Static routing: model-ID variants, provider preferences, sorting, fallbacks, policy-file rules, virtual models.
- Three baselines from the project doc: Tiny-only, Large-only, rule-based.
- Dual runtime (Workers and local Node) sharing one core.
- Request logging that doubles as the Phase 2 training dataset.
- A small eval harness (quality, latency, cost, estimated energy, Pareto, oracle regret).

**Out of scope for Phase 1:** learned routing, bandits, RouterLM, credits/billing, OAuth, dashboard UI, embeddings/image/audio endpoints, Responses API, inbound Anthropic-format API, BYOK vault, response caching, server-side plugins (web search etc.).

**Phase 1.5 candidates:** Bedrock (SigV4), Azure OpenAI, Vertex (service-account JWT), `/embeddings`, inbound `/v1/messages`, native Gemini translator, Durable Object health and rate limiting.

## 2. Reference architecture (inferred from OpenRouter's public docs)

```
Client (OpenAI SDK / OpenRouter SDK / curl)
   |
   v
Auth (gateway key)  ->  Parse body + model ref (variants, models[], preset/virtual)
   |
   v
Resolve: canonical model -> Endpoints (one per provider offering)
   |
   v
Filter (hard constraints)  ->  Order (sort / weighted balance)  ->  Attempt chain
   |
   v
Adapter (OpenAI-compatible passthrough | Anthropic translator | ...)
   |
   v
Normalize response + usage + cost  ->  Log generation  ->  Respond (SSE or JSON)
```

**The key concept to copy:** a **Model** (canonical, e.g. `author/slug`) has many **Endpoints** (provider offerings), each with its own price, context length, supported parameters, quantization, and health. Routing happens across endpoints, then across models for fallbacks. Get this data model right and everything else follows.

## 3. Repo layout

```
modelrouter/
  AGENTS.md
  apps/
    local/          Node entrypoint (Hono node-server), SQLite, Ollama discovery
    worker/         Workers entrypoint (Hono), KV + D1 bindings, wrangler.jsonc
    cli/            `modelrouter` CLI: catalog sync/verify, route --explain, bench
  packages/
    core/           types, errors, model-ref parser, SSE utils, money, ports (interfaces)
    catalog-schema/ zod schemas + normalized types for Provider/Model/Endpoint
    catalog/        source ingesters, normalizer, dedupe, overrides, report
    adapters/       openai-compatible, anthropic, gemini-openai-compat
    router/         static router pipeline, policy config, classifier, attempt executor
    gateway/        createApp(deps): Hono routes, auth, error mapping
    storage-memory/ test doubles
    storage-sqlite/ better-sqlite3 + Drizzle (shared SQL migrations with D1)
    storage-cloudflare/ KV catalog store, D1 log/key store
    eval/           benchmark harness, metrics, Pareto, oracle regret
  catalog/          snapshot.json, overrides/*.yaml, report.md
  docs/             PHASE1_PLAN.md, openrouter-compat-matrix.md, decisions/
```

## 4. Key design decisions

| Decision | Choice | Why |
|---|---|---|
| HTTP framework | **Hono** | Same app object runs on Workers and Node. |
| "Run locally" | A real **Node server**, not only `wrangler dev` | Works with zero Cloudflare dependency and offline. `wrangler dev` is used for Worker parity tests. |
| App assembly | `createApp(deps)` in `packages/gateway` takes ports (storage, clock, RNG, fetch, env) | Both entrypoints are about 50 lines of wiring. Tests inject fakes. |
| DB | **Drizzle (sqlite dialect)**; D1 on Workers, better-sqlite3 locally | D1 is SQLite-compatible, so one schema and one migration set serve both. |
| Provider coverage | One generic **OpenAI-compatible adapter** plus 2 translators | Most providers speak the OpenAI wire format, so coverage scales with data, not code. |
| Catalog delivery | Data, not code. Per-model KV keys on Workers, in-memory index locally | Avoids bundle limits and cold-start JSON parsing. |
| Static policy | YAML/JSON config validated by Zod | Behavior changes without code changes; Phase 2 swaps in a learned router behind the same interface. |
| Adapters | Hand-written, thin | Learning how the translation works is part of the project goal; avoids heavy SDKs in the Worker bundle. |
| Tokens | `chars/4` estimator with a safety margin | A real tokenizer is heavy for Workers. Replace later if needed. |

**Dev toolchain:** pnpm workspaces, tsup (or tsdown), Vitest, `@cloudflare/vitest-pool-workers`, Biome, Wrangler, Zod (consider `zod/mini` for the Worker path), `openai` and `@openrouter/sdk` as **dev-only** contract-test clients.

## 5. Data model (normalized catalog)

```ts
type ProviderKind = 'openai-compatible' | 'anthropic' | 'google-openai' | 'local';

interface Provider {
  id: string; name: string; kind: ProviderKind;
  baseUrl: string;
  auth: { scheme: 'bearer' | 'x-api-key' | 'none'; envVar: string };
  dataPolicy: { trainsOnData: boolean | null; retention: 'none' | '30d' | 'unknown'; zdr: boolean };
  quirks: { maxTokensField?: 'max_tokens' | 'max_completion_tokens'; noStreamUsage?: boolean; noTools?: boolean };
}

interface Model {                       // canonical
  id: string;                           // 'author/slug'
  name: string; author: string; family?: string;
  modalities: { input: Modality[]; output: Modality[] };
  contextLength: number;
  openWeights?: boolean;
  sizeClass?: 'tiny' | 'small' | 'medium' | 'large' | 'frontier';  // drives tiers
  aliases: string[];                    // provider-specific names mapped to this id
}

interface Endpoint {                    // one provider offering of a model
  id: string; modelId: string; providerId: string; upstreamModelId: string;
  pricing: { promptPico: number; completionPico: number; cacheReadPico?: number; cacheWritePico?: number; requestPico?: number };
  contextLength: number; maxCompletionTokens?: number;
  supportedParameters: string[];        // 'tools', 'response_format', 'reasoning', ...
  quantization?: 'fp16' | 'bf16' | 'fp8' | 'int8' | 'int4' | 'unknown';
  catalogVariant?: 'free' | 'extended' | 'thinking';
  status: 'active' | 'deprecated' | 'unavailable';
  source: { name: string; fetchedAt: string; confidence: 'high' | 'medium' | 'low' };
  stats?: { p50LatencyMs?: number; p50TokensPerSec?: number };   // filled by probes, null at first
}
```

Money: integer **pico-USD per token** internally (1 USD per 1M tokens = 1,000,000 pico per token). This keeps fractional-cent prices exact. Convert to OpenRouter-style per-token decimal strings only at the API edge.

**Catalog is not the same as routable.** A catalog entry is *routable* only if its provider has a configured key or is local. `GET /models` supports `?available=true` to show only routable entries.

## 6. Compatibility surface

### 6.1 Endpoints

| Route | Phase 1 |
|---|---|
| `POST /api/v1/chat/completions` (alias `/v1/chat/completions`) | Yes: stream and non-stream, tools, JSON mode / structured outputs passthrough |
| `GET /api/v1/models` | Yes, with filters (`supported_parameters`, `category`-style tags optional, `available`) |
| Model detail and model endpoints routes | Yes (confirm exact paths in the spec-sync) |
| `GET /api/v1/providers` | Yes |
| `GET /api/v1/generation?id=` | Yes, served from the local request log |
| `GET /api/v1/key` | Minimal (gateway key info) |
| `/embeddings`, `/responses`, inbound `/v1/messages` | Phase 1.5+ |

### 6.2 Request extensions to implement

- `models: string[]` and `route: "fallback"`: ordered model fallbacks.
- `provider`: `order`, `only`, `ignore`, `allow_fallbacks`, `require_parameters`, `data_collection`, `zdr`, `quantizations`, `max_price`, `sort` (`"price" | "throughput" | "latency"` or an object with percentile options).
- `usage: { include: true }`: return cost in the response.
- Accept and ignore with a warning header: `transforms`, `plugins` (until implemented).

### 6.3 Model ID grammar and variants (verified against public docs)

- Format: `author/slug[:variant...]`.
- **Catalog variants** (`:free`, `:extended`, `:thinking`) are separate catalog entries with their own pricing and context. A model ID has **at most one**. If the entry does not exist, return 404 (no silent fallback to the base model).
- **Routing variants** (`:nitro` = fastest, `:floor` = cheapest, `:exacto`, `:online`) are accepted on any model ID at request time and use the **base model's metadata**. Any number may appear; **the last sorting variant wins**.
- Phase 1 implements `:free`, `:nitro`, `:floor`. Return a clear 400 for `:online` and `:exacto` until implemented.
- Parser must be a pure function with a table-driven test suite covering combinations like `a/b:free:nitro`.

### 6.4 Behavior to match

- **Default routing** (no `sort` or `order`): load-balance across endpoints weighted toward lower price, deprioritizing endpoints with recent failures. Confirm exact weighting in the spec-sync. Use a **seedable RNG** so tests are deterministic.
- If `sort` or `order` is set, **load balancing is disabled** and endpoints are tried in that order (verified).
- Remaining endpoints act as fallbacks unless `allow_fallbacks: false`.
- Errors: OpenAI-style `{ "error": { "code", "message", "metadata?" } }`. When every attempt fails, return 502 with `metadata` listing attempts (provider, status, short reason).
- Streaming: SSE `data:` chunks in OpenAI format, final `data: [DONE]`. Send SSE comment keepalives while waiting for the first upstream byte. Mid-stream failure is emitted as an error chunk with `finish_reason: "error"`.
- Response includes the serving `provider` and a generation `id` usable with `/generation`.

### 6.5 Spec-sync task (do this first, in M0)

Fetch `https://openrouter.ai/docs/llms-full.txt` (documented as the full docs dump) and the live `GET https://openrouter.ai/api/v1/models` response (public listing). Produce `docs/openrouter-compat-matrix.md`: one row per request field, response field, route, header, error code, and variant, with columns *documented / observed / Phase 1 status / test id*. **This file is the source of truth for conformance. Do not rely on this plan's memory of the API where the matrix disagrees.**

## 7. Static router specification

### 7.1 Interface (stable across phases)

```ts
interface Router {
  plan(req: NormalizedRequest, ctx: RouteContext): Promise<RoutingPlan>;
}
interface RoutingPlan {
  attempts: Attempt[];          // ordered endpoint attempts across models
  trace: DecisionTrace;         // features, candidates, filters applied, scores, reasons
}
```

Phase 2 adds `LearnedRouter implements Router`. Nothing else changes.

### 7.2 Pipeline (each stage is a pure function)

1. `parseModelRef`: base id, catalog variant, routing variants.
2. `expand`: virtual models and policy rules to an ordered model list; merge with `models[]`.
3. `resolve`: canonical id (via aliases) to endpoints.
4. `filter` (hard constraints): provider `only`/`ignore`, key available, status active, modality match (images/audio/pdf), `require_parameters` / tools / structured outputs, context fits (estimated prompt + `max_tokens`), `max_price`, `zdr`, `data_collection`, `quantizations`, circuit breaker not open.
5. `order`: `order` list, else `sort` strategy, else weighted balance.
6. `chain`: concatenate across models, cap at `maxAttempts` (default 4).
7. `execute` (the only effectful stage): per-attempt timeout, total deadline, retry classification.

### 7.3 Retry classification

| Upstream result | Action |
|---|---|
| Network error, timeout, 408, 5xx | Next attempt; count toward circuit breaker |
| 429 | Next attempt; cooldown the endpoint (honor `Retry-After`) |
| 401 / 403 / 402 from provider | Skip whole provider for this request, log loudly (misconfigured key or credits) |
| 400 context-length or unsupported-parameter | Next attempt only if a different endpoint could succeed; else return mapped 400 |
| Other 4xx caused by the client's body | Return mapped error, no retry |

**Streaming rule:** fallback is allowed until the first real `data:` content chunk has been forwarded to the client. SSE comment keepalives do not count. After that, failures become in-stream error chunks.

### 7.4 Health

`HealthStore` port with a per-isolate in-memory circuit breaker (N consecutive failures or error-rate over a window opens it for a cooldown). Optional KV write-through on Workers. State is best-effort on Workers because isolates are ephemeral; Durable Objects come in Phase 1.5/3.

### 7.5 Query classifier (deterministic, not ML)

Outputs features, not decisions, and logs them (they become Phase 2 inputs):
`promptTokensEst`, `turns`, `hasImages`, `hasTools`, `hasJsonSchema`, `codeFenceCount`, `mathSymbolRatio`, keyword scores, `taskType` in `{code, math, reasoning, knowledge, summarization, general}` with a confidence. A header `x-router-task` can override `taskType` (useful for benchmarks).

### 7.6 Policy file (`routing.config.yaml`)

Example. Model IDs are illustrative; resolve against the real catalog.

```yaml
version: 1
defaults: { sort: default, maxAttempts: 4, allowFallbacks: true }

tiers:                       # tiers can be explicit lists or selectors over catalog metadata
  tiny:   { models: ["<small-model-a>", "<small-model-b>"] }
  medium: { select: { sizeClass: [medium], minContext: 32000 } }
  large:  { models: ["<frontier-model-a>", "<frontier-model-b>"] }

virtual:
  router/tiny:  { chain: [tiny] }                 # baseline: Tiny-only
  router/large: { chain: [large] }                # baseline: Large-only
  router/rules: { rules: default, fallbackChain: [medium, large] }
  router/cheapest: { select: { requires: [tools] }, sort: price }
  router/fastest:  { select: {}, sort: throughput }

rules:
  - name: vision
    when: { hasImages: true }
    use:  { chain: [large], require: { modalities: [image] } }
  - name: short-simple
    when: { promptTokensLt: 400, taskType: [general, knowledge], hasTools: false }
    use:  { chain: [tiny, medium] }
  - name: code
    when: { taskType: [code] }
    use:  { chain: [medium, large] }
  - name: math-reasoning
    when: { taskType: [math, reasoning] }
    use:  { chain: [large] }
```

**"Escalation" in Phase 1 means the static fallback chain on error only.** Quality-based escalation (small answers, check confidence, escalate) is Phase 2.

### 7.7 Explainability

`modelrouter route --explain '<json request>'` prints the full `DecisionTrace` without calling any upstream. The same trace is stored with every logged request.

## 8. Runtime specifics

### 8.1 Cloudflare Workers

Constraints to design around (from Cloudflare's published limits; recheck at implementation time, since pages show different ceilings across versions):

- **Free plan:** 10 ms CPU per request, 50 subrequests, 3 MB bundle. **Paid plan:** CPU limit defaults to 30 s and is configurable up to 5 min; much higher subrequest and bundle ceilings. Wall-clock is not capped while the client stays connected, so streaming works.
- **Assumption:** target the Paid plan, but design so the common non-streaming passthrough path fits the Free plan's CPU budget. Translators (Anthropic) and logging are the CPU risk.

Rules:
- **Never bundle the catalog.** Publish it to KV with `pnpm catalog:publish`:
  - `meta:version`, `idx:models` (compact list for `/models`, pre-paginated), `model:{id}` (model plus its endpoints, small), `alias:{name}` to canonical id.
  - Routing needs one `model:{id}` read per candidate model (use `cacheTtl`). `/models` responses are built from pre-computed index pages and cached at the edge.
- **No big JSON parse at startup.** Validation (Zod) happens at publish time, not request time.
- Logging via `ctx.waitUntil()` writing to D1, batched where possible.
- Streaming passthrough with a `TransformStream` that keeps only a small rolling tail to extract the final `usage` chunk. Do not `tee()` into a slow consumer.
- Ask upstream for usage in streams (`stream_options.include_usage`) when the provider supports it; otherwise estimate and mark `usage.estimated = true`.
- Fallback attempts are bounded (`maxAttempts` plus KV reads), so subrequests stay far below the Free limit.
- Secrets: `wrangler secret put PROVIDER_KEY_<PROVIDER_ID>`. Config in `wrangler.jsonc` (KV `CATALOG`, D1 `DB`). After first deploy, check CPU time in Workers Logs and record it in `docs/perf.md`.

### 8.2 Local

- `apps/local`: Hono node-server on `:8787`, SQLite file at `./data/modelrouter.db`, same Drizzle migrations as D1.
- Loads `catalog/snapshot.json` into an in-memory index at start.
- Reads provider keys from `.env` (`PROVIDER_KEY_<ID>`) and policy from `routing.config.yaml`.
- On start, auto-discovers local runtimes (Ollama `/api/tags`, plus OpenAI-compatible `/v1/models` on LM Studio / llama.cpp / vLLM ports) and adds `local/*` endpoints at price 0.
- Optional `Dockerfile` and `docker-compose.yml`.
- **Offline proof:** with the network disabled and Ollama running, a chat completion routed to a local model must succeed.

### 8.3 Parity

One conformance suite (`pnpm test:conformance`) runs the same black-box tests against the Node server and `wrangler dev`, using the real `openai` SDK as the client and a mock upstream server.

## 9. Milestones

Sizes: S small, M medium, L large.

### M0: Spec-sync and scaffold (S) *(single agent)*
- pnpm monorepo, TS strict, Biome, Vitest, CI (`pnpm verify`), lint rule banning `node:*` / `cloudflare:*` in portable packages.
- `docs/openrouter-compat-matrix.md` per section 6.5.
- **Accept:** `pnpm verify` green on an empty skeleton; lint rule demonstrably fails on a banned import.

### M1: Core types, ports, model-ref parser (M) *(single agent; blocks others)*
- `packages/core` and `catalog-schema`: types from section 5, `GatewayError`, money helpers, SSE encode/parse utils, port interfaces (`CatalogStore`, `KeyStore`, `HealthStore`, `RequestLogStore`, `Clock`, `Rng`).
- `parseModelRef` with table-driven tests (including `:free:nitro`, multiple sorting variants, unknown suffix).
- **Accept:** 100% branch coverage on the parser and money helpers; interfaces documented.

### M2: Catalog ingestion (L) *(parallel; owns `packages/catalog`, `apps/cli` catalog commands)*
- Sources, in priority order:
  1. **models.dev** `https://models.dev/api.json` (open-source DB of providers, models, pricing, limits, capabilities). Check its license.
  2. **OpenRouter public `GET /api/v1/models`** as a naming and `supported_parameters` reference. Check its terms; use for canonical-ID alignment, keep attribution, respect rate limits.
  3. **Local discovery** (Ollama, LM Studio, etc.).
  4. Optional: LiteLLM's public model price/context JSON if the union is still short of 1000.
- Normalizer: units to pico-USD per token, capability flags to `supportedParameters`, provider mapping to `Provider.kind`.
- **Dedupe / canonicalization** across providers (the hardest data problem): alias table plus `catalog/overrides/*.yaml` for manual fixes. Every merge decision is written to `catalog/report.md`.
- `modelrouter catalog sync | verify | publish`. `verify` pings each configured provider's models list and flags dead entries.
- **Accept:** `catalog:sync` is reproducible and offline-replayable from cached fixtures. `report.md` shows endpoint count, canonical model count, provider count, conflicts, and coverage of `tools` / `vision` / pricing fields. **Gate: at least 1000 endpoints.** I have not verified current source sizes, so the agent must measure and report the real number, and add source 4 if short.

### M3: Adapters (L) *(parallel, three sub-agents, owns `packages/adapters`)*
- **3a OpenAI-compatible passthrough:** header handling, quirks flags, SSE passthrough, usage extraction, error normalization. Covers the bulk of the catalog.
- **3b Anthropic translator:** request (system, messages, tools, images, `cache_control`), response and streaming events to OpenAI chunks, stop-reason mapping, usage including cache tokens.
- **3c Gemini via Google's OpenAI-compatible endpoint:** thin wrapper with quirks. Native translation is Phase 1.5.
- **Accept:** golden fixture tests per adapter (recorded real traffic, secrets scrubbed); streaming tests with split chunks, mid-stream errors, and `[DONE]`; tool-call round trip for 3a and 3b.

### M4: Static router (L) *(parallel; owns `packages/router`; needs M1)*
- Pipeline from section 7, classifier, policy loader (Zod), health store (memory), attempt executor with an injectable `fetch`.
- Virtual models for the three baselines plus `router/cheapest` and `router/fastest`.
- **Accept:** golden-trace tests (fixed catalog fixture plus fixed seed gives a fixed plan); property test: `filter` never returns an endpoint violating a constraint; executor tests for every row of the retry table; streaming first-byte fallback test.

### M5: Gateway app (M) *(owns `packages/gateway`; needs M3 and M4 interfaces)*
- `createApp(deps)` with the routes in 6.1, auth (`AUTH_MODE=none|static|db`, hashed keys), error mapping, request IDs, CORS, keepalive SSE.
- **Accept:** contract tests using the `openai` SDK (chat, streaming, tools, `models`) and `@openrouter/sdk` for `provider` options; mock upstream proves fallback, `allow_fallbacks:false`, `sort`, `order`, `:floor`, `:nitro`, `:free`.

### M6: Storage (M) *(parallel; owns `storage-*`)*
- Drizzle schema and SQL migrations (shared by SQLite and D1): `api_keys`, `request_log`, `generations`.
- `request_log` fields: id, ts, key id, requested model, resolved model, endpoint, attempts[], features, ttfb, total latency, tokens, cost, status, error code, policy name and version, `trace` JSON. **Prompts are not stored unless `LOG_PROMPTS=true`.**
- KV catalog store with the key scheme from 8.1; in-memory and SQLite catalog stores for local.
- **Accept:** one storage contract test suite runs against memory, SQLite, and Miniflare D1/KV.

### M7: Runtimes and deploy (M) *(owns `apps/local`, `apps/worker`)*
- Local server, Worker entry, `wrangler.jsonc`, `catalog:publish`, local runtime auto-discovery, Dockerfile.
- `pnpm test:conformance` against both.
- **Accept:** conformance green on both; offline proof from 8.2; deployed Worker passes a smoke script (`models`, non-stream chat, stream chat, forced fallback); `docs/perf.md` records gateway overhead and Worker CPU time. **Targets to measure, not promises:** p95 added latency under 25 ms locally; non-streaming passthrough CPU within the Free budget.

### M8: Eval harness (M) *(owns `packages/eval`)*
> **Superseded:** build the benchmark engine once, as milestones BM1 to BM6 in `docs/BACKEND_BENCHMARK_PLAN.md`. Skip this milestone. The text below is kept only as the original intent.

- `modelrouter bench --suite <jsonl> --policy router/rules --baselines router/tiny,router/large`.
- Datasets: user-supplied JSONL plus a small author-written smoke set (about 60 items across code, math, reasoning, knowledge, summarization, general). Scoring: exact/regex/numeric match first, optional LLM-judge via a configured judge model.
- Metrics: quality, TTFB, total latency, cost, **estimated** energy (configurable Wh-per-1k-tokens coefficient table by size class, clearly labeled as an estimate), escalation/fallback rate.
- Outputs: per-run JSONL, summary CSV, quality-vs-cost Pareto frontier, **oracle regret** (oracle = cheapest model that meets the quality threshold per query, computed when every query has been run on every tier).
- **Accept:** one command produces the comparison table for Tiny-only vs Large-only vs rule-based on the smoke set.

### M9: Hardening (S)
- Security review against AGENTS.md rules (SSRF, header allowlist, log redaction, key hashing).
- Load test (autocannon or k6), README quickstarts (local and Workers), `docs/decisions/` cleanup.
- **Accept:** a fresh clone reaches a working local gateway in under 10 minutes following the README.

## 10. Definition of done (Phase 1)

1. The official `openai` SDK works against both runtimes by changing only `baseURL` (chat, streaming, tools).
2. Catalog has at least 1000 endpoints, reproducible with `catalog:sync`, with a coverage report.
3. Killing the primary upstream causes automatic fallback; the response reports the serving provider.
4. Variants and provider preferences listed in 6.2 and 6.3 pass conformance tests.
5. The same conformance suite is green on local and Worker.
6. Offline local routing to an Ollama model works.
7. Benchmark report compares the three baselines.
8. Every logged request contains the features and decision trace Phase 2 needs.

## 11. Risks and honest caveats

- **1000+ catalog entries does not mean 1000+ working models.** Only providers with a configured key (or local runtimes) are routable. Show this clearly in `/models?available=true` and the catalog report.
- **Canonical dedupe is the hardest data problem.** The same model appears under different names per provider. Expect to maintain override files.
- **Prices go stale.** Treat catalog pricing as an estimate, carry `fetchedAt`, and prefer provider-reported usage when computing cost.
- **No fallback after the first content chunk** of a stream. This is inherent, not a bug.
- **Workers Free plan is tight** for translation plus logging. Paid is the realistic target.
- **Licensing and terms:** check models.dev's license and OpenRouter's terms before committing snapshots derived from them. Compatibility is built from public docs and observable public behavior only.
- **Health state is best-effort on Workers** until Durable Objects arrive.
- **Local mode must stay Cloudflare-free.** The portable-core lint rule is what protects this. Do not weaken it.

## 12. Hooks for later phases (record now, use later)

- Phase 2 (learned router): `request_log.features` and `trace`, the `Router` interface, the eval harness, and per-tier runs for oracle labels.
- Phase 3 (edge-cloud, bandits): `stats` on endpoints (latency and throughput probes), `Clock`/`Rng` ports (replayable simulations), cost fields per request.
- Phase 4 (RouterLM): the logged dataset plus `docs/openrouter-compat-matrix.md` conventions for prompt/label export.
