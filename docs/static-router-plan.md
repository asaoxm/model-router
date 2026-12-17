# Static router: audit and implementation plan

Date: 2026-10-30
Status: implemented (2026-11-23). The audit below is kept as the historical
baseline; the gaps it lists were closed incrementally, and this session closed
the last three: model-ref parity (`:batch`, active `:exacto`, deprecated
`:online`), the OpenRouter model/endpoint routes, and `/api/v1/generation`.
`npm run routing:init` now writes the default `routing.config.yaml`.

Companion: [`docs/openrouter-compat-matrix.md`](./openrouter-compat-matrix.md),
fetched today from `https://openrouter.ai/docs/llms-full.txt` (4.77 MB,
107,802 lines) and the live public `GET /api/v1/models` (456 entries).

---

## 1. Audit

### 1.1 Repo reality vs `AGENTS.md`

| `AGENTS.md` says | Repo actually is | Consequence |
| --- | --- | --- |
| pnpm workspaces, `packages/*`, `apps/*` | Single Next.js 16 app, npm lockfile, code in `server/` and `src/` | No `pnpm verify`, no `packages/router`. I will use `npm run verify`, keep modules under `server/`, and record the layout divergence in a decision (already recorded as 0002). Creating a fake monorepo now would move every existing file for no functional gain. |
| `env` passed in as arguments/ports | `server/runtime.ts` is the only `process.env`/`fs` module; a lint rule enforces it | Keep. New executor takes credentials and `fetch` as ports. |

### 1.2 What existed at audit time (before this milestone)

| Area | State | Notes |
| --- | --- | --- |
| Core | `errors.ts` (typed `GatewayError`, OpenAI envelope), `money.ts` (integer pico-USD), `rng.ts` (Mulberry32, `hashString`, canonical JSON), `clock.ts` | Solid. Money is unused by routing; cost is not computed on the request path yet. |
| Catalog | `schema.ts` (Zod snapshot), `index.ts` (read-only index, aliases, `selectModels`), `load.ts`, `catalog/snapshot.json` (1,711 models / 7,310 endpoints) | No per-endpoint `avgLatency`/`throughput` fields; stats live in a separate store. |
| Model refs | `model-ref.ts`: catalog variants `free\|extended\|thinking`, routing `nitro\|floor`, rejects `online\|exacto` | **Gap:** missing `:batch` (71 live catalog entries), missing active `:exacto`, `:online` should be a deprecated 400 with a pointer, not "not implemented yet". |
| Router | `pipeline.ts` — one 300-line function doing parse → expand → resolve → filter → order → chain; `policy.ts` (Zod YAML); `classify.ts` (deterministic features); `health.ts` (`CircuitBreaker` class); `stats.ts` (EWMA store) | **Gaps:** stages are not separately testable; default ordering is `0.75*price + 0.35*rng` (not a real weighted sample); `require_parameters` only checks `tools`/`response_format`; no `sort.partition`; no `preferred_*`; `route` field unvalidated; context estimate ignores the 4-char margin rationale; `HealthSnapshot` is a `Map` with no port for persistence. |
| Executor | **Missing** | `server/runtime.ts` has `unavailableExecutor`. No `fetch` anywhere in `server/router`. |
| Adapters | **Missing** | No `server/adapters`. The catalog carries `kind: openai-compatible \| anthropic \| google-openai \| local` and per-provider `quirks`, but nothing consumes them. |
| Gateway | `app.ts` (admin, health, bench, catalog API), `catalog-api.ts` (`/api/v1/models`, `/admin/api/routing/explain`), `src/app/api/v1/[[...path]]/route.ts` | **Gaps:** `POST /api/v1/chat/completions` does not exist; `/api/v1/model/{id}` and `/endpoints` do not exist; `explain` computes `createdAt: Date.now()` (impure) and takes no `x-router-task`; request log `trace` is always `null` because nothing executes. |
| Storage | `MemoryAdminStore` (settings, keys, policy versions, request log, hourly rollups), `MemoryBenchStore`, `MemoryEndpointStatsStore` | No persistence; acceptable for this milestone. `recordRequest` already stores `trace: RoutingTrace`. |
| CLI | **Missing** | No `apps/cli`, no `modelrouter` binary, no `routing.config.yaml` in the repo (only `defaultPolicy()` in code). |
| Research data | `docs/research/plan.md` only | **`catalog/research/models.jsonl` does not exist.** Item F is therefore gated: `routing init` must fail with a clear message, and the generator must be fixture-tested. |
| Tests | 208 passing at audit time (427 today); `pipeline.test.ts` covered refs, ordering, filters, virtual models, policy YAML | No golden trace, no property test, no executor/streaming test, no conformance suite then; see 2.7 for what landed. |
| Deps | No `openai` SDK, no `eventsource-parser` | Acceptance asks for the `openai` SDK, so it becomes a devDependency. SSE parsing stays hand-written (Web-standard only). |

### 1.3 Gaps this milestone must close

1. `:batch` catalog variant, active `:exacto`, deprecated `:online` message.
2. Stage-per-function router with a stable `plan()` interface and golden traces.
3. `require_parameters` over the real forwarded parameter set; `sort.partition`.
4. Deterministic weighted default ordering without `Math.random`.
5. Adapters (OpenAI-compatible, Anthropic, Google OpenAI-compatible).
6. Executor: retry classification, per-attempt timeout, total deadline,
   circuit breaker behind a port, streaming first-real-chunk failover.
7. `POST /api/v1/chat/completions` + `/api/v1/model/{id}` + `/endpoints`.
8. Decision trace persisted on the request log.
9. `modelrouter route --explain` and `modelrouter routing init`.
10. Tests: golden trace, filter property, 20-row retry table, streaming
    fallback, variant table, policy-init snapshots, SDK conformance.

---

## 2. Design

### 2.1 Stable interface (unchanged for Phase 2)

```ts
// server/router/plan.ts
export interface Router {
  plan(request: RouteRequest, ctx: RouteContext): RoutingPlan;   // pure, sync
}
export interface RoutingPlan { attempts: Attempt[]; trace: DecisionTrace; }
```

`planRoute` keeps its name and export; `Router` is the type a learned router will
implement later. `execute` is a separate module and never called from `plan`.

### 2.2 Files

```
server/core/sse.ts                     SSE frame scan, comment/keepalive detection, encoder
server/adapters/types.ts               Adapter: buildRequest | translateResponse | streamEvents
server/adapters/openai-compatible.ts   passthrough + quirks (max_tokens field, no-stream-usage)
server/adapters/anthropic.ts           request/response/SSE translation (text, tools, usage, stop)
server/adapters/google.ts              Google OpenAI-compatible endpoint + quirks
server/adapters/index.ts               pickAdapter(provider)
server/router/stages.ts                parse, expand, resolve, filter, order, chain (pure)
server/router/plan.ts                  composes stages -> RoutingPlan (the Router impl)
server/router/pipeline.ts              re-export shim so existing imports keep working
server/router/executor.ts              attempts, retry table, deadlines, streaming handoff
server/router/health-store.ts          HealthStore port + in-memory adapter
server/gateway/chat.ts                 POST /api/v1/chat/completions
server/gateway/model-api.ts            GET /api/v1/model/{author}/{slug}[/endpoints]
server/cli/explain.ts                  route --explain
server/cli/routing-init.ts             routing init (styles, evidence text, diff)
server/cli/diff.ts                     LCS line diff (deterministic, tested)
scripts/cli.ts                         thin arg parser -> server/cli/*
scripts/conformance.ts                 openai SDK against node + wrangler dev
```

`server/router/pipeline.ts` becomes a re-export so `catalog-api.ts` and the tests
keep compiling; the real composition moves to `plan.ts`.

### 2.3 Pipeline stages

| Stage | Signature (pure) | Rules |
| --- | --- | --- |
| `parse` | `parseRefs(request) -> ParsedModelRef[]` | grammar from the matrix; `:batch`; `:exacto` → `quality`; `:online` → 400; one catalog variant max; last sorting variant wins. |
| `expand` | `expandModels(refs, policy, features) -> {models, rulesApplied, notes}` | virtual models, tier selectors, `models[]` appended in order, `route: "fallback"` accepted. |
| `resolve` | `resolveModels(ids, catalog) -> ResolvedModel[]` | canonical id + endpoints; unknown → 404; catalog variant absent → 404. |
| `filter` | `filterEndpoints(candidates, constraints) -> {kept, rejected}` | status, `only`/`ignore`, key/local, circuit, `zdr`, `data_collection`, `quantizations`, required parameters (full forwarded set), modality, context fit, `max_price`, `preferred_*` (soft, never rejects). |
| `order` | `orderEndpoints(kept, strategy, ctx) -> Endpoint[]` | `order` list → `sort` → weighted seeded sample; `partition: "none"` sorts across models. |
| `chain` | `chainAttempts(ordered, maxAttempts) -> Attempt[]` | dedupe endpoint ids, cap, record reason per attempt. |

Context fit uses the existing estimator (`chars / 4 * 1.1`, plus 4 tokens per
turn) and compares `promptEst + max_tokens` against `contextLength`. The margin is
documented in the code and in `docs/research-method.md`'s sibling section of the
decision record.

**Default ordering (deviation, documented):** weighted sampling without
replacement over `w_i = exp(-BlendedPrice_i / T) * (1 - errorRateEwma_i)`, with
`T` = mean blended price of the candidate set and one seeded Mulberry32 stream per
`(seed, modelId)`. Sampling order is the attempt order. `sort` and `order` never
touch the RNG.

### 2.4 Executor and retry table

```ts
export interface ExecuteDeps {
  fetch: typeof fetch;
  clock: Clock;
  rng: Rng;
  health: HealthStore;                 // snapshot(now) | recordSuccess | recordFailure
  credentials: { keyFor(providerId: string): string | null };
  sleep?: (ms: number) => Promise<void>;
  attemptTimeoutMs: number;            // default 30_000
  totalDeadlineMs: number;             // default 90_000
  log: (event: AttemptEvent) => void;  // no prompts, no keys
}
```

One test per row:

| # | Input | Classification | Action |
| --- | --- | --- | --- |
| 1 | network/DNS failure before headers | `retryable` | next attempt, circuit failure |
| 2 | attempt timeout (`AbortController`) | `retryable` | next attempt, circuit failure |
| 3 | 408 | `retryable` | next attempt |
| 4 | 429 | `retryable` | next attempt + endpoint cooldown from `Retry-After`, echoed |
| 5 | 500 | `retryable` | next attempt |
| 6 | 502 | `retryable` | next attempt |
| 7 | 503 | `retryable` | next attempt |
| 8 | 504 | `retryable` | next attempt |
| 9 | 401 | `provider_skip` | block provider for the rest of the request, `console.error` provider id only |
| 10 | 402 | `provider_skip` | same |
| 11 | 403 | `provider_skip` | same |
| 12 | 400 | `client_error` | mapped 400, no failover |
| 13 | 404 (model not upstream) | `retryable` | next attempt (bad upstream mapping, not the caller's fault) |
| 14 | 413 | `client_error` | 400 `context_length_exceeded` |
| 15 | 422 | `client_error` | 400 |
| 16 | 200 with `error` in the JSON body | `retryable` | next attempt |
| 17 | real chunk, then failure | `committed` | **no** failover; SSE error chunk, `finish_reason: "error"` |
| 18 | SSE comment/keepalive only, then EOF | `retryable` | next attempt (comments are not data) |
| 19 | attempts exhausted | — | 502 with `metadata.attempts[]` (`provider`, `endpoint`, `status`, `reason`, `latencyMs`) |
| 20 | total deadline exceeded | — | 504 `timeout`, attempts so far in metadata |

Streaming handoff: read the upstream `ReadableStream` only until the first
non-comment `data:` payload, then enqueue the buffered raw bytes and pipe the rest
untouched. No `JSON.parse` on the streaming path; the first chunk is scanned at
the byte level for `data:`.

### 2.5 Policy and policy generation

- Extend `policy.ts` additively: `tiers.<name>.select` gains `task`,
  `minAffinity`, `minEvidence` (used only when research data exists); rules gain
  `when.taskAffinity` and `when.minEvidence` optionally. Existing YAML keeps
  parsing (all new fields optional).
- `routing init --style balanced|cheapest|fastest|quality` reads
  `catalog/research/models.jsonl`, considers only routable models (key env var
  present or `kind: local`), ranks by `tier` + `capabilities[task].affinity` with
  `evidence` A > B > C, and never picks an unevidenced model when an evidenced one
  qualifies. It writes `routing.config.yaml` with a comment per pick
  (`# <model> — affinity 0.82 (A)`) and prints a line diff against the existing
  file. Missing research file → exit 2 with "run the research collect step first".
- Because the research file is absent today, the generator is tested against a
  committed fixture (`fixtures/research-models.jsonl`) with 12 models, including
  one where every evidenced model is unroutable (must fall back to C and say so).

### 2.6 Gateway

- `POST /api/v1/chat/completions`: Zod boundary parse, `plan`, `execute`, request
  log with the same trace `explain` returns, cost from integer pico-USD.
- `x-router-task` overrides the classifier; features always logged, prompts only
  with `LOG_PROMPTS=true`.
- `/api/v1/model/{id}` → 404 when absent, routing variants resolve to base.
  `/api/v1/model/{id}/endpoints` → `{data:{id,endpoints}}`, empty array when the
  catalog variant is absent (200, per the matrix).
- `explain` becomes deterministic: `createdAt` from `ctx.now`, seed from
  `hashValue(request)`.

### 2.7 Tests

Actual suites and counts (`npx vitest run --reporter=json`, 2026-11-27):

| Suite | Proves | Tests |
| --- | --- | --- |
| `server/router/pipeline.test.ts` | refs and variants (`:batch`, `:exacto`, `:floor`, `:free`, `:nitro`), deterministic plan for a fixed seed, ordering and filters, provider only/ignore/order, virtual models and rules, safety, policy YAML | 27 |
| `server/router/gates.test.ts` | each hard gate in isolation | 18 |
| `server/router/utility.test.ts` | utility presets and lower-confidence-bound ranking | 9 |
| `server/router/executor.test.ts` | retry and provider-skip rules, keepalive-only vs real-data failover, mid-stream error chunk, typed 502 | 5 |
| `server/router/policy-config.test.ts` | policy defaults, partial merge, unknown-key and invalid-strategy rejection | 4 |
| `server/gateway/chat.test.ts` | plan execution and serving provider, tier rejection, `:nitro` throughput, SSE pass-through, typed 502, body validation | 6 |
| `server/gateway/catalog-api.test.ts` | models list, model detail, endpoints, providers | 16 |
| `server/gateway/app.test.ts` | admin guard, health, request log, limits, generation lookup | 17 |
| `server/gateway/router-best.test.ts` | `router/best` picks the code-strong model for a coding prompt and the math-strong model for a math prompt, through the HTTP chat route; unknown concrete models still 404 | 3 |
| `npm run test:conformance` | real `openai` SDK over HTTP against a mock upstream: list, non-stream, stream, tools, key forwarding, `router/best` served model + provider header, typed 404 | 7 checks, Node target |

Some planned files were never created separately: model-ref and golden-plan
assertions live in `pipeline.test.ts` (determinism is asserted, not a
byte-identical snapshot fixture), there is no 500-case filter property test, and
the streaming failure cases are in `executor.test.ts` rather than
`streaming.test.ts`. `policy-init.test.ts` was not written; policy parsing is
covered by `policy-config.test.ts`. The SDK conformance suite is the runner in
decision 0018, not a Vitest file.

### 2.8 Acceptance mapping

| Item | Deliverable | Proof |
| --- | --- | --- |
| A | matrix + variants + provider prefs + no balancing under `sort`/`order` | T-REF-*, T-VAR-*, T-PREF-*, T-ORD-02 |
| B | stage functions + pure `plan` | T-STAGES, T-GOLD, T-PROP |
| C | executor | T-EXEC-01..20, T-STREAM-01..04 |
| D | classifier + `x-router-task` | T-CLS-01..05 |
| E | policy YAML + virtual models + escalation by fallback only | T-POLICY-01..05 |
| F | `routing init` + diff | T-INIT-01..06 |
| G | `route --explain` + trace on the request log | T-EXPLAIN-01..02, T-CHAT-05 |
| H | `plan(req, ctx) -> {attempts, trace}` | T-GOLD-01 |

`npm run verify` (typecheck + lint + test + build) must pass. `npm run
test:conformance` is run separately for node + `wrangler dev`; if workerd cannot
start in this sandbox, that target is reported as not run, not as passing.

---

## 3. Risks

1. **Scope.** A–H is roughly M3 + M4 + M5 from the Phase 1 plan in one pass. I
   will land it in the order above (refs → stages → executor/adapters → gateway →
   CLI → conformance) so a partial failure still leaves green, shippable code.
2. **Anthropic SSE translation** is the largest single piece; if it slips, the
   adapter returns a typed 501 for streaming Anthropic only, and the matrix row
   becomes `not implemented` rather than a silent wrong result.
3. **Worker conformance** may not boot here (OpenNext build + workerd). Reported
   honestly.
4. **`openai` devDependency** is new. It is the acceptance client named in the
   spec; it is dev-only and never imported by runtime code.
5. **Policy generation** is unverifiable against real research data until that
   milestone lands; fixture-tested only.

## 4. Not doing

Service tiers, `:online` web search, the Anthropic `/messages` skin, `/generation`
lookups, Batch API, learned routing, persistent storage, and probe-driven stats.
Each is listed in the matrix with a typed error instead of a silent fallback.
