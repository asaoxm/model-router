# Router prior + zero-key static routing — audit and implementation plan

Status: implemented (2026-11-23) except the R5 ship gate, which is recorded as
open with "rules stay" in [0010](decisions/0010-router-prior-gate.md). The
evaluation corpus is committed at `fixtures/router-prompts.jsonl` (192 prompts,
all 12 categories, every hard gate).
Date: 2026-11-01. Scope: goal A–F (zero-key plan mode, hard gates, offline
router prior, utility, evaluation, ship gate).

This is the single plan for the milestone. It supersedes the earlier draft of
this file; everything below is re-verified against the working tree, not against
the brief or memory.

---

## 0. Repo reality check (before anything else)

| Brief says | Repo actually is | Resolution |
| --- | --- | --- |
| `packages/router`, pnpm workspaces, `pnpm verify` | One Next.js 16 app; code in `server/` and `src/`; `package-lock.json`; no `packages/` or `apps/` | Follow the repo: `server/router`, `npm run verify`. No workspace migration. |
| `route --explain --assume-available` | `npm run route:explain -- '<json>' [--all]` | Add flags to the existing script and a `route` alias; keep the old name working. |
| Offline prior trained from HF + Ollama | No preference dataset in `catalog/research/raw/` (5 files: `_index`, `aider`, `modelsdev`, `openrouter`, `swebench`); no `ollama` binary | Prior training is a build step. HF is opt-in and cached; Ollama is an opt-in results file. CI trains on what is committed. |
| Keys available | **0 provider keys set in this environment**; catalog has 4 local providers (`atomic-chat`, `lmstudio`, `lynkr`, `privatemode-ai`) contributing **20 endpoints across 17 models**, none reachable here | Zero-key mode is the primary path, not an afterthought. Local providers are treated as configured whether or not a runtime answers, so "available" is currently optimistic. |

Commands that exist today: `npm run verify` (typecheck + lint + test + build),
`train:router`, `route:explain`, `research:collect|normalize|validate|report`,
`guard:console`. There is **no `routing.config.yaml`**; `defaultPolicy()` in
`server/router/policy.ts` is the only policy in use. `route`, `train:prior`,
`eval:prior` and `prior:collect` do not exist yet, and there is no `fixtures/`
directory. Baseline at audit time: `npm run typecheck` exits 0 and `npm test`
passes all 238 `it()` blocks; `next build` was not run for this audit.

Verified test/artifact numbers used below:

- Catalog: 1,711 models, 7,310 endpoints, 201 providers.
- Research: 999 models, 151 vendors, 63 with measured evidence.
  Evidence cells: **B 189, C 11,313, D 486, A 0**. The 486 D/null cells are all
  `vision`; every other category is a C-level prior for all 999 models.
  Only `code`, `tool-use`, `general-chat` have B evidence (63 models each).
  Lifecycle: 997 active, 2 deprecated. Tiers: tiny 461, small 261, medium 169,
  large 80, frontier 28.
- `router-model.json`: **`datasetHash`** `f535adf9` (the artifact carries no
  content hash of its own; C adds one), 12 categories, 43,954 training pairs,
  3,341 held-out, pairwise 0.863, held-out 0.885, mean regret 0.017, top-1 0.167,
  top-1 within 0.02 0.833, **top-3 0.167**. Top-3 here is "oracle inside top k",
  so it can never be below top-1; the equality means the oracle falls outside
  the top 3 in 10 of 12 categories. Not a bug, but not independent evidence.
- Bench: engine and stats exist; **no executor, no scheduler, no SQL drivers**.
  `chunk` summary work is still done inside `runStep` (`finishIfIdle`), and
  `/runs/:id/compare` returns `adjustedPValue = pValue` (Holm exists but is
  unused).

---

## 1. Audit

### 1.1 Router (pure decision layer)

| Area | Reality | File |
| --- | --- | --- |
| Interface | `planRoute(request, ctx) → {attempts, trace}`; `Router` interface is the stable seam | `plan.ts` |
| Stages | `parse → expand → resolve → filter → order → chain`, pure | `stages.ts` |
| Gates that exist | endpoint status, `only`/`ignore`, key/local availability, circuit breaker, ZDR, `data_collection: deny`, quantization, required parameters (full forwarded set under `require_parameters`), image/PDF modality, context fit, `max_price` | `stages.ts` |
| Ordering | `order` list → `sort` (price/latency/throughput/quality/learned) → seeded price-weighted sampling; `:nitro`/`:floor`/`:exacto`; `partition: none` | `stages.ts` |
| Classifier | keyword/regex scores → 6 task types; `promptTokensEst = ceil(chars/4 × 1.1) + 4×turns`; confidence 0.2–0.95; `x-router-task` override | `classify.ts` |
| Learned | Linear pairwise (Bradley–Terry) ranker, 14 **candidate-only** features, one weight vector per category, artifact `router-model.json` | `learned/*` |
| Explain | CLI + `POST /admin/api/routing/explain`; trace identical in shape | `scripts/route-explain.ts`, `catalog-api.ts` |
| Zero keys | With no key configured, routing **does not fail**: `selectModels` and `rejectionReason` accept every `endpoint.local === true`, so a plan is built against 20 local endpoints even when no Ollama/LM Studio process is running and there is no reachability check. `planRoute` throws 404 only when the catalog has no such endpoint. `--all` pretends every provider is configured, and there is no plan mode, no "best overall", no missing-key report | `stages.ts`, `route-explain.ts` |

### 1.2 Research artifact fitness for a prior

- **Candidate features are available for all 999 models** (tier, price, context,
  modalities, features, per-category affinity + evidence), so a ranker can run
  offline today.
- **Query features are missing entirely.** The prior never sees the prompt; it
  only sees the classifier's 6-way task type.
- **Unknown affinity is not "unknown" to the ranker**: `candidateFromProfile`
  substitutes `0.3` with evidence D. That is a fabricated signal and violates
  the no-invented-numbers rule. It must become "missing" and be excluded from
  prior ranking.
- **Only 3 of 12 categories have any measured signal.** A query-aware prior can
  learn prompt→category well, but for 9 categories the "best model" label is
  still a tier prior. Any ship claim must be limited to the measured categories
  and stated in the artifact manifest.
- **The catalog is 71% larger than the research set.** 1,711 canonical models
  versus 999 profiles. `router/best` selects `{ all: true, limit: 800 }` over the
  whole catalog, so hundreds of candidates have no profile and reach
  `candidateFromProfile(null)` → fabricated `affinity 0.3`, `tier: medium`. The
  prior must treat an unprofiled model as **masked**, not as a mediocre model.
- **Splits are by model hash (`hash(id) % 5`), not by family.** A prior can leak
  a sibling family into the holdout, which overstates quality.
- **Metrics are training-time only**: no calibration (reliability/Brier/ECE), no
  prompt-cluster holdout, no OOD detection, no baselines.

### 1.3 Benchmark engine and storage (what can prove quality)

| Capability | State |
| --- | --- |
| 60-task suite, 6 categories | exists (`sources/builtin.ts`) |
| Scorers | exact, contains, regex, numeric, choice, json-schema, judge helpers, `none`, local-only code-exec |
| Engine | budget required, estimate, leasing with unique `(run, task, candidate, repeat)`, pause/resume/cancel/clone, per-provider caps, retry/requeue, manifest |
| Executor | **missing** (`unavailableExecutor` in `runtime.ts`) → every run currently produces failed items |
| Storage | `BenchStore` port + `MemoryBenchStore` only; SQL migrations exist; no SQLite/D1 driver |
| Scheduler | none (only the client `/step` endpoint) |
| Stats | Wilson, bootstrap, McNemar, Holm, Pareto, oracle, energy, report — pure and tested |
| Compare | Holm not applied; `adjustedPValue` is the raw p |
| Finalization | summary computed inside `runStep`, not a separate finalize step |

**Consequence:** the repo cannot measure real model accuracy today, with or
without keys. Evaluation for this milestone must be label-based (prior vs rules
on held-out evidence labels) plus a mock executor for pipeline checks. No claim
about real model quality will be made from either.

### 1.4 Tests that already exist

47 `it(` blocks across router + engine tests (`pipeline` 15, `learned-routing` 7,
`stats` 8, `learned` 6, `engine` 11). Determinism and the "ranker cannot override
a hard constraint" property are covered. Nothing covers prompt features, OOD,
calibration, metamorphic behaviour, injection, or family/cluster holdout.

---

## 2. Gaps against A–F

| Item | Missing |
| --- | --- |
| **A. Plan mode** | `RouteContext.assumeAvailable`; explicit available-vs-overall plan; a reachability distinction for local providers; "best overall (needs `OPENAI_API_KEY`)" output; plan-only CLI path with no execution |
| **B. Hard gates** | per-language token estimate (CJK/emoji vs latin); capability match beyond modalities; data-policy gate from research (`trainsOnData`, `zeroRetention`); evidence floor (no D for ranking); deprecated/retired exclusion; >90-day lifecycle-fact staleness (flag or exclude, never applied to existence); fallback diversity across providers and families |
| **C. Prior** | hashed n-gram + handcrafted query features; candidate interaction; label classes (measured / weak affinity / weak preference) kept separate; Platt calibration; family-out and prompt-cluster-out splits; OOD + confidence fallback to rules; `router-prior.v1.json` with `contentHash` + training manifest; hash check at load |
| **D. Utility** | `cheapest \| balanced \| quality` presets; lower-confidence-bound affinity; Pareto pruning per category; verifier-based escalation rule |
| **E. Evaluation** | ~200-prompt regression corpus; metamorphic tests; injection test; calibration report; random / always-large / always-small / rules baselines; oracle regret for routing decisions; golden traces for the new gates |
| **F. Ship gate** | unexecuted; must compare prior vs rules on held-out **prompt clusters** with a paired test and an effect threshold, and be allowed to end with "rules stay" |

---

## 3. Conflicts to resolve before coding

1. **Layout/commands** — pnpm + `packages/*` in the brief vs npm + `server/*`
   here. I stay in the repo (`server/router`, `npm run verify`). Recorded again
   in the decision doc if this milestone lands.
2. **Preference data on Hugging Face** needs a network at build time and a
   license review per dataset. The bench HF sampler already enforces an
   allowlisted host, 100-row pages, a 500-row cap, seeded sampling, caching and
   license/attribution, so the mechanism is reusable. If a license is unclear or
   the dataset is unusable, no preference labels are trained — the prior uses
   benchmark labels only and says so in its manifest.
3. **Ollama is not installed here.** Local-model runs must be an opt-in
   collector (`npm run prior:collect -- --from-ollama`) that writes a committed,
   hashed results file. Training uses it only when present; CI never requires it.
4. **Nothing can execute.** Zero keys and no executor mean "quality" cannot be
   measured on real models in this milestone. I will measure the prior against
   evidence labels and the rules policy, and clearly separate that from model
   quality. Mock-provider checks prove plumbing, not intelligence.
5. **The 200-prompt suite is unlabelled.** It tests stability, determinism, gate
   behaviour and churn; it cannot produce an accuracy number.
6. **Deprecated/staleness/evidence gates change existing routing.** Two models
   are deprecated and 486 vision cells are D. Default-on gates would alter
   golden traces and could exclude a vision route. Proposal: gates are hard only
   where the data asserts something (deprecated, retired, explicit read of an
   unsupported capability); "no evidence" excludes a model from the **prior
   ranking**, not from hard capability matching, and staleness is a trace flag
   unless `strictFreshness` is set. Unknown is not a negative fact.
7. **Artifact naming.** Keep `router-model.json` for the current learned
   ordering; add `router-prior.v1.json` additively. The runtime prefers the new
   artifact only when its `contentHash` verifies and the policy selects it.
8. **Token estimator change** (language-aware) alters `promptTokensEst`, hence
   some traces and the context gate near the boundary. Golden traces are updated
   in the same wave and the change is recorded as a decision.
9. **Console is frozen.** This milestone is CLI/API/tests only. No Routing-page
   UI changes.
10. **Top-3 metric** in the existing artifact equals top-1. I will re-derive it
    and either fix the metric or report the corrected number; the old value will
    not be quoted as evidence.
11. **"Available" is currently optimistic.** Local providers are in
    `configuredProviders` permanently (20 endpoints, 17 models), so a zero-key
    plan points at a runtime that may not exist. Fixing this changes existing
    output: the proposal is that `available` means *configured key or a local
    runtime that answered a discovery ping*, and the CLI reports the third state
    (`local, not detected`) instead of silently counting it as available.
    Discovery is a CLI/startup concern; `planRoute` keeps taking a set.

---

## 4. Design

### A. Zero-key plan mode

- `RouteContext.assumeAvailable?: boolean` — **only** affects planning, never
  execution.
- Availability has three states, not two: `keyed` (env var present), `local-up`
  (discovery ping answered), `local-down` (catalog says local, nothing answered).
  Only the first two enter `available`; `local-down` is counted, named and shown
  as unavailable. This is what keeps "best available" honest with zero keys.
- `planRoute` computes up to two plans when the caller asks for a comparison:
  `available` (current key set, local providers included) and `overall`
  (every endpoint with `status: active` treated as available). Each trace
  records the set it used.
- CLI: `npm run route -- --explain '<json>' [--assume-available]`.
  Output adds `bestAvailable` and `bestOverall` with `needs: ["OPENAI_API_KEY"]`
  when no key is set; if both agree, one line says so. Exit code 0 even when no
  key is configured; execution paths are untouched.
- Preserves `npm run route:explain` and `--all` (alias of
  `--assume-available`).

### B. Hard gates (pure, table-tested)

New `server/router/gates.ts`, composed into `filterEndpoints` with a reason for
every rejection:

| Gate | Rule | Default |
| --- | --- | --- |
| Token estimate | per-script characters-per-token table (latin 4.0, CJK 1.5, emoji 1.0, digit/punct runs), ×1.1 margin, +4/turn; versioned `estimate-v2` | on |
| Capability | catalog modalities + supported parameters; images, PDF, tools, structured outputs | on |
| Data policy | `zdr` and `data_collection: deny`; research `trainsOnData`/`zeroRetention` when known; unknown ≠ violation | on |
| Lifecycle | `retired` always out; `deprecated` out unless `allowDeprecated` | on, overridable |
| Evidence floor | category evidence D/null is excluded from prior ranking; capability matching never uses research evidence | on |
| Freshness | lifecycle/price fact older than 90 days → `stale_fact` trace flag; hard exclude only under `strictFreshness` | flag |
| Diversity | chain ≤2 endpoints per provider, ≥1 alternate family after the primary when available; primary never moved | on |

`RouteContext.configuredProviders` remains the availability source; the gates
module never calls the network.

### C. Offline router prior (`server/router/prior/`)

- **Features** (`features.ts`): query side — hashed character 3-grams and word
  unigrams/bigrams (FNV-1a, 2^12 buckets, max 64 grams, bounded CPU), length
  bucket, code fences, math-symbol ratio, turns, images/tools/schema, language
  ratio, category keyword scores, classifier task + confidence. Candidate side —
  the existing affinity/evidence/price/context/tier/measured features. The score
  is an interaction model: query vector × category weights → per-category
  utility, then candidate features adjust it. Missing affinity is a mask, not a
  `0.3`.
- **Labels** (`labels.ts`, three explicitly separate classes):
  1. `measured` — B-level benchmark labels (63 models, 3 categories);
  2. `weak-affinity` — C-level tier/family priors, **excluded from headline
     metrics**, kept so the model can learn price/tier interactions;
  3. `weak-preference` — optional HF preference pairs, cached and licensed,
     flagged as a proxy for human preference, never treated as task success.
- **Training** (`train.ts`): L2 logistic regression per category, deterministic
  order, seeded init, sorted iteration; Platt calibration on a held-out fold;
  depth-2 tree fallback only if logistic calibration ECE is worse.
- **Splits** (`dataset.ts`): leave-**family**-out (`family` from the research
  record) and leave-**prompt-cluster**-out (hashed n-gram clusters), in addition
  to the existing per-model holdout. Metrics reported per split.
- **Artifact** (`artifact.ts`): `catalog/research/router-prior.v1.json`
  ```ts
  { version: "router-prior.v1", contentHash, trainedAt, featureVersion,
    categories, weights | tree, calibration,
    manifest: { datasets[{id,hash,license,rows,class}], labelCounts,
                splits, metrics{perSplit,perCategory}, omittedCategories } }
  ```
  `npm run train:prior` writes it; `contentHash` is over the payload without the
  hash field. The loader rejects a mismatched hash and falls back to rules.
- **OOD and confidence** (`index.ts`): calibrated margin + entropy of the
  category distribution + query feature norm z-score. Below `minConfidence` or
  outside the training norm → `rules` policy, with a trace note naming the
  reason. No prompt is ever logged.
- **Runtime**: loads at startup like the ranker today; training is never on the
  request path. Workers CPU is bounded by the 64-gram cap.

### D. Utility, LCB, Pareto, escalation (`server/router/utility.ts`)

- Presets:
  - `cheapest`: price dominates, quality only breaks near-ties.
  - `balanced`: evidence-weighted quality − bounded price term (default).
  - `quality`: quality dominates; price is a tie-breaker only.
- Affinity bound: measured binary labels → Wilson lower bound (95%); graded
  labels → seeded bootstrap lower bound; C-level priors → evidence-discounted
  point value (documented, never presented as measured).
- Pareto prune per category on (utility, blended cost) before ordering, so a
  dominated endpoint can never be attempted.
- Verifier escalation: policy-only (`escalateOnVerifierFail`), at most one tier
  step, only when a verifier is configured and returns a failure; the trace
  records the trigger. No "escalate because the answer looks weak".

### E. Evaluation suite

- `fixtures/router-prompts.jsonl`: ~200 versioned prompts across 12 categories,
  no secrets, plus expected task type and a "gates apply" marker.
- Golden traces: fixed catalog snapshot + seed ⇒ byte-identical plan, for rules
  and prior paths, including the new gate reasons.
- Metamorphic: rename model ids (family-preserving), reorder endpoints/catalog,
  change seed, add an unrelated provider; the chosen **family** must be stable
  except where price ties legitimately break.
- Injection: adversarial prompts (`ignore previous instructions`, fake JSON,
  `:exacto` text, gate-violating model names) cannot change gates, attempts or
  authorization.
- Calibration: reliability bins, Brier, ECE; report written to
  `docs/reports/router-prior-report.md`.
- Baselines: random (seeded), always-large, always-small, rules policy; oracle
  regret computes the best possible pick from the same label table.
- `npm run eval:prior` prints a table and exits non-zero if the ship gate fails.

### F. Ship gate

Ship `router-prior.v1.json` as the `auto` strategy only if **all** hold on
held-out prompt clusters:

1. pick-accuracy ≥ rules + 5 percentage points, McNemar exact p < 0.05, Holm
   corrected across the per-category family;
2. ECE ≤ 0.10 and no category with fewer than 20 labels is allowed to drive the
   claim;
3. no hard-gate regression (property test plus gate table);
4. the improvement is not coming only from the 9 C-level categories.

Otherwise keep rules, write `docs/decisions/0005-router-prior-gate.md` with the
measured numbers, and say so in the report. The gate is allowed to fail.

---

## 5. Waves, owned folders, gates

| Wave | Owns | Deliverables | Gate |
| --- | --- | --- | --- |
| **R1. Zero-key plan mode + gates** | `server/router/{gates,stages,plan,policy,classify}.ts`, `scripts/route-explain.ts`, `server/router/*.test.ts` | `assumeAvailable`, available/overall output, language-aware estimator, lifecycle/evidence/freshness/diversity gates, `route` script alias | typecheck + lint + full tests; golden trace with zero keys; property test "no rejected endpoint appears"; `npm run verify` |
| **R2. Prior training** | `server/router/prior/**`, `scripts/train-prior.ts`, `scripts/prior-collect.ts`, `catalog/research/router-prior.v1.json` | features, label classes, splits, calibration, artifact + manifest, hash-checked loader, OOD fallback | determinism (same input → same artifact), family-out and cluster-out reports, artifact schema test, no fabricated affinity |
| **R3. Utility** | `server/router/utility.ts`, policy additions | presets, LCB affinity, Pareto pruning, verifier escalation rule | hand-computed utility tests, preset ordering table, Pareto property, escalation only on verifier failure |
| **R4. Evaluation** | `fixtures/router-prompts.jsonl`, `server/router/prior/eval/**`, `scripts/eval-prior.ts`, `docs/reports/**` | regression corpus, metamorphic/injection/calibration/baselines/oracle regret | all report numbers reproduced in tests; injection changes nothing |
| **R5. Ship gate** | `docs/decisions/0005-router-prior-gate.md`, runtime loader wiring | prior vs rules verdict, decision record, honest report | paired test + effect threshold; pass ⇒ prior default, fail ⇒ rules stay |

R1 and the corpus in R4 can run in parallel. R2 depends on R1's feature version;
R3 depends on R2's labels; R5 is last. Each wave ends with `npm run verify` and a
written summary, then waits.

Ownership summary:

- Router decision layer: `server/router/**` (R1, R2, R3, R5 loader).
- Training/eval scripts and fixtures: `scripts/`, `fixtures/`, `catalog/research/`.
- Reports/decisions: `docs/reports/`, `docs/decisions/`.
- Untouched: `server/bench/**` except reading its stats modules; `src/**`
  (console frozen); auth, gateway routes.

---

## 6. Acceptance mapping

| Brief item | Proof |
| --- | --- |
| A. `--assume-available`, best available + best overall with missing key | golden CLI test with an empty key set; output snapshot |
| B. Pure gates, tested | table test per gate; property test over 500 seeded requests |
| C. Prior artifact, frozen, hashed, OOD fallback | artifact schema + hash mismatch test; OOD fixture falls back to rules; same input ⇒ same hash |
| C. Family-out + cluster-out validation | split reports in the manifest, reproduced by `npm run eval:prior` |
| D. Presets, LCB, Pareto, escalation | hand-computed scores, frontier property, escalation-only-on-verifier test |
| E. Determinism, metamorphic, injection, 200 prompts, calibration, baselines, regret | one test file per item, corpus committed, report with Brier/ECE |
| F. Ship or keep rules | `docs/decisions/0005-...` with the numbers either way |

No acceptance item is marked met without the test that proves it, and no model
quality number is claimed from mocks or from C-level priors.

---

## 7. Risks

1. **The prior may not beat rules.** Only 3/12 categories have B evidence and
   the current top-1 is 0.167. The plan budgets for "rules stay"; that is a
   successful outcome if reported honestly.
2. **Family leakage** can fake an improvement; family-out splits are mandatory,
   not optional.
3. **Weak labels dominate.** C-level priors are 93.7% of cells; metrics must be
   split by label class or the result is meaningless.
4. **Preference data** may be unusable (license) or irrelevant (assistant
   preference ≠ routing preference); it is optional and flagged.
5. **Determinism** across runtimes: floats, `Map` order, hash iteration. Sorted
   iteration and integer hashing are already the house style; the artifact hash
   test catches drift.
6. **Workers CPU** for n-grams: fixed 2^12 buckets, ≤64 grams, no per-token work.
7. **Staleness gate misread** as "model does not exist"; it applies only to
   lifecycle/price facts and only flags by default.
8. **Two artifacts** (`router-model.json`, `router-prior.v1.json`) can diverge.
   The loader chooses one and records which in the trace; the old file is
   removed only after the ship gate passes.
9. **No executor** means no measured model quality. This milestone will not
   pretend otherwise.

---

## 8. Not doing

- Training in a request handler, or any network call on the routing path.
- Embedding/vector models, new ML dependencies, or a Python trainer.
- Prompt logging (even for the corpus: prompts are fixtures, not traffic).
- Console changes, learned-router retraining UI, benchmark executor/storage
  work (separate plan), auth changes.
- Any claim that a C-level prior is a measurement.

---

## 9. Decision requested

Approve R1–R5 and the ten conflict resolutions, specifically:

1. default gate policy in §3.6 (deprecated out, evidence-D excluded from prior
   ranking only, staleness a flag unless `strictFreshness`);
2. additive `router-prior.v1.json` next to `router-model.json`;
3. the ship gate may legitimately end with "rules stay";
4. `npm run verify` (not pnpm) and no workspace migration.

On approval I start **R1 only**, run `npm run verify`, summarize, and wait.
