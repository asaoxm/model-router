# OpenRouter compatibility matrix

Source of truth for Phase 1 conformance. Where this file disagrees with anyone's
memory of the API, this file wins.

Retrieved **2026-10-30**:

- Documentation dump: <https://openrouter.ai/docs/llms-full.txt> — HTTP 200,
  4,771,602 bytes, 107,802 lines. Quoted section links are the `Source:` lines
  inside that dump.
- Public model list: `GET https://openrouter.ai/api/v1/models` — HTTP 200,
  456 entries, 810,081 bytes.

"Observed" means a live public response, not documentation. No authenticated
endpoint was called; anything that needs inference traffic is marked
`not probed`. Private or authenticated endpoints are never used for compatibility
work.

Status vocabulary:

| Status | Meaning |
| --- | --- |
| `match` | Implemented and tested against the documented behavior. |
| `partial` | Implemented with a narrower input set; the narrower set is listed. |
| `deviation` | Deliberately different; reason recorded in `docs/decisions/`. |
| `not implemented` | Rejected with a typed error, never silently ignored. |
| `n/a` | Not in scope for Phase 1. |

Test ids are stable names used by `vitest` `describe`/`it` titles, so
`npm run test -- -t T-EXEC-04` runs one row.

---

## 1. `model` and model-ID grammar

| Field / behavior | Documented | Observed | Status | Test id |
| --- | --- | --- | --- | --- |
| Grammar `author/slug` | "Send the model ID exactly as the user wrote it" (`/docs/guides/routing/model-variants/overview`) | 456 ids, all `author/slug` with optional `:variant` | `match` | T-REF-01 |
| At most one catalog variant | "A model ID carries at most one catalog variant and any number of routing variants" | none of the listed ids carry two | `match` | T-REF-02 |
| Last sorting variant wins | "When more than one sorting variant is present (`:nitro`, `:floor`, `:exacto`), the last one in the ID determines the sort" | not observable without traffic | `match` | T-REF-03 |
| Unknown suffix | "Only the suffixes listed on this page are variants. Do not rely on any other suffix." | — | `match` (400) | T-REF-04 |
| Whitespace / empty id | Not documented | — | `match` (400) | T-REF-05 |
| Case sensitivity | Not documented (slugs are lower-case) | all ids lower-case | `match` (ids preserved verbatim, alias lookup is case-insensitive) | T-REF-06 |

## 2. Variants

Catalog variants are separate `GET /api/v1/models` entries. Routing variants are
accepted on every id and never listed.

| Suffix | Kind | Documented status | Observed count in catalog | Status | Test id |
| --- | --- | --- | --- | --- | --- |
| `:free` | catalog | Active; own rate limits and endpoints; can have a shorter context than the base | 16 | `match` (404 when the entry is absent) | T-VAR-01 |
| `:batch` | catalog | Active; batch-priced entry; the Batch API takes the base slug and resolves it | 71 | `match` (404 when absent; no Batch API) | T-VAR-02 |
| `:thinking` | catalog | **Deprecated**, being removed; use the `reasoning` parameter | 0 | `match` (404 when absent; passes through when a catalog entry exists) | T-VAR-03 |
| `:extended` | catalog | **Deprecated**; "No model currently offers it" | 0 | `match` (404) | T-VAR-04 |
| `:nitro` | routing | Active; throughput sort, admits priority tier endpoints | 0 (by design) | `partial` — sort only; service tiers are `not implemented` | T-VAR-05 |
| `:floor` | routing | Active; price sort, admits flex tier endpoints | 0 | `partial` — sort only | T-VAR-06 |
| `:exacto` | routing | **Active**; quality-first provider sort tuned for tool-calling | 0 | `partial` — sorts by measured error rate, not by OpenRouter's quality signals | T-VAR-07 |
| `:online` | routing | **Deprecated**; use the `openrouter:web_search` server tool | 0 | `not implemented` (400 with a pointer to the replacement) | T-VAR-08 |

> Specification conflict: the Phase 1 plan says to reject `:online` **and**
> `:exacto`. The matrix wins: `:exacto` is active and must be accepted.

Resolving a suffixed id to a catalog entry: keep the catalog variant, drop every
routing variant. `a/b:free:nitro` → `a/b:free`, `a/b:nitro` → `a/b`. Do **not**
strip `:free`, which would resolve to the paid entry with different pricing and
context. Sending a catalog suffix that has no entry is a 404, never a fallback to
the base id (`T-VAR-09`).

## 3. Request body

| Field | Documented | Observed | Status | Test id |
| --- | --- | --- | --- | --- |
| `model` | Required unless `models` is set | — | `match` | T-REQ-01 |
| `models` | Ordered fallback list; also usable as the primary list | — | `match` | T-REQ-02 |
| `route` | `'fallback'` only; explicit form of the `models` fallback behavior | — | `match` (accepted; no other value is valid) | T-REQ-03 |
| `provider.order` | Provider slugs to try in order | — | `match` (disables load balancing) | T-PREF-01 |
| `provider.only` / `provider.ignore` | Allow list / skip list | — | `match` | T-PREF-02 |
| `provider.allow_fallbacks` | Default `true` | — | `match` | T-PREF-03 |
| `provider.require_parameters` | "Only use providers that support all parameters in your request" | — | `match` — checks every forwarded parameter, not just `tools` | T-PREF-04 |
| `provider.data_collection` | `"allow"` (default) or `"deny"`; deny excludes providers that may store data | — | `match` | T-PREF-05 |
| `provider.zdr` | Restrict to Zero Data Retention endpoints | — | `match` | T-PREF-06 |
| `provider.quantizations` | e.g. `["int4","int8"]` | — | `match` (unknown quantization is not a match) | T-PREF-07 |
| `provider.max_price` | Object `{prompt, completion}` in USD per 1M tokens; when no endpoint fits, the request fails | — | `match` (400, never silently over budget) | T-PREF-08 |
| `provider.sort` | `"price" \| "throughput" \| "latency"`, or `{by, partition}` | — | `match` | T-PREF-09 |
| `provider.sort.partition` | `"model"` (default) groups endpoints per model; `"none"` sorts across all models | — | `match` | T-PREF-10 |
| `provider.preferred_min_throughput` / `preferred_max_latency` | Soft preference, never blocks a request | — | `partial` — number form deprioritizes misses; percentile objects are `not implemented` (400) | T-PREF-11 |
| `provider.enforce_distillable_text` | Restrict to models that allow text distillation | — | `not implemented` (400; the catalog has no distillation field) | T-PREF-12 |
| `service_tier` / `speed` | `default \| flex \| priority \| fast \| ultrafast`; changes price and eligibility | — | `not implemented` (400; accepting and ignoring it would bill a different tier than requested) | T-TIER-01 |
| `stream` | SSE delivery | — | `match` | T-STREAM-01 |
| `max_tokens` | Range `[1, context_length)` | — | `match` | T-REQ-04 |
| `max_completion_tokens` | Per-provider spelling | Present in `supported_parameters` on the public list | `partial` — mapped per provider quirk | T-REQ-05 |
| `temperature`, `top_p`, `top_k`, `stop`, `seed` | Passed through | — | `match` (allowlist) | T-REQ-06 |
| `tools`, `tool_choice`, `parallel_tool_calls` | Passed through / translated by the adapter | `parallel_tool_calls` in `supported_parameters` | `match` | T-REQ-07 |
| `response_format`, `structured_outputs` | Structured output | Both appear in `supported_parameters` | `match` (`response_format`; `structured_outputs` is a capability flag) | T-REQ-08 |
| `reasoning`, `reasoning_effort`, `include_reasoning` | Reasoning controls | In `supported_parameters` | `partial` — forwarded only; no reasoning-token accounting | T-REQ-09 |
| `user` | Stable end-user identifier | — | `partial` — forwarded as `user` only when the provider supports it; never logged | T-REQ-10 |
| Unknown top-level field | Not documented | — | `deviation` — 400 `invalid_request_error` instead of silently dropping it (typo protection) | T-REQ-11 |
| `x-router-task` header | Our extension (not OpenRouter) | — | `match` | T-CLS-05 |

## 4. Routing behavior

| Behavior | Documented | Status | Test id |
| --- | --- | --- | --- |
| Default routing balances price against throughput, TTFT, reliability, 429s and quality, sampled per request from a competitive-edge share | `/docs/guides/providers/traffic-routing` | `deviation` — we sample without replacement from a softmax over blended price with a reliability penalty and a seeded RNG. Same observable shape (weighted, per-request, seeded), simpler formula. Recorded in `docs/decisions/0003-static-router-execution.md` | T-ORD-01 |
| `sort` or `order` bypasses load balancing | "Default routing ... is bypassed when you set `sort` ... or use the `:floor` or `:nitro` shortcuts" | `match` — no RNG is consulted on that path | T-ORD-02 |
| One routing attempt per endpoint, then the next endpoint | "If it fails, the retry is picked the same way from the endpoints that are left" | `match` | T-ORD-03 |
| Endpoint not repeated within a plan | implied | `match` | T-ORD-04 |
| Chain capped | Not documented (OpenRouter is unbounded) | `deviation` — `maxAttempts` (default 4, configurable) | T-CHAIN-01 |
| An endpoint with no stats never wins a latency/throughput sort | Not documented | `deviation` (safer) | T-ORD-05 |
| Circuit breaker skips endpoints in cooldown | Not documented publicly | `deviation` (safer) | T-ORD-06 |
| `models[]` order is preserved; fallback only after the earlier model's endpoints are exhausted | `/docs/guides/routing/model-fallbacks` | `match` | T-CHAIN-02 |
| Fallback on any error, including context-length and moderation | "any error can trigger the use of a fallback" | `partial` — our 4xx client errors stop immediately (see §6) | T-EXEC-12 |

## 5. Response shape

| Field | Documented | Status | Test id |
| --- | --- | --- | --- |
| `id`, `object`, `created`, `model`, `choices[]`, `usage` | OpenAI-compatible | `match` | T-RESP-01 |
| `model` reports the model actually served | "Requests are priced using the model that was ultimately used, which will be returned in the `model` attribute" | `match` | T-RESP-02 |
| `provider` | Reported by OpenRouter | `match` (added as an extra field, ignored by OpenAI SDKs) | T-RESP-03 |
| `X-Generation-Id` response header | "returned ... for all endpoints" | `match` — the request id is returned and `/api/v1/generation?id=` resolves it | T-RESP-04 |
| `usage` including cached tokens | Provider-reported usage wins | `partial` — passthrough of `prompt_tokens_details.cached_tokens` when the provider sends it | T-RESP-05 |
| Mid-stream error chunk | `{error:{code,message,metadata:{error_type}}, choices:[{finish_reason:"error"}]}` | `match` | T-STREAM-04 |

## 6. Errors

Documented envelope (`/docs/api_reference/errors-and-debugging`):

```ts
type ErrorResponse = { error: { code: number; message: string; metadata?: Record<string, unknown> } };
```

OpenRouter returns the same status in the body's `error.code`. This gateway keeps
its existing OpenAI-style envelope (`{error:{message,code,type,param}}`), which the
`openai` SDK parses; the HTTP status always matches. That is a `deviation` on the
body shape (T-ERR-01) and is deliberate: the OpenAI SDK is the acceptance client.

| Status | Documented meaning | Our mapping | Test id |
| --- | --- | --- | --- |
| 400 | Bad request | Client error, no failover | T-EXEC-12 |
| 401 | Invalid credentials | Skip that provider for the request, log loudly | T-EXEC-09 |
| 402 | Insufficient credits | Skip that provider for the request | T-EXEC-10 |
| 403 | Forbidden / guardrail / moderation | `deviation` — skip that provider and log loudly (spec) rather than returning immediately. Account-level moderation is `not implemented` | T-EXEC-11 |
| 408 | Request timed out | Retry next attempt | T-EXEC-03 |
| 429 | Rate limited | Retry next attempt with an endpoint cooldown from `Retry-After` | T-EXEC-04 |
| 502 | Model down / invalid upstream response | Retry; when every attempt fails, we return 502 with `metadata.attempts` | T-EXEC-19 |
| 503 | No provider meets the routing requirements | 503 with the filter reasons | T-ERR-02 |
| `Retry-After` | Sent on 429/503 | `match` — honoured and echoed | T-EXEC-04 |

## 7. Headers

| Header | Direction | Documented | Status | Test id |
| --- | --- | --- | --- | --- |
| `Authorization: Bearer` | inbound, upstream | API key auth | `match` (inbound verified, upstream injected from env) | T-HDR-01 |
| `HTTP-Referer`, `X-OpenRouter-Title` | inbound, upstream | App attribution | `n/a` (we are not OpenRouter; allowed through the allowlist for catalog providers that use them) | T-HDR-02 |
| `X-Generation-Id` | outbound | Generation id | `match` — set on JSON and streaming responses, resolved by `/api/v1/generation?id=` | T-RESP-04 |
| Everything else inbound | — | — | Allowlist only: `content-type`, `accept`, `openai-beta`, provider attribution headers. Cookies, `host`, `x-forwarded-*` and our own auth headers are never forwarded | T-HDR-03 |

## 8. Endpoints

| Route | Documented | Status | Test id |
| --- | --- | --- | --- |
| `POST /api/v1/chat/completions` | Yes | `match` | T-CONF-01 |
| `GET /api/v1/models` | Yes | `partial` — `id`, `canonical_slug`, `name`, `created`, `context_length`, `architecture`, `pricing`, `top_provider`, `supported_parameters` | T-CONF-02 |
| `GET /api/v1/model/{author}/{slug}` | Yes; 404 when absent, routing variants resolve to the base entry | `match` | T-MODEL-01 |
| `GET /api/v1/models/{author}/{slug}/endpoints` | Yes; 200 with `endpoints: []` when the catalog entry is absent | `match` | T-MODEL-02 |
| `POST /api/v1/messages` (Anthropic skin) | Yes | `n/a` for this milestone | — |
| `GET /api/v1/generation` | Yes | `match` — served from the local request log; 404 for an unknown id, 400 without `id` | T-GEN-01 |

## 9. Deliberate deviations (all recorded in decisions)

1. Error envelope is OpenAI-shaped, not `{error:{code,message,metadata}}`.
2. Default routing uses a documented seeded softmax instead of the published
   competitive-edge share model.
3. Chain length is capped (`maxAttempts`), unlike OpenRouter.
4. 403 from an upstream provider is treated as a provider problem, not a
   moderation refusal.
5. Client-caused 4xx does not trigger a model fallback.
6. `service_tier`, `enforce_distillable_text` and percentile performance
   preferences are rejected rather than ignored, so cost and behavior never
   change silently.
