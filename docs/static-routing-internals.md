# Static routing internals

This is the code-level companion to [Static routing](static-routing.md). It maps the implementation in `server/router/` so a future policy or code change can be traced from input to upstream execution.

## Design boundary

```text
RouteRequest + RouteContext
       |
       v
planRoute()                    pure and deterministic
       |
       +--> RoutingPlan { attempts, trace, ... }
       |
       v
executePlan()                  effectful fetches, retries, streams, stats
```

- `server/router/plan.ts` orchestrates the plan and exports the stable `Router` interface.
- `server/router/stages.ts` contains pure parse, expand, resolve, filter, order, and chain functions.
- `server/router/executor.ts` is the only router module that calls upstream providers.
- `server/router/policy.ts` validates `routing.config.yaml` and supplies the defaults.
- `server/router/model-ref.ts` parses canonical model IDs and variants.
- `server/router/gates.ts` contains reusable lifecycle, capability, context, and diversity gates.

`RouteContext` receives catalog, policy, provider availability, health, endpoint statistics, research index, optional ranker, local-runtime discovery, seed, and clock as explicit data. The core does not read environment variables, files, or network state during planning.

## Contracts

`RouteRequest` is the normalized request entering the planner. Its most important fields are:

| Field | Planning purpose |
| --- | --- |
| `model` | Primary canonical or virtual model reference |
| `models` plus `route: "fallback"` | Caller-provided fallback alternatives |
| `messages` | Classification, token estimate, and context fitting |
| `provider` | Provider preference and hard constraints |
| `max_tokens` | Completion reservation for context and cost calculations |
| `hasTools`, `hasJsonSchema`, `hasImages` | Capability requirements |
| `inputModalities` | Text, image, audio, video, or PDF constraints |
| `requestedParameters` | Parameter support check |
| `taskOverride` | The normalized `x-router-task` override |

`planRoute()` returns a `RoutingPlan` with `RouteAttempt[]` and a `DecisionTrace`. Each attempt names the canonical model, the endpoint, provider, upstream model ID, and why that attempt appears at its position. The trace records classifier features, availability, expansion, rejection reasons, order notes, and the selected chain. It is the data behind the console explanation and `route --explain`.

## 1. Parse

Source: `parseRequest()` in `server/router/stages.ts`.

1. Parse `model` and `models[]` using `parseModelRef()`.
2. Reject unsupported `route` values. Only `fallback` is accepted.
3. Call the deterministic classifier.
4. Apply request provider preferences and policy defaults.
5. Resolve sort precedence: explicit `provider.sort`, then model-reference variant, then virtual-model or policy sort.

The grammar is implemented in `server/router/model-ref.ts`. The usual form is `author/slug[:variant]`. Catalog variants include `free`, `extended`, `thinking`, and `batch`. Routing variants map to ordering behavior: `:nitro` means throughput, `:floor` means price, and the last routing variant wins. A catalog variant must exist in the catalog. It is never invented as a fallback.

### Deterministic classifier

`classify()` combines message text and derives prompt tokens, user turns, code-fence count, math-symbol ratio, declared tools, JSON schema, and image input. Keyword scores select one task type:

```text
code | math | reasoning | knowledge | summarization | general
```

Weak signals and greetings become `general`. The confidence is the gap between the top and second keyword score, capped at 0.95. An override changes final task type, but the other computed features remain visible in the trace.

`assessRequest()` in `server/router/assess.ts` is adjacent product logic. It classifies simple, moderate, or complex work, detects structured output and media, and advises whether research, planning, or decomposition is useful. It is advisory only. It does not browse or inspect attachment contents.

## 2. Expand

Source: `expandModels()` and `expandChain()` in `server/router/stages.ts`.

Expansion turns a model reference into candidate canonical IDs. It combines literal IDs and aliases, `models[]`, named tiers, virtual models, ordered policy rules, virtual fallback chains, and rule requirements.

Policy rules are first-match-wins. The default policy is:

1. Vision input selects large candidates that support image input.
2. A short general or knowledge request without tools selects tiny, then medium.
3. Code selects medium, then large.
4. Math or reasoning selects large.

Tier selectors can explicitly list IDs or select by size class, minimum context, required catalog features, full catalog eligibility, and a limit. Broad selections are capped by `TIER_MODEL_LIMIT` before endpoint resolution so planning remains predictable.

## 3. Resolve

Source: `resolveModels()` in `server/router/stages.ts` and `CatalogIndex`.

Each canonical model ID becomes provider-specific endpoint candidates. An endpoint is the actual unit of execution because two providers can expose the same model with different price, context window, quantization, parameter support, status, or modalities. Missing IDs are retained in the trace. The planner does not substitute a similar name.

## 4. Filter

Source: `filterEndpoints()` and `rejectionReason()` in `server/router/stages.ts`. Shared gates are in `server/router/gates.ts`.

Filtering is a hard feasibility boundary. A candidate remains only when every relevant condition passes:

| Gate | Implementation reason |
| --- | --- |
| Availability | Cloud providers need configured keys. Local providers must answer discovery. `assumeAvailable` is only for plan previews. |
| Status | Removes unavailable provider or endpoint offers. |
| Provider policy | Enforces `only`, `ignore`, `allow_fallbacks`, `require_parameters`, `data_collection`, `zdr`, `quantizations`, and `max_price`. |
| Capability | Requires requested modalities, tools, structured output, and parameters. |
| Context | Reserves estimated input and requested completion within endpoint context. |
| Health | Respects open circuits and cooldown state. |
| Optional strict gates | Can exclude deprecated models, stale research facts, or insufficient evidence. |

The filter returns `kept`, detailed rejections, aggregate rejection count, and stale fact count. Individual rows are bounded by `TRACE_FILTER_LIMIT`, preventing a full catalog from making the trace unbounded. A later ranker cannot re-add a rejected candidate.

The portable token estimator is deliberately conservative. It is not a provider tokenizer. Reserving completion tokens reduces the chance of routing a request to a context window that the provider will reject.

## 5. Order

Source: `orderCandidates()` in `server/router/stages.ts`, `server/router/order.ts`, and `server/router/smart.ts`.

Ordering only sees eligible candidates.

### Standard sort behavior

- `price` compares normalized pico-USD token prices.
- `throughput` and `latency` use fresh endpoint observations when enough data exists.
- Explicit provider `order` is honored before generic ordering.
- Without explicit sort or provider order, healthy endpoints use seedable price-weighted balancing.

The seed makes output repeatable for the same request, context, catalog, and policy. Missing performance measurements do not become guessed values. They rank after known observations when performance sorting is requested. `allow_fallbacks: false` limits the final chain to one item, but it does not weaken filtering.

### Learned and utility ordering

The optional learned path calls `rankModels()` after filtering. It builds prompt and catalog feature vectors, then invokes the supplied `RouterRanker`. When no eligible candidate has sufficient evidence, the implementation explicitly falls back to static ordering instead of inventing scores.

`server/router/utility.ts` provides cheapest, balanced, and quality utility presets. It calculates a lower-bound affinity rather than directly trusting raw success rates, and supports Pareto pruning. The policy default remains `strategy: static`.

### Smart Top-3 ordering

`rankSmartCandidates()` also starts after the same hard gates. It scores request complexity against size class, category evidence, lifecycle, reasoning support, estimated cost, modality compatibility, provider priority, and fresh endpoint reliability.

Evidence preference is direct category affinity, then measured research-index profile, then a recorded code observation, then catalog capacity and cost. The returned Top 3 has at most one option per canonical research identity. Every recommendation labels its reason as `benchmark` or `catalog`. If comparable evidence is missing, it states that rather than claiming benchmark proof.

## 6. Chain

Source: `chainAttempts()` in `server/router/stages.ts` and `diversifyChain()` in `server/router/gates.ts`.

The ordered candidates become a bounded fallback chain. The default maximum is four. The chain prefers family diversity where possible, reducing the chance that one family or provider failure consumes every attempt. The first attempt has a direct reason. Later attempts include a fallback reason that identifies the preceding model.

This chain is the executor contract. The executor does not rerun classification, filtering, or ranking.

## 7. Execute

Source: `executePlan()` in `server/router/executor.ts`.

Execution applies a per-attempt timeout and total deadline, forwards only allowlisted headers, translates adapters, and updates passive endpoint statistics after outcome. Retry classification is explicit:

| Upstream outcome | Executor result |
| --- | --- |
| Network failure, timeout, 408, 429, 5xx | Try the next planned attempt and respect `Retry-After` where available |
| 401, 402, 403 | Skip that provider and emit a loud attempt event |
| Other client-caused 4xx | Map to an OpenAI-style client error without treating it as fallback failure |
| Successful non-stream response | Translate, return usage, and update endpoint statistics |
| Stream before first real data chunk | Safe to try the next attempt |
| Stream after real data begins | Cannot change upstream. Emit an in-stream error chunk if needed |
| All attempts fail | Return OpenAI-style 502 metadata listing every attempt |

SSE comment keepalives do not count as real data. This allows failover when a connection opens but has not actually started an answer.

## Policy loading and safe changes

Source: `server/router/policy.ts`.

`loadPolicy()` parses YAML, merges a partial file over `defaultPolicy()`, then validates the result with Zod. Objects merge recursively. Arrays replace rather than append, which prevents a policy override from silently duplicating rules.

Use this change order:

1. Change `routing.config.yaml` when the behavior is policy, not a new capability.
2. Keep rules narrow because first matching rule wins.
3. Run `route --explain` with a fixed request and seed.
4. Add or update golden-trace and table-driven tests for intended behavior.
5. Run `pnpm verify` before treating the change as complete.

## Debugging an unexpected route

Explain mode performs the same planning without an upstream request:

```powershell
$request = @{
  model = 'router/smart'
  messages = @(@{ role = 'user'; content = 'Review this TypeScript API design and return valid JSON.' })
  hasJsonSchema = $true
} | ConvertTo-Json -Depth 6 -Compress

pnpm route -- --explain $request --assume-available --no-local --json
```

Read the JSON in this order:

1. `features` verifies what the classifier saw.
2. `expansion` verifies virtual model, tier, and rule selection.
3. `rejected` identifies every hard-gated endpoint.
4. Ordering notes explain the remaining candidate order.
5. `attempts` is exactly what the executor would use.

If a cloud option appears only in best overall, its key is not configured. If a local option is absent, check local runtime discovery. Do not bypass a rejection with a ranking preference. Fix the capability, context, provider policy, or availability condition that caused it.
