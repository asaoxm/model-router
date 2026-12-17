# Research method: model knowledge base and capability profiles

Status: implemented. Last run: 2026-10-31.
Artifacts: `catalog/research/{models.jsonl,index.json,sources.jsonl,router-model.json,report.md}`.
Scripts: `npm run research:collect | research:normalize | research:validate | research:report | train:router`.

This document is the contract behind every number in the research artifacts and
every weight in `catalog/research/router-model.json`. If a number cannot be
derived from this document and a cited source, it does not belong in the
artifacts.

## 1. Sources and their role

| Id | Source | Used for | Terms |
| --- | --- | --- | --- |
| S1 | models.dev `api.json` | identity, modalities, context, max output, features, list prices, per-provider offerings | MIT |
| S2 | OpenRouter public `GET /api/v1/models` | cross-check prices, knowledge cutoff, supported parameters, entries absent from S1 | Public API, attribution |
| S3 | Aider polyglot leaderboard (`polyglot_leaderboard.yml`) | code affinity | Public leaderboard; metric + link only |
| S4 | SWE-bench leaderboard, Verified split (inline `leaderboard-data` JSON) | code and agentic tool-use affinity | Public leaderboard; metric + link only |

Raw payloads are cached under `catalog/research/raw/` with URL, sha256, size,
retrieval time and license, so normalisation replays offline and byte-identically.
No login, no private endpoint, no provider dashboard, no scraping of an
authenticated page. Leaderboard tables are not copied wholesale: only the metric
value, the benchmark name and the link are stored.

Deliberately excluded: LMArena (403 to this client) and Artificial Analysis
(requires a key). They are not replaced with guessed numbers.

## 2. Canonical identity and counting

A canonical model is one model identity, not one provider replica:

1. `canonical_model_id` from models.dev when present;
2. otherwise an id that already contains `author/slug`;
3. otherwise the row is skipped and counted (`rowsWithoutCanonicalId`).

A provider row becomes an *offering* of that canonical model. Resellers
(`openrouter`, `vercel`, `groq`, …) are offerings, never extra models.
A public OpenRouter entry with no models.dev twin becomes a record only when it
is chat-capable; its base id defines identity (`:free`/`:batch` variants are not
separate models).

Chat-capable means input includes `text` and output includes `text`. Non-chat
models (embedding, image, audio, video) are excluded from the count, and nothing
is added to inflate it. The last run produced **999** canonical chat models;
the 1,000 target was not reached honestly and is reported as 999 rather than
padded with renamed variants.

## 3. Benchmark-to-category map

| Category | Benchmarks (weight) |
| --- | --- |
| `code` | SWE-bench Verified 0.45, Aider polyglot 0.55 |
| `tool-use` | SWE-bench Verified 0.70, Aider polyglot 0.30 |
| `general-chat` | SWE-bench Verified 0.25, Aider polyglot 0.25 |
| all others | no permitted public benchmark in this pipeline |

Weights are renormalised over the metrics a model actually has:

```
affinity(c) = Σ wᵢ · normalise(scoreᵢ) / Σ wᵢ        (only metrics with a result)
```

SWE-bench is a *system* score (agent + scaffold + model). The agent is recorded
in the metric note and the highest verified score per model is kept. Aider is a
single-turn editing benchmark and is not treated as evidence for summarisation,
math or reasoning.

## 4. Normalisation anchors and evidence levels

Fixed anchors, committed in code (`server/research/affinity.ts`):

| Metric | lo | hi |
| --- | --- | --- |
| SWE-bench Verified `resolved` | 0 | 85 |
| Aider polyglot `pass_rate_2` | 0 | 85 |

Anchors are constants, never per-run min/max, so scores are comparable across
runs. `normalise(x) = clamp((x − lo) / (hi − lo), 0, 1)`.

Evidence levels:

- **A** — provider-published / official / peer-reviewed eval. None collected in
  this pass, so no model claims A.
- **B** — reputable third-party leaderboard (S3, S4).
- **C** — explicitly labelled inference:
  - same-family sibling with measured evidence → `0.85 × sibling affinity`;
  - otherwise the tier prior (tiny 0.35, small 0.45, medium 0.55, large 0.68,
    frontier 0.80).
- **D** — unknown / modality unsupported (`affinity: null`).

No model description, marketing copy or self-reported claim is ever used.

`goodFor`, `avoidFor` and `routingHints` are templated from measured facts
(affinity band, price, context, reasoning, vision, open weights, missing
evidence). They are not generated prose.

## 5. Tier rule

Parameter count when disclosed: ≥200B frontier, ≥30B large, ≥8B medium, ≥3B
small, below that tiny. When parameters are not disclosed: output price per 1M
tokens ≥ $30 frontier, ≥ $8 large, ≥ $2 medium, ≥ $0.40 small, otherwise tiny.
The rule mirrors the catalog's existing size class so both artifacts agree.

## 6. Learned router: features, labels, training, guarantees

The ranker is a linear pairwise model (Bradley–Terry) with one weight vector per
capability category. It is trained offline:

```
npm run train:router     # catalog/research/models.jsonl -> router-model.json
```

Feature vector (14 values, all in [0, 1]):

| Feature | Meaning |
| --- | --- |
| `bias` | intercept |
| `affinity` | category affinity from the knowledge base |
| `evidence` | A=1, B=0.85, C=0.6, D=0.25 |
| `logPrice` | log10(1 + blended USD/1M) / 2 |
| `pricePerAffinity` | log10(1 + price / (0.05 + affinity)) / 1.5 |
| `contextFit` | log10(max(1, context / required)) / 1.5, clamped |
| `tools`, `vision`, `reasoning`, `structured`, `openWeights` | capability flags |
| `tier` | tiny 0.1 → frontier 0.9 |
| `measured` | 1 when evidence is A or B |
| `measuredAffinity` | affinity × evidence value (measured quality interaction) |

Labels come from the documented utility, because there is no production traffic
to learn from and inventing preference data would be dishonest:

```
utility = affinity
        − 0.10 · log10(1 + pricePerMTok)
        − 0.05 · (1 − contextFit)
        − 0.10 · (1 − evidence)
```

Pairs are sampled deterministically (seeded Mulberry32), weighted by
`|Δutility|` so cross-tier pairs count more than near-ties, trained with SGD,
L2 and projected weights: quality weights may only be positive, price weights
only negative and bounded to `[-0.35, 0]`. The bound is a safety rail: a cheaper
model must never outrank a materially better evidenced one.

Determinism: same research artifact ⇒ byte-identical `router-model.json`. The
held-out split is `hash(model id) % 5 == 0`, so it cannot drift between runs.

Reported metrics are honest about what "best" means:

- **pairwise accuracy** — share of held-out pairs ordered correctly;
- **mean regret** — average utility lost by the pick versus the best possible
  pick. This is the meaningful number for routing, because many models sit
  within 0.02 of the top and strict top-1 flips on ties;
- **top1WithinTolerance** — share of categories whose pick is within 0.02 of the
  best; strict `top1Accuracy` is reported too, but is not used to sell the
  router.

Last run: 43,954 pairs trained, pairwise 0.863 (held-out 0.885), mean regret
0.017, within-tolerance 0.833 across 12 categories.

## 7. Routing use

- Hard filters run first: a learned score can never revive an endpoint that is
  unavailable, over budget, missing a required capability or too small for the
  request.
- `learned` ordering is opt-in through policy (`defaults.strategy`,
  `router/best`, `router/auto`). An explicit `provider.sort`, `provider.order`,
  `:floor`, `:nitro` or `:exacto` always wins.
- Without `catalog/research/index.json` or `router-model.json`, the router logs
  a note in the decision trace and uses the deterministic static ordering.
- The decision trace records the category, the top-12 ranking, affinity,
  evidence code and price, so a pick can be audited without replaying the model.

## 8. Validation

`npm run research:validate` checks:

- Zod schema of every record, index entry and source;
- duplicate canonical ids (hard) and duplicate identity fingerprints (soft);
- non-negative prices, cached-read ≤ input, no negative offering prices;
- B evidence requires a metric, D evidence requires a null score;
- freshness: facts older than 90 days are warned;
- coverage by vendor and evidence distribution;
- a deterministic re-verify sample (default 30) against the raw cache, reporting
  the mismatch rate.

Hard failures exit non-zero. Coverage gaps are reported, never filled.

## 9. Known gaps

1. **No A-level evidence**: no provider published evaluation was collected in
   this pass.
2. **Code bias**: math, reasoning, knowledge, long-context, multilingual and
   vision have no permitted benchmark here; they are C-level tier priors.
3. **999 models**, below the 1,000 target, honestly counted.
4. **SWE-bench is scaffold-sensitive**; the score is not a pure model measure.
5. **No live throughput/latency**: performance fields are null, and `:nitro`
   still uses this gateway's own passive EWMA stats.
6. **Deprecated models** stay when the upstream still lists them, marked
   `deprecated`.
