# ModelRouter, Plan 3: Backend Completion and Benchmarking

Finishes the backend (Admin API, probes, limits, scheduling, ops) and adds **benchmarking** as a first-class feature in the engine, the CLI, and the console. TypeScript only. Runs on Cloudflare Workers and fully locally.

---

## 0. Relationship to the other plans

- `docs/PHASE1_PLAN.md`: gateway core, catalog, adapters, static router. **Amendment A1:** its M8 (eval harness) is **superseded by BM1 to BM6 here**. Build the benchmark engine once, here.
- `docs/FRONTEND_PLAN.md`: the console. **Amendment A2:** Benchmarks becomes the fifth top-level destination (Home, Playground, Models, Routing, **Benchmarks**). **Activity becomes a tab on Home** (URL `/activity` stays and highlights Home). This keeps the "five destinations" rule.
- B-M10 (Admin API) from the frontend plan is refined in section 2.1 below.
- Everything in `AGENTS.md` still applies. Benchmark code that runs in the Worker lives in portable packages (Web-standard APIs only).

**Prerequisites:** gateway core milestones M1, M3, M4, M5, M6 from the Phase 1 plan (types, adapters, router, gateway app, storage). The agent must audit the repo against those acceptance criteria before starting and report gaps.

## 1. What this plan adds

| Area | Deliverable |
|---|---|
| Admin | Complete Admin API: settings, policy versions, access keys, stats |
| Stats | Passive per-endpoint latency and throughput stats so `sort: latency/throughput` and `:nitro` are real; optional cheap probes |
| Jobs | Scheduled catalog refresh, retention cleanup, probes (Cron Triggers on Workers, timers locally) |
| Limits | Per-access-key rate limits and soft monthly spend caps |
| Ops | `/health`, `/ready`, structured logs, optional `/metrics` |
| Benchmarks | Task sets, scorers, run engine, statistics, routing evaluation, Admin API, CLI, console UI |

Out of scope here: billing and credits, embeddings, inbound Anthropic API, learned routing (Phase 2), team accounts, a public leaderboard.

## 2. Backend completion

### 2.1 Admin API (B10)
Implements section 8 of the frontend plan, plus:
- **Settings store:** key-value with Zod schemas per key (logging, prompt storage, retention, probe budget, code-exec opt-in, HF token). Workers: D1 table `settings`. Local: SQLite `settings`.
- **Policy versions:** table `policy_versions (id, createdAt, yaml, note)`. `PUT /routing/policy` validates, stores a version, and activates it. Workers cache the active policy in KV (`config:policy`) with a version number; each isolate checks the version at most every 30 s.
- **Access keys:** table `api_keys (id, name, hash, prefix, createdAt, lastUsedAt, rateLimitPerMin?, monthlyCapUsd?, revokedAt?)`. Store only a SHA-256 hash and the first 8 characters for display. Secret returned once on creation.
- **Auth:** as in the frontend plan: local binds to `127.0.0.1`; Workers require Cloudflare Access or `ADMIN_TOKEN`, and **refuse to serve `/admin/*` if neither is configured**.
- **Stats endpoint:** aggregates over `request_log` with pre-bucketed hourly rollups (table `stats_hourly`) written at log time, so the Worker never scans the full log for a dashboard card.
- **Accept:** contract tests on both runtimes; Zod schemas shared with the console and MSW mocks; no route ever returns a stored provider key or access-key secret.

### 2.2 Endpoint stats and probes (B11)
- **Passive first (default, free):** after every real request, update per-endpoint EWMAs of TTFB, tokens per second, error rate in `endpoint_stats`. The router's `sort: latency|throughput` and `:nitro` read these. Missing stats rank last, never first.
- **Probes (opt-in):** a tiny request (`max_tokens` about 8) to routable endpoints on a schedule. **Default: only free-priced and local endpoints.** Paid endpoints are probed only when the user enables it and sets a **daily probe budget in USD**; the job stops when the budget is spent. Probes are logged with `kind = 'probe'` and excluded from user-facing activity.
- Stats carry `sampleCount` and `updatedAt`; the UI shows "not enough data" below 10 samples.
- **Accept:** unit tests for EWMA math; router golden tests with stats fixtures; probe budget cap test.

### 2.3 Scheduled jobs (B12)
`ScheduledJob` port in core: `{ id, schedule, run(ctx) }`. Jobs: `catalog.refresh` (daily, writes a diff report: added, removed, price changes), `logs.retention`, `stats.rollup-compact`, `probes.run`.
- **Workers:** Cron Triggers call `scheduled()` which dispatches to jobs. Jobs must finish within limits; chunk large work and checkpoint progress in D1.
- **Local:** an in-process timer scheduler starts with the server.
- **Accept:** each job is idempotent and testable by calling `run()` directly; catalog diff is shown in Settings > About.

### 2.4 Access-key limits (B13)
- Per-key requests per minute: Workers use the Rate Limiting binding (or a Durable Object if you need precision); local uses an in-memory token bucket behind the same `RateLimiter` port.
- Soft monthly spend cap from logged cost: when exceeded, return an OpenAI-style error (HTTP 402 or 429 with a clear message) and surface a banner in the console. It is a guardrail on your own provider spend, not billing.
- **Accept:** limiter port tests; end-to-end test with the `openai` SDK receiving a readable error.

### 2.5 Observability and config (B14)
- `GET /health` (process alive), `GET /ready` (storage reachable, catalog loaded). Structured JSON logs with request id; redaction per `AGENTS.md`. Optional `/metrics` (Prometheus text) behind admin auth.
- One config precedence everywhere: environment, then `modelrouter.config.yaml` (local) or KV `config:*` (Workers), then defaults. Zod-validated at load; local hot-reloads the file.
- **Accept:** `/ready` fails when storage is down; config precedence unit tests.

## 3. Benchmarking

### 3.1 Goals
1. Let you compare **any models in the catalog, and any routing style**, on tasks you choose, with honest statistics.
2. Answer the project's core question: **how much quality is kept, and how much cost, latency and energy is saved, versus always using the large model.**
3. Work identically from the CLI and the console, locally and on Workers.
4. Make runs **reproducible, resumable, cheap to start, and impossible to run up a surprise bill.**

### 3.2 Concepts
| Term | Meaning | UI word |
|---|---|---|
| Suite | Named set of tasks with scoring specs | Task set |
| Task | One prompt plus expected answer or rubric | Task |
| Scorer | How a task is graded | How it's graded |
| Run | Suite x models x settings x repeats | Benchmark |
| Item | One (task, model, repeat) execution | (task result) |
| Judge | A model that grades free-form answers | AI grader |
| Candidate | A model or routing style being evaluated | Model |

### 3.3 Data model

```ts
interface Suite { id; name; description; source: 'builtin'|'upload'|'huggingface'|'manual';
  license?: string; attribution?: string; contentHash: string; taskCount: number; createdAt }
interface Task { id; suiteId; index: number; category: 'code'|'math'|'reasoning'|'knowledge'|'summarization'|'general';
  messages: ChatMessage[];                  // what is sent
  scorer: ScorerSpec;                       // see 3.5
  expected?: unknown;                       // gold answer if any
  meta?: Record<string, unknown> }
interface RunConfig { suiteId; taskLimit?: number; sampleSeed: number;
  candidates: Candidate[];                  // model id or virtual router id
  pinProvider: boolean;                     // default true
  temperature: number;                      // default 0
  maxTokens: number; repeats: number;       // default 1
  concurrency: number; perProviderConcurrency: number;
  budgetUsd: number;                        // hard cap, required
  judge?: { model: string; rubricId: string } }
interface RunManifest { catalogVersion; gatewayVersion; policyVersion; suiteHash; configHash; startedAt; endpointsServed: Record<string,string[]> }
```

Tables: `bench_suites`, `bench_tasks`, `bench_runs (id, status, config, manifest, summary, spendUsd, createdAt, startedAt, finishedAt)`, `bench_items (id, runId, taskId, candidate, repeatIdx, state, leasedUntil, attempts, output, finishReason, endpointId, providerServed, ttfbMs, totalMs, tokensIn, tokensOut, costPico, error, score, scoreDetail, judgeCostPico, requestLogId)` with a **unique key (runId, taskId, candidate, repeatIdx)** for idempotent creation, and `bench_judgments` for judge outputs. Outputs are truncated at 32 KB by default.

Benchmark content (prompts and outputs) is stored because it is the dataset you asked to create. It is **independent of `LOG_PROMPTS`**; the gateway request log for benchmark calls stores only a link (`requestLogId`), not a second copy of the content.

### 3.4 Task sources
1. **Built-in smoke suite:** about 60 author-written tasks across the six categories, each with an unambiguous scorer. Ships in the repo; license is yours.
2. **Your own file:** JSONL or CSV upload (limits: 5 MB, 10,000 tasks). Fields: `prompt` or `messages`, optional `expected`, optional `category`, optional `scorer`. If no scorer is given, the wizard asks: exact match, contains, or AI grader with a rubric.
3. **Paste prompts:** one prompt per line; graded by AI grader or "no grading" (compare outputs, speed and cost only).
4. **Hugging Face import (sampling):** uses the public dataset viewer `/rows` endpoint (`https://datasets-server.huggingface.co/rows?dataset=...&config=...&split=...&offset=...&length=...`). Verified constraints: no setup needed for public datasets, **at most 100 rows per request**, and private or gated datasets need authentication (support an optional HF token in settings). Treat it as a **sampling tool, not a bulk downloader**: default sample 100 tasks, cap 500, deterministic seeded offsets, polite delay between requests, cache the sampled suite locally so it is fetched once. Only this host is allowlisted (SSRF rule).
   Starter registry (verify dataset IDs, configs and licenses at implementation time; these are best knowledge):
   | Name | HF dataset | Category | Scorer |
   |---|---|---|---|
   | Grade-school math | `openai/gsm8k` (`main`) | math | numeric |
   | Knowledge (MMLU) | `cais/mmlu` (`all`) | knowledge | multiple choice |
   | Science questions | `allenai/ai2_arc` (`ARC-Challenge`) | reasoning | multiple choice |
   | Python functions | `openai/openai_humaneval` | code | code execution (local only) |
   Store `license` and `attribution` on each suite and show them in the UI.
5. **Caveat shown in the UI:** public benchmarks may be in a model's training data (contamination). Your own tasks are the most meaningful signal.

### 3.5 Scorers (`packages/bench/scorers`, portable)
Each scorer is a pure function `(task, output) => { score: 0..1, detail }` except judge and code execution, which are effectful.

| Scorer | Use | Notes |
|---|---|---|
| `exact` | short answers | Normalize case, whitespace, punctuation, leading articles |
| `contains` / `regex` | keywords, formats | Case option |
| `numeric` | math | Extract the final number (handle `#### 42`, commas, `\boxed{}`, units); tolerance option |
| `choice` | multiple choice | Extract a letter from patterns like "Answer: B", "(B)", final standalone letter; reject ambiguous multi-letter answers as wrong |
| `json-schema` | structured output | Validate against a schema; score 1 if valid |
| `judge` | free-form | See below |
| `code-exec` | code | **Local only.** Runs generated code plus tests in a child process with timeout and memory limits. **Disabled by default** and enabled by an explicit setting. It is not a security boundary: warn "only run datasets you trust". Unavailable on Workers; the UI shows why |

**AI grader (judge):**
- Rubric templates (correctness, helpfulness, faithfulness-to-source for summaries, instruction-following) with a fixed JSON output: `{ "score": 1-5, "pass": boolean, "rationale": string }`. Temperature 0. Parse failures count as a retry, then as a judge error (excluded from the score, counted and shown).
- **Self-grading guard:** the judge model may not be one of the candidates unless the user overrides, and the override shows a warning (models favor their own style).
- Pairwise mode (A vs B) swaps answer order and averages to reduce position bias.
- Judge cost and latency are tracked separately and **included in the run's spend and budget**.

### 3.6 Engine (`packages/bench/engine`, portable)

**Run state machine:** `draft -> ready -> running <-> paused -> completed | cancelled | failed`. Item states: `pending -> leased -> done | failed -> (retry) pending | skipped`.

**Estimate before running:** for each candidate, `tasks x (avg prompt tokens + max output tokens estimate) x catalog price`, plus judge cost. Show "about $X, about Y minutes" and require explicit confirmation. The user-set `budgetUsd` is a **hard cap**: when spend (provider-reported usage times price) reaches it, remaining items are marked `skipped` and the run completes as "stopped at budget", with partial results clearly labeled.

**Execution path:** the engine calls the gateway's in-process `execute()` (no HTTP self-call, no double logging) with `{ benchItemId, pin }`.
- **Fair comparison:** by default `pinProvider = true`: the request uses `provider.only = [chosen provider]` and `allow_fallbacks = false`, so a silent switch to another provider (maybe quantized) cannot corrupt a comparison. Router candidates (e.g. `router/rules`) are the exception: they route normally and the serving endpoint is recorded per item.
- Same prompts, same `temperature` (default 0), same `max_tokens`, same system prompt for every candidate. Record the endpoint and quantization actually served.

**Claiming and leasing:** a step atomically claims up to K pending items (`UPDATE ... SET state='leased', leasedUntil=now+lease WHERE state='pending' ... RETURNING`; SQLite and D1 both support this). Expired leases return to `pending`. Creating items is idempotent via the unique key, so a crashed step is safe to repeat. Per-provider concurrency caps prevent 429 storms; 429s back off using `Retry-After`, then retry up to 3 times.

**Schedulers** (`JobScheduler` port; the same engine, three drivers):
1. **InProcess (local):** a loop with the configured concurrency. Survives restarts by resuming leased or pending items.
2. **ClientDriven (works everywhere, zero extra infrastructure):** the console calls `POST /bench/runs/:id/step` repeatedly while the page is open; the UI shows "Keep this tab open until the benchmark finishes". This is the safe default on Workers.
3. **Queue-driven (Workers, background):** a Queue message `{ runId }`; the consumer runs a step and re-enqueues if work remains. Cloudflare documents a 15-minute limit for Queue consumers, Durable Object alarms and Cron Triggers; Workflows allow unlimited wall time per step. Verify plan availability for Queues and Workflows before choosing; the ClientDriven driver is the fallback.

**Workers limits to design for (verified):**
- **Free plan: 50 external subrequests per invocation** (1,000 to Cloudflare services); **paid: 10,000 by default**. Each benchmark item is one external subrequest (two with an AI grader). So a step uses **K = 20 items on Free** (judge-safe), and up to a few hundred on Paid. K is a setting derived from the plan.
- Free plan also has a daily request cap (100,000), so the console's polling must be gentle (2 to 5 s while a run is open, none when hidden).
- **Never compute heavy statistics in a request handler** (Free CPU is 10 ms). Statistics are computed at finalization and incrementally cached in `bench_runs.summary` (section 3.7).

**Control:** pause (stop claiming), resume, cancel (leased items finish; the rest become `skipped`), **clone** ("Run again" copies the config), delete.

**Determinism:** task sampling uses `sampleSeed`; the manifest records everything needed to reproduce a run. Provider-side nondeterminism is acknowledged: `repeats > 1` runs the same item multiple times and reports variance.

### 3.7 Metrics and statistics (`packages/bench/stats`, portable, pure)

Per item: score, TTFB, total latency, tokens in/out, tokens per second, cost, finish reason, error, endpoint served, fallback count.

Per candidate (stored in `bench_runs.summary`):
- **Quality:** mean score; for pass/fail tasks a **Wilson 95% interval**; for graded scores a **bootstrap 95% interval** (seeded RNG, about 2,000 resamples).
- **Speed:** median and p95 of TTFB and total latency; median tokens per second.
- **Cost:** total, **cost per 1,000 tasks**, and **cost per correct answer**.
- **Reliability:** error rate, timeout rate, average attempts.
- **Estimated energy:** `tokens x Wh-per-1k-tokens` from a configurable table by model size class. **Always labeled "estimate"**; the table and its caveat are visible in Setup. Measured energy for local models is a later extension.
- **Best value:** on the quality-vs-cost Pareto frontier.

**Comparisons:** paired by task. Pass/fail: **McNemar exact test** on discordant pairs. Graded: paired bootstrap on score differences. Report the difference with its interval. When several candidates are compared with a baseline, apply a Holm correction. The UI says "clearly better" only when the adjusted p-value is under 0.05; otherwise it says **"no clear difference"**. Summary sentences come from deterministic templates, not an LLM.

**Sample-size guidance** shown in the wizard: with fewer than about 50 tasks, intervals are wide; the results page says so rather than implying precision.

### 3.8 Routing evaluation (the project's headline result)

When a run includes routing styles (e.g. `router/tiny`, `router/large`, `router/rules`) the results page adds a **Routing report**:
- **Quality retained** = router score / Large-only score.
- **Cost saved** = 1 - router cost / Large-only cost; same for median latency and estimated energy.
- **Oracle:** for each task, among all evaluated models, the **cheapest model whose score meets the threshold** (default: full marks for pass/fail, 0.8 for graded); if none meets it, the highest scorer (ties: cheapest).
- **Oracle regret:** average extra cost versus the oracle, and average quality shortfall versus the oracle.
- **Routing accuracy:** share of tasks where the router's served model is the oracle model or one in the same size class.
- **Pareto plot:** quality vs cost and quality vs latency, with the frontier drawn.
- Headline sentence template, shown only when supported by the intervals: "Rules routing kept 96% of Large-only quality at 41% of the cost."
These same outputs become labels for Phase 2 router training (export as JSONL).

### 3.9 Admin API and CLI

Admin API (under `/admin/api/bench`, shared Zod schemas, Hono RPC):

| Route | Purpose |
|---|---|
| `GET/POST /suites`, `GET /suites/:id`, `DELETE /suites/:id` | list, create (manual or upload), view, delete |
| `POST /suites/import/huggingface` | sample a dataset into a suite |
| `GET /suites/registry` | starter registry |
| `POST /runs` with `dryRun: true` | validate config and return the estimate |
| `POST /runs` | create (state `ready`) |
| `GET /runs`, `GET /runs/:id` | list; detail with progress, spend, summary |
| `POST /runs/:id/start | pause | resume | cancel | step` | control; `step` is for ClientDriven |
| `GET /runs/:id/items` | cursor-paginated items with filters (wrong, errors, disagreements) |
| `GET /runs/:id/export?format=json|csv` | results; JSON includes the manifest |
| `POST /runs/compare` | paired comparison of two candidates in a run |
| `POST /runs/:id/clone`, `DELETE /runs/:id` | clone, delete |

CLI parity, using the same engine: `modelrouter bench suites`, `bench run --suite <id|file> --models a,b,router/rules --budget 2.00`, `bench status <id>`, `bench compare <id> a b`, `bench export <id>`. The CLI uses InProcess scheduling.

### 3.10 Safety, privacy, cost controls
- **Budget required.** No run starts without `budgetUsd`. The wizard defaults it to 1.5x the estimate.
- **Data leaves your machine:** the review step lists which providers will receive the task prompts ("Prompts will be sent to: ..."). Local-only candidates send nothing out.
- HF import is host-allowlisted; uploads are size-limited and parsed defensively; task text rendered in the UI is escaped (never HTML-injected).
- Code execution is local, opt-in, and labeled as not a security boundary.
- Never display provider keys; judge and candidate outputs may contain sensitive text, so benchmark data respects the same delete and export controls as logs (Settings > Data & privacy gets "Delete benchmark data").

## 4. Frontend: Benchmarks (amendment to the frontend plan)

**Navigation:** fifth destination "Benchmarks" (icon: `monitoring` or `speed`, Material Symbols). Activity moves to a tab on Home: Overview, Activity. Routes: `/benchmarks`, `/benchmarks/new`, `/benchmarks/:id` (tabs via `?tab=results|tasks|setup`). Command palette gains "New benchmark" and run names.

**UI vocabulary additions:** Suite = Task set; Run = Benchmark; Scorer = How it's graded; Judge = AI grader; Pareto = Best value; interval = "plus or minus".

### 4.1 Benchmarks list `/benchmarks`
```
┌──────────────────────────────────────────────────────────────┐
│  Benchmarks                                [ New benchmark ] │
│  ┌ Math check ──────────────┐ ┌ Routing styles ───────────┐  │
│  │ ● Completed · 3 models   │ │ ◔ Running · 62%           │  │
│  │ Best value: model-b      │ │ $0.31 of $1.20            │  │
│  └──────────────────────────┘ └───────────────────────────┘  │
└──────────────────────────────────────────────────────────────┘
```
Cards show status, models count, best-value model, spend. Empty state: "Compare models on your own tasks" and **New benchmark**.

### 4.2 New benchmark (three steps, full page with stepper)
1. **Choose tasks.** Cards: Quick check (60 built-in tasks), Math, Knowledge, Science, Coding (marked "needs local mode" on Workers), **Your own file or prompts**. Each card shows task count, how it's graded, and license. "Import from Hugging Face" lives under a small Advanced link.
2. **Choose models.** Search and select up to six. A group on top: **Routing styles** (Balanced, Cheapest, Fastest, Tiny, Large) so you can benchmark the router itself. Each selected model shows its provider and price. Switch: "Use only the selected provider (recommended, keeps results comparable)", on by default. A helper chip: "Add Small, Medium and Large for a routing report".
3. **Review and run.** A large estimate ("About $0.84, around 6 minutes"), a **spending limit** field (default 1.5x), a slider for how many tasks (25, 50, 100, All), and the list of providers that will receive prompts. Advanced (collapsed): repeats, temperature, max tokens, concurrency, AI grader model. Primary button **Run benchmark**. On Workers without Queues, a notice: "Keep this tab open until it finishes."

### 4.3 Benchmark page `/benchmarks/:id`
```
┌──────────────────────────────────────────────────────────────┐
│ ← Math check · 100 tasks     ● Completed        [Run again]  │
│   Results     Tasks     Setup                                │
│ Model B scored 3 points lower than A but costs 78% less.     │
│ Model        Score       Cost per 1K   Speed    Errors       │
│ model-a      91% ±6      $4.20         2.1 s    0          ★ │
│ model-b      88% ±6      $0.92         1.1 s    0   Best value│
│                                                              │
│ Score │          ● A         [ Cost | Speed ]                │
│       │     ● B   (best-value line)                          │
│       └───────────────────────── Cost                        │
│ [ Compare A and B → ]                                        │
└──────────────────────────────────────────────────────────────┘
```
- While running: progress bar, items done, ETA, **spend vs limit**, **Pause** and **Cancel**. Partial results are shown and labeled "In progress".
- **Results (default):** one summary sentence, one leaderboard (six columns max: Model, Score with plus or minus, Cost per 1K tasks, Speed, Errors, a badge), one scatter chart (hand-written SVG) with a Cost or Speed toggle and the best-value line. Estimated energy is a column option under a column picker and always says "estimate".
- **Routing report card** appears when routing styles are included: quality retained, cost saved, latency saved, oracle regret, routing accuracy, in plain words, plus the headline sentence.
- **Compare A and B:** a side sheet with the paired difference and its margin, then **Where they differ**: tasks one got right and the other got wrong.
- **Tasks tab:** virtualized list with filter chips (All, Any wrong, They differ, Errors). A row opens a side sheet: the prompt, the expected answer, each model's output, its score, time, cost, and the AI grader's reasoning.
- **Setup tab:** configuration, the reproducibility manifest, license and attribution, estimate caveats, **Export** (JSON, CSV), **Run again**, **Delete**.
- States follow the frontend plan: skeletons, one-sentence empty states, inline retry banners, destructive confirmation dialogs.

### 4.4 Integrations
- **Routing page:** a secondary button **Evaluate this routing style** creates a benchmark with the three baselines preselected, then lands on the Routing report.
- **Model detail (Models):** button **Benchmark this model** preselects it; a small "Benchmarks" section lists the most recent scores by task set.
- **Settings > Data & privacy:** "Delete benchmark data". **Settings > Providers/Advanced:** HF token field, and the code-execution opt-in (local only).

### 4.5 Frontend milestones
- **FB1 (M):** list, empty state, and new-benchmark wizard against mocks (estimate math in a shared package).
- **FB2 (L):** run page: live progress and ClientDriven stepping, leaderboard, scatter chart, summary sentence.
- **FB3 (M):** Tasks tab and task detail sheet; compare sheet.
- **FB4 (M):** Routing report card, integrations from Routing and Models.
- **FB5 (S):** Home tab restructure (Overview, Activity), nav update, a11y and visual regression for all new routes.
- **Accept (all):** works fully against MSW mocks first; then real API; axe zero serious violations; screenshots at 390, 720, 1280 px in light and dark; the three-step wizard and "one table plus one chart" results rule are verified in the PR checklist.

## 5. Milestones and parallel workstreams

Sizes: S small, M medium, L large. Each workstream owns its folder.

| ID | Milestone | Size | Owns | Needs |
|---|---|---|---|---|
| B10 | Admin API (settings, policy versions, keys, stats rollups) | M | `packages/gateway/admin` | M5, M6 |
| B11 | Endpoint stats, optional probes | M | `packages/router/stats`, jobs | M4, M6 |
| B12 | Scheduled jobs (Cron and local timers) | S | `packages/jobs`, `apps/*` wiring | B10 |
| B13 | Access-key limits | S | `packages/gateway/limits` | B10 |
| B14 | Observability and config | S | `packages/core/config`, gateway | M5 |
| BM1 | Bench domain, schemas, storage, migrations | M | `packages/bench/core`, `storage-*` | M1, M6 |
| BM2 | Task sources: built-in suite, upload parsers, HF importer | M | `packages/bench/sources` | BM1 |
| BM3 | Scorers including judge and local code-exec | L | `packages/bench/scorers` | BM1 |
| BM4 | Engine: leasing, budgets, pin, three schedulers | L | `packages/bench/engine` | BM1, M5 |
| BM5 | Stats: intervals, paired tests, Pareto, oracle regret, energy estimate | M | `packages/bench/stats` | BM1 |
| BM6 | Bench Admin API and CLI | M | `packages/gateway/admin/bench`, `apps/cli` | BM2 to BM5, B10 |
| FB1 to FB5 | Benchmarks UI | see 4.5 | `apps/console/src/features/benchmarks` | BM1 mocks, F0 to F2 |
| V1 | Validation suite and end-to-end | M | `tests/e2e`, `packages/bench/validation` | all |

**Waves:** (1) BM1, B14. (2) in parallel: BM2, BM3, BM4, BM5, B10, B11, FB1 (mocks). (3) B12, B13, BM6, FB2 to FB4. (4) FB5, V1, integration.

**Acceptance per milestone:**
- **BM1:** migrations apply on SQLite and D1; unique-key idempotency test; storage contract tests pass on memory, SQLite and Miniflare D1.
- **BM2:** built-in suite validates against schemas; CSV and JSONL fuzz tests; HF importer tested against recorded fixtures (and one optional live test), respects the 100-row page limit, seeded sampling is reproducible.
- **BM3:** table-driven tests per scorer including nasty cases (`#### 1,234`, `\boxed{12}`, "I think B or C", trailing text, empty output); judge parser tests with malformed JSON; self-grading guard test; code-exec timeout and memory tests (local only).
- **BM4:** crash-and-resume test (kill mid-run, restart, no duplicate items, no lost items); budget cap stops a run within one step's worth of items; pin test (a mock that fails the primary proves no fallback happens when pinned); pause, cancel and clone; ClientDriven stepping respects K; per-provider concurrency cap test.
- **BM5:** statistical functions checked against known values (reference tables and a few worked examples computed independently); seeded bootstrap reproducible; Holm correction test; oracle regret on a hand-built fixture with a known answer; summary-sentence templates never claim significance without it.
- **BM6:** API contract tests; CLI end-to-end against a mock upstream; export round-trips.
- **B10 to B14:** as listed in section 2.
- **V1:** (a) a **known-answer validation**: a mock provider with fixed accuracy per "model" (for example 90%, 70%, 40%) and fixed prices; run the engine; the reported scores, costs, Pareto set, oracle and regret must equal values computed by hand. (b) End-to-end: console wizard to finished benchmark on local and via `wrangler dev`. (c) A real smoke run on 2 to 3 cheap or local models with a $0.50 budget cap.

## 6. Definition of done

1. From the console, a user can create a benchmark in three steps, see an estimate, run it, pause or cancel it, and read a results page with leaderboard, chart, and honest margins, on both local and a deployed Worker.
2. The same benchmark runs from the CLI with identical results.
3. A routing benchmark (Tiny-only, Large-only, rule-based, and the models they use) produces the Routing report: quality retained, cost, latency and estimated-energy savings, Pareto frontier, oracle regret.
4. Runs are resumable after a crash and never exceed their budget by more than one step's worth of items.
5. Comparisons are paired and say "no clear difference" when that is what the data show.
6. Validation suite V1 passes; stats and scorer tests pass.
7. Every run exports a manifest that makes it reproducible.
8. Sessions, keys, and benchmark data respect the privacy rules in `AGENTS.md`.

## 7. Risks and honest caveats

- **Cost.** Benchmarks spend real money. The estimate, the mandatory limit, and the pause control are not optional features; do not weaken them.
- **Provider variability.** Same model name, different quantization or serving stack per provider. Pinning the provider and recording what was served is the mitigation. Results describe *that provider's offering at that time*.
- **Small samples mislead.** The UI must show intervals and say when they are wide.
- **LLM judges are biased** (self-preference, position, verbosity). Guard, swap, and label judge-scored results as such.
- **Public datasets may be contaminated** and some are gated or restrictively licensed. Show license and attribution; verify before bundling anything.
- **Workers Free plan** needs small steps (20 items per invocation) and the ClientDriven driver; paid plus Queues or Workflows is the comfortable setup. Verify Queue and Workflow availability on your plan before relying on them.
- **Code execution** is local-only and not sandbox-grade; do not run untrusted datasets.
- **Energy figures are estimates** from a coefficient table, not measurements. Keep the label.
- **Probes cost money** on paid endpoints; they are opt-in with a daily USD cap.
