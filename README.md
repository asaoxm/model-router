# ModelRouter

ModelRouter suggests a suitable AI model for your task and improves your prompt. It runs on your own computer, and you use your own provider keys: it sells no model access. It has a deterministic static router, a catalog of 1,277 models across 298 providers, research-backed model profiles for 999 chat-capable models, and optional local Ollama tools. Source: [github.com/asaoxm/model-router](https://github.com/asaoxm/model-router). Test deployment: <https://staging.router.000577.xyz>.

You can browse the catalog and explain a route without any provider API key.

## New computer quick start

Use Windows with PowerShell 7. Node.js 22 LTS or newer and pnpm are required. WSL2 with Ubuntu and Ollama are optional, only for local model inference and prompt optimization.

```powershell
git clone https://github.com/asaoxm/model-router.git
Set-Location model-router
corepack enable
pnpm install --frozen-lockfile
Copy-Item .env.example .env.local
pnpm verify
pnpm dev --hostname 127.0.0.1
```

Open <http://127.0.0.1:3000/dashboard>. The checked-in catalog and static routing preview work immediately. Add provider credentials only when you want ModelRouter to send real hosted requests. Never commit `.env.local`.

For a local model, install Ollama in Ubuntu WSL2, run `ollama serve`, then pull the model you need, for example `ollama pull qwen3.5:2b`. Start Ollama before ModelRouter so the local gateway discovers its installed models. Set `PROMPT_OPTIMIZER_OLLAMA_URL=http://127.0.0.1:11434` in `.env.local` for the optional Playground prompt editor. Do not copy weights into the project. Pull the same tag and verify its digest, or transfer the Ollama model store separately when offline. See [local model portability](docs/local-model-portability.md).

## Set up prompt help

ModelRouter can improve your prompt and ask when a needed detail is missing. This runs on your own computer with [Ollama](https://ollama.com), for free. It needs about 9 GB of disk space. Run these commands in Linux or in Ubuntu on WSL2.

1. Start Ollama, then get the two standard models:

   ```bash
   ollama pull qwen3.5:2b
   ```

   ```bash
   ollama pull qwen3.5:4b-q4_K_M
   ```

2. Get [our own prompt model](https://huggingface.co/asaoxm/router-prompt-4b-v1-GGUF) (2.7 GB). It asks about far more missing details in everyday requests than the standard models: 30 of 32 against 3 of 32 in our test.

   ```bash
   mkdir -p ~/router-prompt && cd ~/router-prompt && curl -L --fail --remote-name-all https://huggingface.co/asaoxm/router-prompt-4b-v1-GGUF/resolve/main/{Modelfile,SHA256SUMS,router-prompt-4b-v1-Q4_K_M.gguf}
   ```

3. Check the download and install it. Keep the name `router-prompt:4b-v1`, because the app looks for it.

   ```bash
   sha256sum -c SHA256SUMS && ollama create router-prompt:4b-v1 -f Modelfile
   ```

4. Start ModelRouter and open Home. Type "Write a text to my team telling them the new time for Friday's standup." It should ask for the new time. The first question takes about a minute while the models load.

You can delete the `~/router-prompt` folder afterwards. Ollama keeps its own copy.

## Documentation

- [Project report, setup page and demo script](docs/report/README.md)
- [Complete setup and everyday commands](docs/run-local.md)
- [Static routing, data sources, rules, and recommendations](docs/static-routing.md)
- [Static-routing implementation internals](docs/static-routing-internals.md)
- [Project changes and remaining release gates](docs/project-history.md)
- [Local-model transfer and reuse](docs/local-model-portability.md)
- [Safe GitHub upload commands](docs/github-upload.md)
- [Documentation index](docs/README.md)

## Licence

[Apache 2.0](LICENSE). Data from others keeps its own terms, listed in [NOTICE](NOTICE). This is an independent project, not affiliated with any company or provider named in it.

---

# ModelRouter Console

A calm, Material 3 admin console for the ModelRouter gateway. Built with Next.js 16 (App Router), React 19, TypeScript strict, Tailwind v4 bound to M3 tokens, TanStack Query/Virtual, Radix Primitives, and zod.

**Local-first:** everything (console, Admin API, routing, benchmarks, SQLite storage) runs on your machine with `npm run dev`. Cloudflare Workers deployment exists but is optional and deferred; see the deployment section at the end.

The local console uses the real gateway by default. Set `NEXT_PUBLIC_USE_MOCKS=true` to use the in-browser demo fixtures.

## Quick start

[Run the project locally](docs/run-local.md) · [Run Ollama and the RouterLM pilot](docs/run-local-models.md) · [OpenRouter compatibility plan](docs/openrouter-local-parity.md)

```bash
npm install
npm run catalog:sync  # optional: refresh catalog/snapshot.json from models.dev
npm run dev           # http://localhost:3000
```

Open `/dashboard/models` to browse the gateway catalog and researched model details. Open `/dashboard/routing` and choose **Test routing** for a keyless model shortlist and task assessment.

### Screens

| Route | What it does |
| --- | --- |
| `/` | Status chip, 24 h stats with sparklines, connect snippets (curl/TS/Python), recent activity |
| `/welcome` | Three-step first run with local-runtime detection and a streaming test message |
| `/playground` | Streaming chat, model picker, compare mode (2–3 columns), "Why this model?" trace sheet |
| `/dashboard` | [The guide](docs/guide.md): from a rough idea to a ready prompt and a model, plus gateway status |
| `/dashboard/models` | Real model inventory, researched specifications, sources and provider options |
| `/models/:author/:slug` | Shareable URL that opens the catalog detail |
| `/dashboard/routing` | Policy controls and a static routing preview with three picks: best result, best value and free on this computer |
| `/activity` | Filterable log, live polling, CSV export, request detail with attempt timeline |
| `/settings/:section` | Providers · Access keys · Appearance · Data & privacy · About |
| `/login` | Admin token screen used when the gateway requires a session |
| `/dev/ui` | Every component in both themes, plus mock controls |

## Commands

```bash
npm run dev          # Next dev server on :3000 (real catalog)
npm run build        # production build
npm run start        # serve the production build on :3000
npm run typecheck    # tsc --noEmit
npm run lint         # eslint (Next + React Compiler rules)
npm test             # vitest: tokens/contrast, routing planner, formatters, components
npm run e2e          # Playwright: axe on every route (light+dark) + user flows
npm run verify       # typecheck + lint + unit tests + build
npm run catalog:export -- --format xlsx   # every model, locally (json | csv | xlsx)
npm run catalog:import-research -- <csv-directory>
npm run bench -- --help                   # benchmark runs on the local engine
npm run bench:router-smoke                 # plan the same-prompt Cloudflare comparison offline
npm run routing:init -- --style balanced --dry-run
```

Playwright needs its browser once: `npx playwright install chromium`. The landing site in `apps/web` is a separate npm project. `npm run e2e` builds it, so install its packages once with `npm run install:web`.

**Docs:** [Pick the right model and prompt for your task](docs/pick-model-and-prompt.md) walks through the guide workflow.

## Pointing at a real gateway

```bash
cp .env.example .env.local
NEXT_PUBLIC_USE_MOCKS=false
NEXT_PUBLIC_API_BASE=            # empty = same origin
NEXT_PUBLIC_ADMIN_BASE=/admin/api
```

All server state flows through `src/lib/api/queries.ts` → `src/lib/api/client.ts`, which validates every response with the zod schemas in `src/lib/api/schemas.ts`. Those schemas are the intended shared contract with the gateway; when the Hono Admin API exists, swap the fetch calls for the `hc` client without touching feature components. The mock handlers in `src/lib/mock/handlers.ts` implement the same routes, so they can be contract-tested against the same schemas.

## Backend (Admin API and benchmarks)

The portable backend lives in `server/` and is mounted by the app at `/admin/api`, `/health` and `/ready`.
It is plain Hono + Zod + Web-standard APIs, with no `node:*` import outside `server/runtime.ts` and
`server/**/local/**` (enforced by an ESLint rule).

```bash
npm run dev            # console + Admin API on :3000
curl localhost:3000/health
curl localhost:3000/ready
curl localhost:3000/admin/api/status
curl localhost:3000/admin/api/bench/suites
```

What works today:

| Area | Routes |
| --- | --- |
| Ops | `GET /health`, `GET /ready` (503 until the catalog snapshot is loaded) |
| Catalog | `GET /admin/api/models`, `/models/:id`, `/models/:id/endpoints`, `/admin/api/providers`, `/admin/api/catalog/export` |
| Public discovery | `GET /api/v1/models`, `/api/v1/models/count`, `/api/v1/providers`, `/api/v1/endpoints/zdr` |
| Routing | `POST /admin/api/routing/explain` (real plan, no upstream call) |
| Admin status and auth | `GET /admin/api/status`, `/session`, `POST /login`, `POST /logout` |
| Settings | `GET/PUT /admin/api/settings` |
| Access keys | `GET/POST /admin/api/keys`, `DELETE /admin/api/keys/:id` (SHA-256 hash stored; secret returned once) |
| Routing policy | `GET/PUT /admin/api/routing/policy`, `GET /routing/versions`, `POST /routing/restore` |
| Activity and stats | `GET /admin/api/stats?range=1h|24h|7d`, `GET/DELETE /admin/api/requests` |
| Bench suites | `GET/POST /admin/api/bench/suites`, `GET/DELETE /suites/:id`, `GET /suites/registry`, `POST /suites/import/huggingface` |
| Bench runs | `POST /runs` (`dryRun` for the estimate), `GET /runs`, `/runs/:id`, `start|pause|resume|cancel|step`, `clone`, `compare`, `items`, `export?format=json|csv` |

Benchmark engine guarantees enforced in code and tests: a run cannot be created without `budgetUsd`;
the hard cap skips the rest of a run within one step; items are leased and created idempotently so a
crashed step can repeat; pinned comparisons pass the provider and never fall back; scorers and
statistics are pure (Wilson, seeded bootstrap, exact McNemar, Holm, Pareto, oracle regret).

Set `ADMIN_TOKEN` to protect `/admin/*`. Without it, local mode accepts loopback requests only and
Workers refuse to serve admin routes at all (`MODELROUTER_RUNTIME=worker`).

### Catalog and static routing

```bash
npm run catalog:sync      # models.dev -> catalog/snapshot.json + report.md
npm run catalog:verify    # re-validate the committed snapshot
```

The committed snapshot has **202 providers, 1,711 canonical models and 7,317 endpoints**, from
[models.dev](https://models.dev) (MIT; attribution is stored in the snapshot). Prices are integer
pico-USD per token. Providers whose API needs SigV4, OAuth or an account-specific host are skipped,
because a base URL derived from a request would be an SSRF risk. Local providers (LM Studio,
Privatemode, Lynkr, Atomic Chat) are detected by a loopback host, priced at zero, and are routable
without a key — which is what makes routing work offline.

`server/router` is a pure pipeline: parse the model id (including `:free`, `:nitro`, `:floor`), expand
virtual models and tiers, resolve canonical models, apply hard constraints (provider keys, `only`,
`ignore`, tools, vision, context, `max_price`, ZDR, quantization, circuit state), then order by price,
measured latency/throughput, explicit provider order, or a seeded weighted balance. `planRoute` never
calls a provider, so `POST /admin/api/routing/explain` returns a real decision trace for the console
with no upstream traffic. Tier selection only includes models reachable with the configured keys or
local providers.

Default baselines: `router/tiny`, `router/large`, `router/rules`, plus `router/cheapest` and
`router/fastest`. Static ordering is the default; `router/best` and `strategy: auto|learned` use the
committed ranker when its artifact is present. Policy rules can be supplied in `routing.config.yaml`
(`ROUTING_CONFIG_PATH`); the Zod schema rejects unknown keys, and a partial file is merged over the
default policy instead of replacing its tiers and virtual models.

`POST /api/v1/chat/completions` (and the `/v1` alias) now plans and executes the chain. The executor
applies the retry table, provider skip on 401/402/403, per-attempt and total deadlines, streaming
pass-through, first-payload-only failover, and an in-stream error chunk after commit. OpenAI-compatible,
Google OpenAI-compatible and Anthropic adapters are wired. Successful requests update passive endpoint
statistics (TTFB, throughput, error rate), which `sort: latency|throughput`, `:nitro` and `:exacto` then
use; a cold install has no measurements and ranks missing stats last. Non-streaming usage is exact;
streaming records a prompt-side estimate and no fabricated completion count.

**Calling the API.** Create an access key in Settings → Access keys and send it as a bearer token:

```bash
curl http://localhost:3000/api/v1/chat/completions \
  -H "Authorization: Bearer $MODELROUTER_KEY" -H "Content-Type: application/json" \
  -d '{"model":"router/cascade","messages":[{"role":"user","content":"Say hi"}]}'
```

On your own computer the console's sign-in also works. Remote callers, including through a tunnel and on
Workers, need a key. A key can be limited to zero-retention providers or to local models, and can pick the
route used when an app asks for `auto` ([decision 0041](docs/decisions/0041-access-key-rules.md)).

Request history, access keys and benchmarks are stored in SQLite locally and in D1 on Workers
(`server/bench/core/migrations.ts`). Benchmarks are in [decisions 0001](docs/decisions/0001-backend-foundation.md)
and [0002](docs/decisions/0002-catalog-and-static-routing.md); request history and provider health are in
[0038](docs/decisions/0038-durable-request-history.md).

## Export the model catalog

Every model, provider option and provider can be exported locally in three ways:

1. **Models screen:** the **Export catalog** button downloads an Excel workbook of the whole catalog, not just the current filter.
2. **Settings → Data & privacy:** pick Excel, CSV or JSON, then **Export catalog**.
3. **CLI, no server needed:**

```bash
npm run catalog:export                                  # exports/modelrouter-catalog-<version>.xlsx
npm run catalog:export -- --format csv --out models.csv
npm run catalog:export -- --format json --out models.json
```

The CLI and the console both build the document through `buildCatalogExport`, so the files match. Provider keys are never included; `secretName` only names the environment variable.

## Optional: deploy to Cloudflare Workers

```bash
npm run preview      # builds .open-next/worker.js and serves it locally with wrangler
npm run deploy
```

`wrangler.jsonc` uses the custom `worker.ts` entry and the `ASSETS` binding. The Worker build stages the public catalog, research overlay, research index, and ranker under `.open-next/assets/modelrouter-data/`. Preview and deploy use the same build script. Run `npm run test:conformance` after building both targets to test them against a localhost upstream. Set the admin secret before exposing the console:

```bash
wrangler secret put ADMIN_TOKEN
```

Notes:

- The console calls same-origin `/api/v1/*` and `/admin/api/*`. Route those to the gateway from the Worker (or set `NEXT_PUBLIC_API_BASE`) and turn mocks off for the deployed build.
- With mocks on, the deploy is a fully usable demo — no gateway required.
- Put `/admin/*` behind Cloudflare Access, or rely on the built-in `ADMIN_TOKEN` session screen. The mock `/login` accepts any token of 4+ characters.
- Provider keys are write-only: the console only ever sees a masked tail. The local gateway keeps keys added in Settings in `data/provider-keys.json` (plain text, readable only by your account, git-ignored; `PROVIDER_KEYS_PATH` moves it), and environment variables come first. On Workers, Settings > Providers shows each provider's `wrangler secret put` command, such as `GROQ_API_KEY`, instead of a form.

## Architecture

```
src/
  app/                 routes, root layout, globals.css (M3 tokens + type scale)
  components/
    ui/                M3 primitives: button, field, chip, sheet, palette parts, DataList…
    shell/             rail / bottom bar / top bar, command palette, offline banner
  features/            one folder per destination (home, welcome, playground, models,
                       routing, activity, settings)
  lib/
    api/               zod contract, fetch client, TanStack Query hooks, streaming chat
    m3/                seed → light/dark role tokens, contrast helpers, seeds
    mock/              deterministic catalog + MSW handlers (browser only)
    routing/           pure planner shared by explain, test routing, and traces
    theme/             provider + pre-paint script
server/
  catalog/             normalized snapshot schema, index, loader
  core/                money (pico-USD), errors, seeded RNG, clock
  config/              Zod config precedence (env > file > defaults), worker step sizes
  router/              model refs, classifier, policy, pure routing pipeline, health, stats
  gateway/             Hono Admin API, admin store, rate limiter, spend cap, bench routes
  bench/core/          domain schemas, storage port, memory store, SQL migrations
  bench/scorers/       exact, contains, regex, numeric, choice, JSON schema, judge (+ local code exec)
  bench/stats/         Wilson, bootstrap, McNemar, Holm, Pareto, oracle regret, energy, templates
  bench/engine/        leasing, hard budget, pinning, step control, estimate
  bench/sources/       built-in 60-task suite, JSONL/CSV parsers, Hugging Face sampler
  runtime.ts           process.env wiring for the Next/Workers handlers
```

State rules: server data lives in TanStack Query with feature-scoped keys and optimistic mutations; local-only state (theme, conversation) goes through `useLocalSetting` (a `useSyncExternalStore` store, so hydration is safe); filters live in the URL.

## Design system

- **Color**: every role is generated from a seed with `@material/material-color-utilities` (M3 tonal-spot baseline). Six seeds ship; theme + seed persist in `localStorage` and the pre-paint script applies them without a flash. Success/warning roles are derived from the same generator and AA-checked in unit tests.
- **Type**: Google Sans Flex (self-hosted via Fontsource), seven M3 roles only.
- **Icons**: Material Symbols Rounded, self-hosted, filled variant for the selected nav item.
- **Layout**: window size classes at **600 px** and **840 px** (`nav:` / `exp:` Tailwind breakpoints). Rail from 600, settings list-detail from 840, bottom bar below 600. Content caps at 1120 px.
- **Accessibility**: focus ring everywhere, 44 px+ targets, labelled controls, `aria-live` streaming, reduced-motion support.

## Verification

Checked in this workspace:

- `npm run typecheck`, `npm run lint` — clean (one expected TanStack Virtual compiler warning).
- **338 unit tests**, including AA contrast for every text/background role pair across three seeds in both modes, stat functions checked against hand-computed values, scorer edge cases (`#### 1,234`, `\boxed{12}`, "I think B or C"), engine crash/resume and budget-cap tests, and Admin API contract tests.
- 27 Playwright axe scans (13 routes × light/dark + 404): **zero serious or critical violations**.
- 13 end-to-end flows: palette navigation, model filtering/detail/test, streaming + routing trace, compare, routing preset undo + test drawer + YAML rejection, activity detail/CSV/live, settings theme/privacy, providers local vs Worker, access-key one-time secret, three-step first run, compact navigation.
- 36 visual seeds (six screens × 390/720/1280 × light/dark) in `e2e/__screenshots__/`.
- Production build served by `next start` and by `opennextjs-cloudflare preview` (real workerd): home, catalog, streaming chat, and self-hosted fonts all verified.

## Known limits and deviations

- **Benchmark storage is durable locally.** Runs and suites live in SQLite (`data/bench.db`,
  `BENCH_DB_PATH` overrides); Workers use the D1 binding when one is configured and memory otherwise.
  Items run through the same router and executor as chat, costed from the serving endpoint's pricing.
  Model candidates pin their provider and disable fallbacks by default, so a comparison cannot
  silently switch serving stacks; the served endpoint is recorded on every item. The queue driver
  exists but the Worker queue handler is not wired; admin settings and access keys are still in memory.
- **The deployed Worker refuses `/admin/*` until you set a secret.** Run `wrangler secret put ADMIN_TOKEN`
  or put the routes behind Cloudflare Access; otherwise admin routes return 503 by design.
- **Code execution is local-only and not a sandbox.** It is disabled by default and warns that only
  trusted task sets should be run.
- **Initial JS is ~290 KB gzipped**, above the plan's 200 KB target. That target assumed a Vite SPA; the Next 16 + React 19 runtime is the bulk of it. Measured by gzipping the scripts referenced by the built `/` HTML. Theme generation and the command palette are already lazy-loaded.
- **Compact detail uses a bottom sheet** rather than a separate full page. The sheet pattern is used at every width; the URL still carries the selected model.
- **`/dev/ui` ships in production builds.** Remove the route if you don't want it public.
- **Mock auth is localStorage-based**; the real httpOnly session cookie belongs to the gateway. Mock provider keys are likewise stored in localStorage and never leave the browser.
- **Advanced YAML covers the policy subset Simple shows** (preset, fallbacks, rules) and is validated with the same zod schema before saving. Unknown YAML keys are not round-tripped.
- **Lighthouse was not run** in this environment; performance is unverified beyond the JS measurement above.
- Mock data is deterministic per load; mutations (routing, settings, keys, runtime) persist in `localStorage` and can be reset from `/dev/ui`.
