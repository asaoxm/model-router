# Model knowledge base — plan (Step 1 of 5)

Status: **awaiting approval**. Date: 2026-10-30 (system clock; the brief says 2026-10-23 — see R1).
Owner: research pipeline, `catalog/research/`.

## 0. Reality check against the brief

The brief assumes the `packages/*` pnpm workspace described in `AGENTS.md`. This checkout is a
single Next.js app (`modelrouter-console`) with **npm**, `server/catalog/`, and a 1,711-model
`catalog/snapshot.json` produced by `scripts/catalog-sync.ts`. There is no `packages/` directory
and no pnpm workspace.

Proposed adaptation (decisions D1–D3 at the end):

| Brief | This repo |
| --- | --- |
| `packages/catalog-schema` Zod schema | `server/catalog/research/schema.ts` (+ colocated tests) |
| `pnpm research:*` | `npm run research:*` |
| Raw fetches cached | `catalog/research/raw/` (gitignore vs commit: D2) |

Nothing in this work touches request-path code. Research data stays in `catalog/research/` and is
not imported by `server/gateway` or the router.

## 1. Scope and the counting rule

A **canonical model** = one entry per model identity, not per provider offering and not per dated
snapshot. `gpt-4o-2024-08-06` and `gpt-4o` are one canonical model with upstream IDs; dated
snapshots live in `providerIds`/`aliases` unless behavior or price materially differs (then they
are separate entries with `parentId`).

Already measured on the committed snapshot (models.dev, 2026-10-21):

- 1,711 canonical models, 7,310 endpoints, 201 providers
- 1,658 models with text in and text out (the chat-capable pool before vendor dedupe)
- 743 open-weight chat models
- Vendor-name collisions to resolve: `alibaba`/`qwen`, `mistral`/`mistralai`, `deepseek`/`deepseek-ai`,
  `meta`/`meta-llama`, `xai`/`x-ai`, plus reseller "authors" (`nano-gpt`, `helicone`, `llmgateway`, …)
  that are gateways, not vendors.

Expected yield: **1,000–1,500 canonical chat models** after dedupe, plus ~50–150 non-chat entries
flagged and excluded from the count, plus official legacy/deprecated models recovered from
Anthropic/OpenAI/Google docs. If the honest number is below 1,000, the report says so with the
breakdown; nothing will be padded.

Status values: `active`, `preview`, `deprecated` (still callable), `retired` (not callable), `unknown`.
`retired` models are listed for completeness but do not count toward the 1,000 callable gate.

## 2. Sources

Every source gets an id, URL, retrieval timestamp, license/terms note, and a `usedFor` list in
`catalog/research/sources.jsonl`. All access is unauthenticated public HTTP with a descriptive UA
(`ModelRouter-Research/0.1`), ≤1 request/second/host, robots precheck, and no login.

| Id | Source | Role | License / terms | Probe 2026-10-30 |
| --- | --- | --- | --- | --- |
| S1 | `https://models.dev/api.json` | Canonical IDs, per-provider price/limits/features | MIT | 200, 5.96 MB |
| S2 | `https://openrouter.ai/api/v1/models` | Per-model pricing incl. long-context overrides, knowledge cutoff, supported parameters, expiration | Public API, no key; ToS + attribution | 200, 810 KB, 456 models |
| S3 | Anthropic docs: models overview, all models, pricing, model deprecations | Mandatory coverage + lifecycle + prices | Official docs; robots disallows `/api/` only | 200 (4 pages) |
| S4 | OpenAI docs: models, pricing, deprecations | Mandatory coverage + lifecycle + prices | Official docs; dashboard paths disallowed | 200 |
| S5 | Google: Gemini API models/pricing/deprecations, Gemma docs | Mandatory coverage + lifecycle + prices | Official docs | 200 |
| S6 | Vendor docs: Meta, Mistral, DeepSeek, Alibaba/Qwen, xAI, Cohere, Microsoft, NVIDIA, Amazon, Moonshot, Zhipu, MiniMax | Facts and lifecycle for non-frontier vendors | Official docs | Subset probed 200 |
| S7 | `https://huggingface.co/api/models` (pipeline_tag=text-generation, cardData expand) | Open-weight metadata, license, base model, downloads | Public Hub API; per-model license stored | 200 |
| S8 | Epoch AI benchmarks | Third-party benchmark values (GPQA, FrontierMath, etc.) | CC BY 4.0 (verified in page) | 200 |
| S9 | Aider polyglot leaderboard | Coding evidence | Public page; metric + link only | 200 |
| S10 | SWE-bench official leaderboard | Agentic coding evidence | Content signals; metric + link only | 200 |
| S11 | LiveCodeBench leaderboard | Competitive coding evidence | Public GitHub Pages | 200 |
| S12 | Berkeley BFCL leaderboard | Tool-use evidence | Public page | 200 |
| S13 | HF datasets-server (Open LLM Leaderboard archive) | Legacy instruction/knowledge evidence | Per-dataset license | API reachable |
| S14 | Open LLM Leaderboard archive / model cards | Instruction following, knowledge | Per-model / per-dataset | via S7/S13 |

Blocked or unusable, recorded as such rather than worked around:

- **LMArena** leaderboard returns 403 to our UA; robots otherwise allows. Not used (L1).
- **Artificial Analysis** data API returns 401 (key required). Its public pages are readable, but the
  terms are unclear. Not used unless a key/licence is supplied (L2).
- No scraping of provider dashboards, console pages, or endpoints behind auth.

Conflict handling: keep both values in `conflicts[]` with both sources, mark the field's chosen
source as official when available, and list the conflict in `report.md`.

## 3. Schema (`server/catalog/research/schema.ts`, Zod)

Every non-null fact is an envelope:

```ts
type Fact<T> = { value: T; source: string; retrievedAt: string; confidence: "high" | "medium" | "low" };
```

Record outline (JSONL, one canonical model per line):

```
id, name, vendor, family, parentId?, aliases[], providerIds{providerId: upstreamId},
lifecycle{released, deprecated, retired, status},                   // Fact<ISO date> | null
architecture{parameters, activeParameters, openWeights, license, class},
modalities{input[], output[]}, limits{contextWindow, maxOutput, knowledgeCutoff},
features{tools, parallelTools, structuredOutputs, reasoning, reasoningControls[],
         vision, audio, pdf, promptCaching, batch, streaming, fineTuning},
pricing{inputPerMTok, outputPerMTok, cachedReadPerMTok, cachedWritePerMTok,
        batchInputPerMTok, batchOutputPerMTok,
        longContext[{thresholdTokens, inputPerMTok, outputPerMTok}], reasoningBilling, freeTier},
rateLimits[{tier, rpm, tpm, rpd, note}],
offerings[{providerId, upstreamId, inputPerMTok, outputPerMTok, contextWindow, maxOutput,
           quantization, status}],
performance{throughputTokPerSec, ttftMs, label: "published" | "third-party" | "estimate"},
quirks{maxTokensField, unsupportedParams[], restrictions[]},
dataPolicy{trainsOnData, zeroRetention, retentionNote},
profile{categories{...}, tier, goodFor[], avoidFor[], routingHints[]},
provenance{createdAt, updatedAt, sourceIds[]}
```

Money is stored as a **decimal string** in USD per 1M tokens (exact text from source, normalized by
documented unit conversion); comparisons and sanity checks run on integer micro-USD so no float
arithmetic decides a pass/fail. Unit-normalization tests cover per-token, per-1K, per-1M, and
per-request inputs.

Example line (truncated for the plan):

```json
{"id":"anthropic/claude-haiku-5.5","name":"Claude Haiku 5.5","vendor":"Anthropic","family":"claude-haiku",
 "providerIds":{"anthropic":"claude-haiku-5.5"},
 "limits":{"contextWindow":{"value":1000000,"source":"S2","retrievedAt":"2026-10-30T…","confidence":"high"}},
 "pricing":{"inputPerMTok":{"value":"0.10","source":"S2","retrievedAt":"2026-10-30T…","confidence":"high"}},
 "profile":{"tier":"small","categories":{"code":{"affinity":0.71,"evidenceLevel":"B","evidence":[…]}}}} 
```

## 4. Capability profile method (full version lands in `docs/research-method.md`)

Categories: `code, math, reasoning, knowledge, summarization, long-context, tool-use, instruction-following, multilingual, vision, creative, general-chat`.

Benchmark→category map (weights sum to 1 per category; metrics may be missing):

| Category | Metrics (weight) |
| --- | --- |
| code | SWE-bench Verified .40, LiveCodeBench .25, Aider polyglot .20, HumanEval+ .15 |
| math | AIME 2025 .40, MATH-500 .30, GSM8K .30 |
| reasoning | GPQA Diamond .40, HLE .30, ARC-AGI-2 .30 |
| knowledge | MMLU-Pro .45, SimpleQA .25, MMLU-Redux .30 |
| summarization | no permitted benchmark → C inference or null |
| long-context | RULER .40, LongBench v2 .35, MRCR .25 (context size alone is not evidence) |
| tool-use | BFCL .40, τ²-bench .35, SWE-bench .25 |
| instruction-following | IFEval .55, MultiIF .45 |
| multilingual | MMMLU .60, Flores-200 .40 |
| vision | MMMU .40, MathVista .30, DocVQA .30 |
| creative | no permitted benchmark → C or null |
| general-chat | Arena-style Elo only if a permitted source exists; otherwise C or null |

Affinity:

1. Normalize each metric with **fixed anchors** committed in code:
   `n = clamp((score − lo) / (hi − lo), 0, 1)`. Anchors are constants, not per-run min/max, so the
   output is reproducible and comparable across runs.
2. `affinity(c) = Σ(wᵢ·nᵢ) / Σ(wᵢ)` over metrics that exist; `null` if none.
3. Evidence level: **A** official/provider/peer-reviewed, **B** reputable third-party leaderboard,
   **C** inherited from a same-family, same-size-class sibling (explicitly labelled, never presented
   as measured), **D** unknown (`affinity: null`).
4. No self-description is evidence. Marketing copy never enters the score.
5. `goodFor`/`avoidFor`/`routingHints` are templated from measured facts (affinity band, price, TTFT,
   reasoning-token behaviour, context), never free-form generated text.

Tier reuses the existing catalog heuristic so both artifacts agree: parameter thresholds
3/8/30/200B, otherwise output-price thresholds $0.40/$2/$8/$30 per 1M. The helper moves from
`scripts/catalog-sync.ts` into `server/catalog/size-class.ts` with unit tests (D4).

## 5. Tooling

```
scripts/research/registry.ts     source ids, URLs, license, robots policy, parser kind
scripts/research/fetch.ts        rate-limited fetch, retries, robots check, cache write
scripts/research/html.ts         HTML → text/table extraction (no browser)
scripts/research/ids.ts          canonicalization, alias merge, vendor map
scripts/research/pricing.ts      unit conversion + integer-micro-USD checks
scripts/research/affinity.ts     anchors, weights, formula
scripts/research/normalize.ts    raw → canonical records + conflicts
scripts/research/validate.ts     schema, duplicates, price, freshness, coverage, sample re-verify
scripts/research/report.ts       report.md + coverage matrix
scripts/research-collect.ts      CLI: research:collect
scripts/research-normalize.ts    CLI: research:normalize
scripts/research-validate.ts     CLI: research:validate
scripts/research-report.ts       CLI: research:report
```

Commands:

```
npm run research:collect   [-- --source S1,S3,S7] [--refresh] [--offline]
npm run research:normalize [-- --offline]
npm run research:validate  [-- --sample 30] [--offline]
npm run research:report
```

Cache layout: `catalog/research/raw/<sourceId>/<sha256(url)>/{body,meta.json}` plus `_index.json`
(url, status, contentType, bytes, sha256, retrievedAt, etag, lastModified, licenseNote). Normalize
and report read only from raw + committed overrides; `--offline` fails loudly on a cache miss.
Re-runs on unchanged raw produce byte-identical JSONL (stable key order, sorted ids).

Costs/limits: ~40–60 requests total per full collect, ≤8 MB per page, 3 retries, backoff, abort on
repeated 429/5xx with a per-source status in the report. Never more than one request per second per
host.

## 6. Validation

- Zod parse of every line; unknown fields rejected, required nulls explicit.
- Duplicate detection: canonical id, aliases, upstream-id map, and normalized `vendor + name` fingerprint.
- Price sanity: no negatives; cache-read ≤ input; cache-write > 0; output ≥ input (flag, do not assume);
  long-context tier prices ≥ base for the same endpoint; batch ≤ base.
- Unit-normalization tests for each accepted input unit.
- Freshness: any fact `retrievedAt` older than 90 days is flagged; the report lists the oldest facts.
- Coverage matrix per vendor: models, fields populated, evidence level counts.
- Re-verify a seeded random sample of 30 models against their live source URLs; report the mismatch
  rate and every mismatched field (no silent corrections).
- A test asserts the Anthropic/OpenAI/Google sets equal the official lists parsed from S3/S4/S5, so
  doc drift fails CI instead of silently shrinking coverage.

## 7. Process and checkpoints

1. **Plan (this document)** — approval.
2. **Inventory** — ids and counts per vendor only (`catalog/research/inventory.json`), plus the
   expected count after dedupe. Approval.
3. **Facts** — collect + normalize, `models.jsonl` with identity/lifecycle/architecture/limits/
   features/pricing/offerings/quirks/data policy. Approval.
4. **Profiles** — evidence collection + affinity, `docs/research-method.md` final. Approval.
5. **Validation + report** — `research:validate`, `research:report`, `report.md`, 30-model re-verify,
   `npm run verify` green. Final delivery.

## 8. Risks

- **R1 Date mismatch.** System clock is 2026-10-30; the brief says 2026-10-23. All `retrievedAt`
  stamps use the system clock; the report notes the discrepancy.
- **R2 Evidence scarcity.** Most of ~1,200 models will be C or D. The report will show the
  distribution; scores will never be invented to fill a table.
- **R3 Docs are HTML and can change shape.** Official-list assertions fail loudly; parsers are
  fixture-tested. JS-only pages fall back to embedded HTML; if still unparseable the source is
  marked failed, not silently empty.
- **R4 Terms.** LMArena and Artificial Analysis are blocked; benchmark use is metric + link, never
  table copies. Licenses recorded per source; docs text is not redistributed.
- **R5 Dedupe ambiguity.** Gateway "authors" and vendor aliases can inflate counts. A vendor map
  plus manual overrides decides; overrides are versioned and reviewed.
- **R6 Price traps.** Long-context tiers, cache write/read, batch, reasoning tokens, per-request
  fees. Normalize explicitly and keep the raw value alongside.
- **R7 "Every model" is open-ended.** Official pages enumerate current + deprecated models; the
  snapshot sets an assertion boundary, and newly added docs pages are a diff to review, not an
  automatic import.
- **R8 Repo drift.** AGENTS.md describes a workspace that does not exist here. Decision 0003 will
  record the adaptation so later milestones do not assume `packages/`.
- **R9 Rate limits.** One request/second/host, cache-first, abort with a report entry on 429 storms.
- **R10 Data size.** Full JSONL likely 8–20 MB. Fine for a research artifact; not loaded at runtime.

## 9. Decisions needed before Step 2

- **D1 Schema location:** `server/catalog/research/schema.ts` (recommended, matches this repo) or a
  literal `packages/catalog-schema` directory that no workspace wires up?
- **D2 Raw cache:** commit the ~20–40 MB raw cache for offline replay on any machine, or gitignore
  it and commit only the normalized JSONL + source manifest (cache is local-only)?
- **D3 Benchmark sources:** accept skipping LMArena (403) and Artificial Analysis (401/no key), or
  do you have a key/licence for either?
- **D4** Extract the shared tier heuristic into `server/catalog/size-class.ts` (small refactor of
  `catalog-sync.ts`, covered by its tests) — yes/no?
- **D5** Include non-chat models (embedding/image/audio/realtime) flagged and excluded from the
  1,000 count — yes/no?

Approval of this plan means D1–D5 as recommended unless you say otherwise.
