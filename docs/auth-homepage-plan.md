# Homepage + JWT auth — implementation plan

Status: **awaiting approval.** No product code written. Only the freeze guard and
the screenshot baseline were added, because STEP 0 requires them before any other work.

## 0. Baseline evidence

| Item | Result |
| --- | --- |
| Baseline commit | **Impossible.** The checkout has no git directory (`git rev-parse HEAD` → "not a git repository"). The replacement reference is `.guard/console-baseline.json`: a SHA-256 manifest of every file under `src/` and `public/`, written from the untouched tree. Say the word if you want me to `git init` and record a real commit instead. |
| Screenshots | `e2e/screenshots.spec.ts` already captured 6 routes × 3 widths × 2 modes (36 PNGs). I added `/login` to the route list and re-ran the baseline: 42 PNGs under `e2e/__screenshots__/`. |
| Freeze guard | `scripts/guard-console.ts` + `npm run guard:console` (`:update` to rebaseline). Fails on any change to `src/**` or `public/**` outside a short allowlist, and writes `.guard/console-diff.json`. There is no `.github/workflows` in this repo, so the CI check is a workflow file plus the same npm script — the script is the gate. |

The guard's allowlist is exactly what the brief permits: `src/app/login/`,
`src/components/shell/account-menu.tsx`, `src/components/shell/top-app-bar.tsx`
(the single mount point), `src/lib/auth/`, the API client/queries, providers, and
`app-shell.tsx` for the redirect. The last three are unavoidable because auth is
plumbing, not a screen; the pixel diff — not the allowlist — is what proves they
stayed non-visual.

## 1. Audit — what exists

- **One Next.js 16 app** (`src/app`, `server/`), Hono gateway mounted at
  `/api/v1` and `/admin/api`, OpenNext → Workers via `wrangler.jsonc`.
- **Admin auth today**: a single shared `ADMIN_TOKEN` compared with `!==`, stored
  in an `mr_admin` cookie (`sameSite: Lax`, 12 h, `secure: true` always, so it
  does not even work on `http://localhost`). `/admin/api/session` is the only
  public read; `/admin/api/*` is guarded by an inline middleware in
  `server/gateway/app.ts`. Local mode falls back to a loopback-host check.
- **Console**: AppShell with rail + top bar + bottom bar, `useSession()` query,
  redirect to `/login`, command palette, MSW mocks, 42 screenshot PNGs, axe smoke
  suite over 13 routes.
- **Login page**: a single "Admin token" password field. Not email/password.
  There is no account button and no sign-out affordance in the top bar.
- **UI foundation**: M3 tokens generated from `SEEDS[0] = #1a73e8`
  (`src/lib/m3/seeds.ts`), Google Sans Flex + Material Symbols self-hosted,
  Tailwind v4, Radix primitives.
- **Storage**: `AdminStore` port with memory, SQLite (node:sqlite) and D1
  implementations, additive migrations in `server/bench/core/migrations.ts`.
- **Static numbers for the landing page**: `catalog/report.md` reports 1,711
  canonical models, 7,310 endpoints, 201 providers. These give the landing
  counters real values with a build-time script; nothing is invented.

## 2. Audit — what is missing

1. No `apps/*` or `packages/*` workspaces. Everything is one app; pnpm is not used.
2. No JWT, `jose`, password hashing, users table or refresh-token table.
3. No rate limiting anywhere in the admin API.
4. No account button, no in-memory token store, no 401 → refresh interceptor,
   no silent bootstrap.
5. No homepage at all — the console's `/` *is* the dashboard.
6. No demo-mode switch or `/admin/api/auth/demo-credentials`.
7. No build-time `stats.json` generator, no OG image, no `_headers`.
8. Workers: no way to test 600k PBKDF2 iterations; needs a real `wrangler dev`
   measurement before the value is fixed.

## 3. Conflicts with the brief (need your call)

| # | Brief says | Repo reality | Proposal |
| --- | --- | --- | --- |
| C1 | `apps/console`, `packages/ui` | `src/` in one Next app | Treat `src/` as the console and the freeze guard's scope. Do **not** migrate to workspaces in this milestone. |
| C2 | New `apps/web` package, own Vite build + Worker, `dev:web` etc. | No workspace root; npm scripts only | Add `apps/web` as a **self-contained** Vite app with its own `package.json` and a root passthrough script (`npm run dev:web --prefix apps/web`). It imports `packages/ui`-equivalent tokens by copying seed constants — the brief forbids console imports, and a shared package would be an unrequested refactor. A test asserts the seed hex equals `src/lib/m3/seeds.ts`. |
| C3 | Landing on the main domain, console on a subdomain | Console currently owns `/` | `apps/web` runs on `:4321` (Vite) and deploys as its own Worker. Console stays at `:3000`. No route moves, so the freeze holds. |
| C4 | "Sign in" → `${VITE_CONSOLE_URL}/login` | Console login is at `/login` | Matches, no change needed. |
| C5 | Access token HS256 via `jose`, refresh cookie `__Host-` | Workers + Node, no `jose` yet | Add `jose` (Workers-safe, Web Crypto). Cookie name is `__Host-mr_rt` when `NODE_ENV=production` **and** the request is HTTPS; plain `mr_rt` on `http://localhost`. |
| C6 | Guard all `/admin/api/*` | Public: session, login, logout | Guard everything except `/admin/api/auth/{login,refresh,logout,demo-credentials}` and `/admin/api/session`. Keep the old `ADMIN_TOKEN` path as a fallback for existing local installs, documented in a decision record. |
| C7 | `modelrouter auth create-user` CLI | No `modelrouter` binary | `npm run auth:create-user` / `auth:hash-password` via `scripts/`. Flagged as a CLI-surface conflict. |
| C8 | Refresh token 7 days, rotate every use | No table | Additive migration `admin_users`, `refresh_tokens` (hashed token, family id, rotatedFrom, revokedAt, expiresAt). |
| C9 | PBKDF2 600k on Workers | Unknown | Measure on `wrangler dev` **and** a deployed Worker before choosing. If 600k fails, take the highest that passes and document it in `docs/decisions/`. |
| C10 | Lighthouse 90+/100/100, ≤150 KB gz | No Lighthouse in the repo | Add `@lhci/cli` as a dev dependency in `apps/web` only, with budgets asserted in CI. If you consider a new dev dependency a bump, say so and I will gate on manual budget checks + a bundle-size test instead. |
| C11 | OG image, favicon, robots, `_headers` | Only `public/favicon.svg` exists | Generate a static OG PNG at build time from the same palette (no network, no headless browser at request time). |
| C12 | Demo credentials never compiled into a bundle | — | Endpoint reads only env at runtime; the login page fetches it. Test asserts the password literal appears in no built asset. |

## 4. Waves (each ends with `npm run verify` + guard + screenshot diff)

**Wave 0 — guard and baseline.**
Screenshot baseline at 42 PNGs, guard script, baseline manifest, plan artifact.
Done in this step; no product code.

**Wave 1 — auth core (backend only, portable).**
`server/auth/` — token sign/verify (`jose`, HS256, iss/aud/kid/jti, 15 min, skew,
`alg` allowlist), PBKDF2 hash format `pbkdf2-sha256$iterations$salt$hash` with
pepper and constant-time compare, refresh family logic, rate limiter (per account
+ per IP, before hashing), demo-mode switch. Ports only; no Hono yet.
Tests: expiry, tampered token, `alg=none`, wrong aud/iss, rotation, reuse
revokes family, rate limits, production demo refusal.

**Wave 2 — auth routes + middleware + storage.**
`/admin/api/auth/{login,refresh,logout,me,demo-credentials}`, JWT middleware on
`/admin/api/*`, `__Host-` cookie rules, Origin + custom-header checks, additive
SQLite/D1 migrations, CLI scripts, security headers on the console. Replaces the
`ADMIN_TOKEN` compare but keeps it as a documented fallback. Tests run on Node
and on `wrangler dev` (a real script, since no conformance harness exists).

**Wave 3 — console auth plumbing (frozen-UI safe).**
In-memory token store (never localStorage), single-flight refresh, 401
interceptor with one retry then `/login?next=…`, silent bootstrap, one account
button + menu in the existing right cluster. Re-run guard + screenshots; the diff
must show only the account-button region and login page.

**Wave 4 — landing page shell.**
`apps/web` Vite + React 19 + strict TS, M3 tokens from the same seed, self-hosted
fonts/icons, top bar with scroll-spy, hero with SVG routing graph + pause,
value points, pipeline, features bento, demo, chart, run-anywhere, roadmap, FAQ,
CTA, footer. Prerender + build-time `stats.json` from `catalog/report.md`
(counters hidden when absent).

**Wave 5 — landing hardening.**
motion `LazyMotion` + scroll-driven CSS, reduced-motion static states, theme
toggle with View Transition, OG/favicon/robots/`_headers`, axe, 4 widths × 2
modes screenshots, Lighthouse budgets, bundle-size test, no-console-import lint
rule, end-to-end demo flow (landing → sign in → demo fill → console → sign out).

## 5. Workstreams and ownership

| Workstream | Owns | Waves |
| --- | --- | --- |
| A — Guard | `scripts/guard-console.ts`, `.guard/`, `e2e/screenshots.spec.ts` | 0, gates all |
| B — Auth core | `server/auth/**` | 1 |
| C — Auth routes | `server/gateway/app.ts`, `server/auth/routes.ts`, migrations, `scripts/auth-*.ts` | 2 |
| D — Console plumbing | `src/lib/auth/**`, `src/lib/api/{client,queries}.ts`, `src/components/shell/{account-menu.tsx,top-app-bar,app-shell}`, `src/app/login/**` | 3 |
| E — Landing | `apps/web/**` | 4, 5 |
| F — Verification | e2e specs, Lighthouse config, docs/decisions | 3, 5 |

Workstreams B and C are strictly sequential. A, B and E can run in parallel;
D depends on C; F closes each wave.

## 6. Risks

- **No git.** The guard compares a committed hash manifest, not a diff. If you
  want real diffs and a baseline commit, `git init` is required — I will not do it
  unasked.
- **Cookie `secure: true` is hard-coded today**, so the current admin login is
  broken on `http://localhost`. The auth rewrite fixes it; until then, demo login
  on plain HTTP must use the non-`__Host-` cookie name.
- **PBKDF2 cost on Workers.** 600k iterations may exceed the Free plan's CPU
  budget. The brief forbids weakening it, so the outcome is either "Paid plan
  required" (documented) or the highest passing value.
- **`jose` is a new dependency** in a repo with no auth library. It is Workers-safe
  and the smallest credible option.
- **Freeze vs. redirect logic.** `app-shell.tsx` must stay in the allowlist for
  the 401 redirect. The guard cannot tell a one-line hook from a restyle, so the
  screenshot diff is the real check and I will show it every wave.
- **Landing/console share no package manager root**, so fonts and tokens get
  duplicated by design. A seed-equality test prevents drift.
- **Lighthouse 90+ mobile** with motion + SVG is achievable but tight; the hero is
  prerendered and `motion` is lazy-loaded to stay under 150 KB gz.
- **Two Workers, two dev ports.** The landing links to `VITE_CONSOLE_URL`
  (default `http://localhost:8787`), which is not where the console runs today
  (`:3000`). I will default to `:3000` unless you tell me the console Worker port.

## 7. What I need from you

1. Approve the plan and the C1–C12 resolutions (especially C2's `apps/web`
   passthrough, C6's `ADMIN_TOKEN` fallback, and C10's Lighthouse dependency).
2. Confirm the console dev port for `VITE_CONSOLE_URL` (`:3000` default).
3. Confirm `git init` is acceptable, or accept the hash manifest as the baseline.
