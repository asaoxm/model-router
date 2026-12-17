# 0019 — Which partial compatibility rows to close

- Status: accepted
- Date: 2026-11-28

## Context

`docs/openrouter-compat-matrix.md` marks ten request/response behaviors `partial`
and several others `not implemented`. "Partial" is only useful if someone decides
whether the narrower behavior is a deliberate stopping point or a backlog item.
This audit checked each partial row against the code and the catalog data, and
weighed the cost of closure against what a gateway user can observe.

Rule from `AGENTS.md`: compatibility work is **public-API-only**. Anything that
needs OpenRouter's private scoring data or authenticated probes is not closable,
regardless of effort.

## Decision

### Closed in this pass

**`X-Generation-Id` (T-RESP-04).** The matrix marked this `match` in §5 and
`partial` in §7, and the code sent neither: chat responses set only
`x-modelrouter-provider`, while `/api/v1/generation?id=` resolved ids that
clients never received. The header is now set to the request-log id on both the
JSON and streaming responses (the id the generation route already resolves), and
`server/gateway/chat.test.ts` asserts it. The §7 row is now `match`.

### Kept partial, with reasons

| Row | Why it stays partial |
| --- | --- |
| `:nitro`, `:floor` admit service tiers (T-VAR-05/06) | The catalog has no priority/flex tier metadata or tier prices, so admitting those endpoints would change eligibility and billing on made-up data. `service_tier` is already a typed 400 for the same reason. Closing needs catalog-sync data plus tier-aware pricing, not router code. |
| `:exacto` sorts by measured error rate (T-VAR-07) | OpenRouter's quality signals are not public. Our EWMA error rate is a documented, testable proxy. Closing would require private data, which the project rule forbids. |
| Percentile performance preferences (T-PREF-11) | Preferences accept a number; percentile objects are a typed 400. Honouring `p50`/`p90` needs percentile histograms per endpoint; the stats store keeps EWMAs. That is a stats-store project for a soft preference, and mapping a percentile onto an EWMA would be quietly wrong. |
| `max_completion_tokens` per-provider spelling (T-REQ-05) | Handled through `provider.quirks.maxTokensField`. The narrower set is "providers whose catalog record declares the quirk"; adding a guess for undeclared providers risks a 400 from them. Keep, and extend quirks in catalog-sync when a real provider needs it. |
| Reasoning-token accounting (T-REQ-09) | The field is forwarded and OpenAI-compatible bodies pass through, but usage is not normalized into reasoning tokens and cost ignores them. Closing means extending usage normalization and `costPico`; low user impact until reasoning models are priced per reasoning token in the catalog. |
| `user` only when supported (T-REQ-10) | Forwarding a parameter a provider rejects would break otherwise-valid requests. The conservative behavior is the compatible one. |
| Cached-token usage (T-RESP-05) | OpenAI-compatible responses pass `prompt_tokens_details` through untouched; the Anthropic translator rebuilds usage and drops cache fields. More importantly, `costPico` never applies cache-read/cache-write prices even though the catalog carries them, so exposing more tokens would not make billing right. Close after cache-aware costing, not before. |
| Fallback on client 4xx (T-EXEC-12) | Deliberate deviation: retrying a malformed request across models spends money and hides the client's bug. Recorded in decision 0003 and §9 of the matrix; not a gap. |
| `GET /api/v1/models` subset (T-CONF-02) | The gateway already returns the documented core fields. The missing ones (`description`, `hugging_face_id`, tokenizer, knowledge cutoff, per-request limits) do not exist in the normalized catalog. Closing starts in `catalog:sync` and the schema, not in the route. |

### Not implemented rows, for completeness

`service_tier`/`speed`, `enforce_distillable_text`, and `:online` stay typed
400s. Two of them are blocked on the same missing catalog data; `:online` points
at `openrouter:web_search`, which is out of scope. None should become silent
no-ops: that would change cost or behavior without saying so.

## Consequences

- Only one row closed now, because it was a real defect mislabeled as matching.
  The others are either blocked on catalog data, need a larger subsystem
  (percentile stats, cache-aware costing), or are deliberate deviations.
- The matrix and this record now agree on which narrower behaviors are choices
  rather than unfinished work. When catalog-sync gains tier, cache-price, or
  percentile data, the corresponding rows should be revisited in this order:
  cached tokens + costing, then percentile preferences, then service tiers.
- No public or private OpenRouter endpoint was called to make these decisions;
  evidence is this repo's code and the already-recorded 2026-10-30 matrix.
