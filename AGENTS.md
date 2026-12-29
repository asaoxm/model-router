# ModelRouter: Agent Rules

OpenRouter-compatible multi-model gateway with a static router.
It is **local-first**: it runs fully on the owner's machines, and a Cloudflare Tunnel exposes it when it must be online.
Running on Cloudflare Workers is no longer a requirement for new work (owner's decision, 2026-12-29,
[decision 0050](docs/decisions/0050-local-first-any-language.md)).
Before any task, read `docs/PHASE1_PLAN.md` and work only on the milestone you were assigned.

## Non-negotiables

- Use the language that suits the job: TypeScript for the gateway and console, Python for training and data work, Rust or
  another language where speed needs it. Prefer built-in and well-kept libraries. Don't rewrite working code only to change its language.
- TypeScript code: `strict`, ESM, pnpm workspaces, Node >= 22.
- **Portable core** (existing packages; new local-only features don't need to fit it). `packages/core`, `catalog-schema`, `adapters`, `router` use Web-standard APIs only
  (`fetch`, `Request`/`Response`, Streams, `crypto.subtle`, `URL`).
  No `node:*`, no `cloudflare:*`, no `process.env`, no `fs`. Enforced by a lint rule and a test.
  Env and secrets are passed in as arguments or ports.
- Runtime-specific code lives only in `apps/local`, `apps/worker`, and `packages/storage-*`.
- Hono for HTTP. Zod only at boundaries (config load, catalog load, request body). Never in a per-token hot path.
- **Streaming is pass-through.** Never buffer a full response. No per-chunk `JSON.parse` unless an adapter must translate.
- Money: no float arithmetic for totals. Prices are integer pico-USD per token internally.
- Never log prompts, completions, or API keys. Prompt logging only when `LOG_PROMPTS=true`. Redact `authorization`, `x-api-key`, and any header or field containing `key`.
- Forward only an allowlist of inbound headers upstream.
- No request-supplied base URLs (SSRF). Providers come from catalog or config only.
- **Public-API-only compatibility.** Match OpenRouter's documented, publicly observable API behavior.
  Do not scrape private or internal endpoints, and do not copy their code, assets, or proprietary data.
- Routing is deterministic given (request, catalog snapshot, config, RNG seed). Every router stage is a pure function with unit tests.

## Workflow

1. For each milestone: write a short implementation plan, implement, run `pnpm verify`, then summarize what changed.
2. `pnpm verify` = typecheck + lint + test + build. It must pass before you say a milestone is done.
3. Stay inside the packages your milestone owns. If you must change a shared interface, add a note to `docs/decisions/NNN-title.md`.
4. If the spec is unclear, check `docs/openrouter-compat-matrix.md`. If still unclear, choose the simplest OpenAI-compatible behavior and record it in `docs/decisions/`.
5. Conventional commits, small and frequent.
6. Never mark acceptance criteria as met without running the test that proves it.

## Commands

```
pnpm install
pnpm verify              # typecheck + lint + test + build
pnpm catalog:sync        # fetch sources -> normalize -> catalog/snapshot.json + report
pnpm dev:local           # Node server on :8787 with SQLite
pnpm dev:worker          # wrangler dev (workerd) on :8787
pnpm test:conformance    # same suite against local and worker
pnpm bench               # eval harness
```

## Layout

```
apps/local  apps/worker  apps/cli  apps/console
packages/core  catalog-schema  catalog  adapters  router  gateway  ui
         storage-memory  storage-sqlite  storage-cloudflare  bench  jobs
catalog/  (snapshot.json, overrides/*.yaml, report.md)
docs/  (PHASE1_PLAN.md, FRONTEND_PLAN.md, BACKEND_BENCHMARK_PLAN.md, openrouter-compat-matrix.md, decisions/)
```

## Style

- Named exports. Small files. Typed `GatewayError` with an OpenAI-style error code.
- Tests live beside source as `*.test.ts`. Recorded SSE fixtures go in `fixtures/`.
- Prefer boring, explicit code over clever abstractions.

## Frontend (`apps/console`, `packages/ui`)

Read `docs/FRONTEND_PLAN.md` before any UI work. It adds `apps/console` and `packages/ui`.

- React 19 + Vite + strict TypeScript. Material 3 **baseline** tokens with our own components on Radix Primitives. Do not add `@material/web` or a second UI kit.
- Never hard-code colors, radii, spacing, or font sizes. Use the M3 CSS variables and the type roles in the plan.
- Fonts and icons are self-hosted (Fontsource, `material-symbols`). No CDN assets: the console must work offline.
- Simplicity rules are enforced in review: 5 top-level destinations, one filled button per screen, at most 6 table columns, settings save instantly with Undo, no modal on a modal, every empty state has one sentence and one button.
- Use the UI vocabulary table in the plan (for example "Provider option", not "endpoint").
- All server data goes through TanStack Query and the typed Hono RPC client. Build mock-first with MSW; mocks must be verified against the shared Zod schemas.
- Accessibility is a merge gate: keyboard operable, visible focus, 48 dp targets, AA contrast, zero serious axe violations, `prefers-reduced-motion` respected.
- Never render provider keys. Keys are write-only. Prompt content is shown only when prompt logging is on.
- After each milestone, open the app in the browser and screenshot at 390, 720 and 1280 px, light and dark, and compare with the wireframes.

## Benchmarking and jobs (`packages/bench`, `packages/jobs`)

Read `docs/BACKEND_BENCHMARK_PLAN.md` before any benchmark, stats, scheduler, or Admin API work. It supersedes the old M8 in the Phase 1 plan.

- `packages/bench` is portable (Web-standard APIs only). Scorers, stats, and the engine are pure or port-based. Code execution lives only in a local-only adapter, off by default.
- **Money safety:** a benchmark run cannot start without `budgetUsd`, and the hard cap must stop the run. Never weaken the estimate, the cap, or pause and cancel.
- **Fair comparison:** benchmark requests pin the provider and disable fallbacks by default. Record the endpoint actually served for every item.
- **Workers limits:** a step handles at most K items (20 on the Free plan, because of 50 external subrequests per invocation). Never compute heavy statistics in a request handler; compute at finalization and cache in `bench_runs.summary`.
- **Statistics:** Wilson and seeded-bootstrap intervals, McNemar exact for paired pass/fail, Holm correction. UI text may claim "clearly better" only when the adjusted p-value is under 0.05; otherwise "no clear difference". Summary text comes from templates, not an LLM.
- **Judge:** the AI grader may not be a candidate unless the user overrides. Judge cost counts toward the budget.
- **Imports:** only allowlisted hosts (Hugging Face dataset viewer). Respect its 100-row page limit and sample rather than bulk-download. Keep license and attribution on every suite.
- Energy numbers are estimates and must be labeled as such everywhere they appear.
- Probes are opt-in and capped by a daily USD budget.


<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
