# 0023 — Cloudflare Workers Free-tier deployment

Date: 2026-12-03
Status: Accepted

## Context

ModelRouter needs a public Cloudflare Workers Free-tier deployment focused on static routing (`router/smart`, `router/rules`, catalog browsing, and `/admin/api/routing/recommend` + `/explain`) with zero external provider API keys and public demo access through `/control`.

## Decisions

1. **Free Cloudflare services only.** `wrangler.jsonc` removes the `BENCH_QUEUE` producer/consumer (Cloudflare Queues requires a Workers Paid plan) and relies on:
   - Cloudflare Workers (OpenNext `handler.mjs` stays below the 3 MB Free-tier compressed bundle limit)
   - Workers Static Assets (`ASSETS` binding for Next.js static assets and `.open-next/assets/modelrouter-data/`)
   - Cloudflare D1 (`DB` binding for persistent `SqlAuthStore` demo/refresh sessions and `SqlBenchStore`)
2. **D1 auth persistence + Cloudflare env binding resolution.** `server/auth/d1.ts` adapts `D1Like` to `SqlAuthStore`. `server/runtime.ts` resolves `workerBindings()` before initializing config/auth so Worker secrets (`JWT_SECRET`, `PASSWORD_PEPPER`, `DEMO_PASSWORD`) and vars are honored.
3. **Worker PBKDF2 iterations.** `workerd` Web Crypto caps `PBKDF2` at `100_000` iterations (and Workers Free caps CPU at 10 ms/request). `server/config/config.ts` defaults `passwordIterations` to `100_000` on `runtime === "worker"` while keeping `600_000` (min `210_000`) on `local`.
4. **Zero-key explain + browser-local policy storage.** `POST /admin/api/routing/explain` defaults `assumeAvailable: true` when `configuredProviders.size === 0` so route traces work without provider keys. `src/lib/api/queries.ts` persists routing policy edits and version history in browser `localStorage` so public visitors do not overwrite each other across isolates.
