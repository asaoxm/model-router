# ModelRouter Console: Frontend Plan

A small, calm, Google-style web console for the ModelRouter gateway. TypeScript only. One build, served identically by Cloudflare Workers and by the local Node server.

---

## 0. How to use this document (Antigravity)

- Read `AGENTS.md` (including its Frontend section) and `docs/PHASE1_PLAN.md` first. This plan adds `apps/console` and a small Admin API on the backend.
- Build **mock-first**: the console must be fully usable against an in-browser mock (MSW) before the real Admin API exists. Backend and frontend then proceed in parallel.
- Work milestone by milestone (section 11). After F0 to F2 merge, F3 to F8 can run as parallel agents; each owns one folder under `apps/console/src/features/`.
- Antigravity's agents can drive a browser. Use it: after each milestone, open the app, screenshot the screens at three widths (section 5.4) in light and dark, and compare against the wireframes here.

## 1. Product principles (the "simple" contract)

These are testable rules, not vibes. Every screen is reviewed against them.

1. **Five destinations, one place for the rest.** Home, Playground, Models, Routing, **Benchmarks**. Activity is a tab on Home. Everything else lives in Settings. (Amendment A2, see `docs/BACKEND_BENCHMARK_PLAN.md` section 4.)
2. **One primary action per screen.** One filled button at most.
3. **Progressive disclosure.** Simple view by default; "Advanced" is a toggle, never a separate product.
4. **Settings save instantly.** Toggle or choose, see a snackbar with Undo. Dialogs only for secrets and destructive actions.
5. **Search first.** A global search and command palette (`Ctrl/Cmd+K`) reaches any page, model, or setting.
6. **Plain language.** No internal jargon in the UI (see vocabulary, section 7).
7. **Good defaults, empty states that teach.** Every empty state has one sentence and one button.
8. **Never more than six table columns** visible by default; extra columns behind a column picker.
9. **No modal on a modal.** Use side sheets for detail and dialogs for decisions.
10. **First success in three steps** (add a provider, pick a style of routing, send a test message).

## 2. Design language: Material 3, Google look

**Decision:** implement the **Material 3 baseline** (tokens, color roles, shape, type scale, window size classes) with our own thin React components on **Radix Primitives**. Do **not** depend on `@material/web`: it is in maintenance mode with no new features planned, and community notes say M3 Expressive is not implemented on the web. Using tokens plus our own components keeps us independent of that.

### 2.1 Color
- Generate M3 color roles from a **seed color** with Google's `@material/material-color-utilities`. Default seed: Google blue (`#1a73e8`). Light, dark, and system modes.
- Emit CSS custom properties (`--md-sys-color-primary`, `-on-primary`, `-primary-container`, `-secondary-container`, `-surface`, `-surface-container-low/high`, `-outline-variant`, `-error`, ...). Tailwind v4 `@theme` maps utilities to these variables, so components never hard-code colors.
- Selected nav item uses `secondary-container`. Cards use tonal surface containers, not heavy shadows.
- Status colors beyond M3 roles (success, warning) are defined as extra tonal roles derived from the same generator, with AA contrast checked in a unit test.
- Settings > Appearance exposes: Theme (System, Light, Dark) and Color (six swatches). Nothing else.

### 2.2 Typography
- **Google Sans Flex**: Google's open-source variable brand font (SIL OFL 1.1), also on Fontsource. Self-host it via `@fontsource-variable/google-sans-flex` so the **local, offline build works with no CDN**. Fallback stack: `Roboto, system-ui, sans-serif`. Monospace: system mono stack.
- Coverage note: Google Sans Flex is Latin, Latin-extended, Cyrillic, and Greek focused. Phase 1 UI is English only; revisit if you localize.
- Use only these M3 roles: headline-small (24), title-large (22), title-medium (16), body-large (16), body-medium (14), label-large (14), label-medium (12). Fewer sizes means a calmer UI.

### 2.3 Shape, spacing, elevation, motion
- Shape: cards 12 dp, buttons and chips fully rounded, text fields 4 dp top (outlined variant, 12 dp), dialogs 28 dp, side sheets 16 dp.
- Spacing: 8 dp grid (4 dp for tight internals). Page gutters: 16 dp compact, 24 dp medium, 32 dp expanded.
- Elevation: tonal surfaces first; shadow only on dialogs, menus, and the floating command palette.
- Motion: 200 to 300 ms, M3 standard easing, fade and short translate only. Respect `prefers-reduced-motion` (disable all non-essential motion). No spring or shape-morph effects.

### 2.4 Icons
Material Symbols (Rounded), 24 px, self-hosted via the `material-symbols` package, subset to the icons we use. Filled variant for the selected nav item.

### 2.5 Layout (window size classes)
| Class | Width | Navigation | Detail pattern |
|---|---|---|---|
| Compact | under 600 | Bottom navigation bar (5 items) | Full-screen pages; detail opens as a new page; bottom sheets |
| Medium | 600 to 839 | Navigation rail (80 dp) | Detail as a modal side sheet |
| Expanded | 840 and up | Navigation rail | List-detail (e.g. Settings) and standard side sheets (400 dp) |

Max content width 1120 px, centered, on very wide screens. Settings and Playground use narrower reading widths (720 px).

## 3. Tech stack

React 19, TypeScript strict, Vite, React Router (library mode), TanStack Query (server state), TanStack Virtual (long lists), Hono RPC client (`hc`) for end-to-end types from the Admin API, Zod (shared schemas), Radix Primitives, Tailwind CSS v4 bound to M3 tokens, `cva` for variants, CodeMirror 6 (lazy-loaded, Routing > Advanced only), MSW (mocks), Vitest + Testing Library, Playwright + `@axe-core/playwright`.

Hand-written SVG for sparklines and the one bar chart; no heavy chart library.

**Budgets:** initial JS under 200 KB gzipped; each route code-split; CodeMirror and the playground markdown renderer lazy. Lighthouse accessibility 100 and performance 90+ on Home.

**Hosting (one bundle, two servers):**
- Workers: serve `apps/console/dist` with Workers Static Assets and single-page-app fallback; API on `/api/v1/*` and `/admin/api/*`.
- Local: Node server serves the same `dist` with SPA fallback.
- Dev: Vite dev server proxies `/api` and `/admin` to `localhost:8787`.

## 4. Information architecture

```
Home            tabs: Overview (connect snippet, stats) · Activity (request list and detail)
Playground      chat, compare, "why this model?"
Models          searchable catalog, model detail
Routing         presets, fallbacks, rules, test, (advanced YAML)
Benchmarks      compare models and routing styles (spec: BACKEND_BENCHMARK_PLAN.md section 4)
Settings        Providers · Access keys · Appearance · Data & privacy · About
```

Routes: `/`, `/playground`, `/models`, `/models/:author/:slug`, `/routing`, `/activity` and `/activity/:id` (Home tab; nav highlights Home), `/benchmarks`, `/benchmarks/new`, `/benchmarks/:id`, `/settings/:section`, `/welcome` (first run), `/login` (Worker only, when an admin token is required), `/dev/ui` (kitchen sink, dev builds only).

Global chrome: top app bar (page title, search field that opens the command palette, settings icon). Command palette items: pages, models (opens detail), settings sections, actions ("Copy base URL", "New chat").

## 5. Screen specs

### 5.1 First run: `/welcome` (three steps, one screen each, stepper dots)
1. **Add a provider.** Detected local runtimes appear first as chips ("Ollama found, 4 models"). Below, a searchable provider list; choosing one opens the key dialog. Skip allowed if a local runtime was found.
2. **Choose a routing style.** Four cards: Balanced (default), Cheapest, Fastest, Best quality. Each has one sentence. Can be changed later in Routing.
3. **Send a test message.** Pre-filled "Say hello", streaming reply, and a result chip (model, provider, latency, cost). Then **Go to Home**.

### 5.2 Home `/`
```
┌──────────────────────────────────────────────────────────────┐
│  ModelRouter              [ Search or jump to…   Ctrl K ]  ⚙ │
├────┬─────────────────────────────────────────────────────────┤
│ ⌂  │  Good evening                                           │
│Home│  ● Gateway running · Local · 214 models ready           │
│ 💬 │                                                         │
│ ▦  │  ┌ Requests ───┐ ┌ Spend ──────┐ ┌ Speed ──────┐        │
│ ⑂  │  │ 1,284  ▁▃▆█ │ │ $0.42  ▁▂▃▅ │ │ 640 ms ▅▃▂▁ │        │
│ ≡  │  └─────────────┘ └─────────────┘ └─────────────┘        │
│    │  ┌ Connect your app ───────────────────────────────┐    │
│ ⚙  │  │ http://localhost:8787/api/v1             [Copy] │    │
│    │  │ ( curl | TypeScript | Python )  code block      │    │
│    │  └─────────────────────────────────────────────────┘    │
│    │  Recent activity                          View all →    │
│    │  ✓ router/rules → provider-x  420 ms  $0.0004   2m ago  │
└────┴─────────────────────────────────────────────────────────┘
```
- Header status chip: Running / Degraded (a provider is failing) / Setup needed. "Setup needed" links to `/welcome`.
- Three stat cards for the last 24 hours, with a tiny sparkline each. Tap opens Activity prefiltered.
- "Connect your app" card: base URL with copy button, tabbed code snippet (curl, TypeScript with the `openai` SDK, Python), always showing a working model value.
- Recent activity: five rows, no more.
- Empty state: no requests yet, one button **Open Playground**.

### 5.3 Playground `/playground`
```
┌──────────────────────────────────────────────────────────────┐
│  Playground           [ Auto (rules) ▾ ]   [Compare] [ ⋮ ]   │
├──────────────────────────────────────────────────────────────┤
│                                                              │
│                           Explain CORS in two sentences   ◔  │
│  CORS is a browser rule that…                                │
│  provider-x · 420 ms · $0.0004     [ Why this model? ]       │
│                                                              │
├──────────────────────────────────────────────────────────────┤
│  ( Message…                                       ) [Send]   │
└──────────────────────────────────────────────────────────────┘
```
- **Model picker** (menu with search): top group "Smart routing" (Auto (rules), Cheapest, Fastest, Tiny, Large), then models from the catalog filtered to routable ones.
- **Messages:** streaming render, copy button per reply, stop button while streaming, retry. Markdown with code blocks. `aria-live="polite"` on the streaming region.
- **Result chip** under each reply: provider, latency, cost. Clicking **Why this model?** opens the **Routing trace** side sheet: the chosen provider option, fallbacks tried (with reasons), and anything filtered out and why. Data comes from the decision trace returned by the gateway (a response header with the generation id, then `GET /admin/api/requests/:id`).
- **Compare mode:** two or three columns, one prompt, each with its own model picker; shows latency and cost per column. On compact screens, columns become tabs.
- **Overflow menu (⋮):** System prompt, Temperature, Max tokens in a side sheet. Hidden by default.
- Conversation is kept in memory plus `localStorage`; one "New chat" action. No chat history management UI in Phase 1.

### 5.4 Models `/models` and `/models/:author/:slug`
```
┌──────────────────────────────────────────────────────────────┐
│  Models     ( Search 1,204 models…                        )  │
│  [Ready to use ✓] [Free] [Tools] [Vision] [Provider ▾] [Price ▾]
│  Model                    Providers  Context   Price in/out  ◐ │
│  llama-3.3-70b-instruct       4       128K    $0.1 / $0.3  ⚒ │
│  …                                                           │
└──────────────────────────────────────────────────────────────┘
```
- **Default filter: "Ready to use"** (routable: provider key set or local). A clear link says "Show all 1,204" so the catalog count is honest and the list is not full of unusable entries.
- Filter chips, not a filter panel. Columns: Model, Providers (count), Context, Price (input / output per 1M tokens), Capabilities (icons). Virtualized list. Sort via a sort menu (Relevance, Price, Context, Newest).
- Row opens the **detail** (side sheet on medium and expanded, page on compact): name, copyable model ID, description if available, capability chips, then **Providers for this model**: one row per provider option with price, context, quantization, status dot, and a **Test** button (sends a one-token request). Footer actions: **Open in Playground** (primary), **Copy model ID**.
- Empty (no provider yet): "Add a provider to see models you can use" with **Add provider**.

### 5.5 Routing `/routing`
Simple view (default):
```
┌──────────────────────────────────────────────────────────────┐
│  Routing                          [Test routing]  [Advanced] │
│  How should requests be handled by default?                  │
│  ( Balanced )  ( Cheapest )  ( Fastest )  ( Best quality )   │
│                                                              │
│  If a model fails, try these in order            [+ Add]     │
│  ⋮⋮ 1  Small models      tiny tier   ▾                       │
│  ⋮⋮ 2  Medium models     medium tier ▾                       │
│  ⋮⋮ 3  Large models      large tier  ▾                       │
│                                                              │
│  Rules                                            [+ Add]    │
│  When [ the message has an image ▾ ] use [ Large models ▾ ]  │
│  When [ it looks like code ▾ ]       use [ Medium → Large ]  │
└──────────────────────────────────────────────────────────────┘
```
- Preset cards write a policy; "Custom" appears automatically when the user edits anything.
- **Fallback chain:** drag to reorder (keyboard accessible with move up/down), each item is a tier or a specific model chosen from a menu.
- **Rules:** sentence-builder rows with two dropdowns. Conditions available: has an image, uses tools, is short, looks like code, looks like math or reasoning, is long. No free-form expressions here.
- **Test routing** (drawer): paste or type a prompt, optionally choose "has an image / uses tools", press **Run**. Shows the routing trace (nothing is sent to any model): the selected provider option, the ordered fallbacks, and filtered-out options with reasons. This is the signature feature; keep it fast and clear.
- **Advanced:** toggles to a CodeMirror editor for `routing.config.yaml` with schema validation and inline errors. Switching back to Simple is blocked with an explanation if the YAML uses features Simple cannot show.
- **Versions:** every save creates a version. A "History" menu lists the last 10 with **Restore**. Saves are instant with Undo (snackbar); invalid configs are never saved.

### 5.6 Activity `/activity` and `/activity/:id`
```
┌──────────────────────────────────────────────────────────────┐
│  Activity            [Last 24 h ▾] [Status ▾] [Model ▾] [⤓]  │
│  Time     Model → served by        Latency  Tokens   Cost  ● │
│  12:04    router/rules → prov-x     420 ms   312    $0.0004 ✓│
│  12:03    big-model → prov-y ↩ prov-z 2.1 s   890    $0.0031 ✓│
└──────────────────────────────────────────────────────────────┘
```
- Six columns max: Time, Model (requested, then arrow, then served by; a fallback shows a small "retried" icon), Latency, Tokens, Cost, Status.
- Filters as chips (time range, status, model, provider). Export CSV. A **Live** toggle polls every few seconds.
- Row opens a detail side sheet or page: **Attempts timeline** (a simple vertical stepper: tried provider, result, time), usage and cost, and the routing trace. Prompt and response content is shown **only if prompt logging is on**; otherwise a note: "Prompts aren't stored. You can turn this on in Settings > Data & privacy."
- Empty: "No requests yet" with **Open Playground**.

### 5.7 Settings `/settings/:section`
Single list-detail layout on expanded screens; on compact, the list is the page and each section opens as a page with a back arrow. Five sections, each with at most four controls.

1. **Providers.** List with a status dot, name, and "Key set" or "Add key". **Local:** the Add key dialog stores the key through the Admin API (write-only; never displayed again; shows only a masked tail). **Worker:** keys are Worker secrets, so the row shows status and a copyable command (`wrangler secret put PROVIDER_KEY_<ID>`) instead of a form. A **Test connection** button on each row. A separate "On this computer" group lists detected local runtimes.
2. **Access keys.** Keys that apps use to call this gateway. Create (name, optional note), shown once with a copy button, revoke with confirm. Columns: name, created, last used. (Local mode default: auth off for localhost, with a banner explaining and a one-click enable.)
3. **Appearance.** Theme (segmented: System, Light, Dark) and Color (six swatches).
4. **Data & privacy.** Switch: Keep a request log (on). Switch: Save prompts and responses (off, with a one-line explanation of why you might want it, e.g. building a routing dataset). Select: Keep logs for (7, 30, 90 days, forever). Buttons: Export data, Delete all logs (confirm dialog).
5. **About.** Version, runtime (Local or Worker), catalog version and date, **Refresh catalog** (local only; on Worker shows "Updated by your deploy"), links to docs and license.

### 5.8 Cross-cutting states
| State | Pattern |
|---|---|
| Loading | Skeletons matching the final layout; no full-page spinners |
| Empty | One sentence, one button |
| Error (recoverable) | Inline banner with **Retry**; never a blank page |
| Error (fatal) | Friendly page with request id and **Copy details** |
| Offline / gateway down | Persistent top banner: "Can't reach the gateway", retries with backoff |
| Success | Snackbar, 4 s, with Undo where meaningful |
| Destructive | Dialog with the consequence stated and a clearly labeled button ("Delete logs") |

## 6. Component inventory (`packages/ui`)

Build once, use everywhere, document each in the `/dev/ui` kitchen sink with light, dark, and all states.

Button (filled, tonal, outlined, text), IconButton, Card (filled, outlined), Chip (filter, assist, input), TextField (outlined, with helper and error text), Select and Menu, Switch, SegmentedButton, Tabs, List and ListItem, Dialog, SideSheet, BottomSheet, Snackbar, Tooltip, Badge, LinearProgress, Skeleton, TopAppBar, NavigationRail, NavigationBar, SearchBar, CommandPalette, CodeBlock (copy button), StatCard with Sparkline, StatusDot, EmptyState, Stepper, DataList (virtualized, for Models and Activity).

Rules: every interactive component is keyboard operable, has a visible focus ring (2 px `primary` outline, 2 px offset), a minimum 48 dp touch target, and a state layer (hover 8 percent, focus 10 percent, pressed 10 percent) per M3.

## 7. Vocabulary (UI word vs internal word)

| Internal | Shown in the UI |
|---|---|
| Endpoint | Provider option (in lists: "Providers for this model") |
| Catalog | Models |
| Routable | Ready to use |
| Virtual model / policy | Smart routing / Routing style |
| Fallback chain | "If a model fails, try these in order" |
| Tier (tiny/medium/large) | Small / Medium / Large models |
| Decision trace | "Why this model?" |
| Generation | Request |
| Gateway key | Access key |
| Circuit breaker open | "Paused after errors" |

## 8. Admin API (backend work the console needs: milestone B-M10)

All routes under `/admin/api`, typed with Hono and shared Zod schemas (exported for the console via Hono RPC). Separate from the OpenRouter-compatible `/api/v1`.

| Route | Purpose |
|---|---|
| `GET /status` | runtime, version, catalog version and size, health summary |
| `GET /stats?range=24h` | requests, spend, average latency, error rate, time series |
| `GET /providers`, `POST /providers/:id/test` | list with key status; connection test |
| `PUT /providers/:id/key` | **Local only**; write-only |
| `GET /providers/local-detect` | Ollama and OpenAI-compatible local runtimes |
| `GET /models`, `GET /models/:id/endpoints`, `POST /models/:id/test` | catalog browsing (can wrap the compatible `/api/v1/models`); 1-token test |
| `GET /routing/policy`, `PUT /routing/policy`, `GET /routing/versions`, `POST /routing/restore` | policy and history |
| `POST /routing/explain` | trace for a sample request, no upstream call |
| `GET /requests`, `GET /requests/:id` | cursor-paginated log and detail with trace |
| `GET/POST/DELETE /keys` | access keys (secret returned once) |
| `GET/PUT /settings` | logging, prompt storage, retention |
| `POST /catalog/refresh` | **Local only** |

**Admin auth:** local mode binds to `127.0.0.1` with no login by default (optional password in settings). On Workers, recommend putting the console and `/admin/*` behind Cloudflare Access; as a built-in fallback, require an `ADMIN_TOKEN` secret via a one-field `/login` screen (httpOnly, SameSite=Strict session cookie). Never expose provider keys through any admin route.

The Playground calls the normal `/api/v1/chat/completions`. It uses a console-scoped access key in the session (Worker) or no key (local).

## 9. Data and state conventions

- All server data through TanStack Query with typed Hono RPC calls; no hand-written fetch in components.
- Query keys by feature (`['models', filters]`). Mutations are optimistic with rollback and Undo for settings and routing.
- Local-only UI state (theme, seed color, conversation, column picks) in `localStorage` behind one small `useLocalSetting` hook with try/catch.
- URLs carry filters (`/models?free=1&tools=1&q=llama`) so views are shareable and back-button friendly.

## 10. Accessibility and quality

- WCAG 2.2 AA: contrast, focus visibility, target size, keyboard operation, reduced motion, labels for every control, `aria-live` for streaming and snackbars.
- `@axe-core/playwright` on every route in light and dark; zero serious violations is a merge gate.
- Visual regression: Playwright screenshots of each route at 390, 720, and 1280 px wide, light and dark.
- Keyboard shortcuts kept minimal and listed in the command palette: `Ctrl/Cmd+K`, `/` focuses search, `Esc` closes sheets.
- Microcopy: sentence case, short, verbs on buttons ("Add key", not "Submit"), no exclamation marks, errors say what happened and what to do.

## 11. Milestones

Sizes: S small, M medium, L large. Backend milestones refer to `docs/PHASE1_PLAN.md`.

### F0: Scaffold, tokens, theme engine (M) *(single agent; blocks the rest)*
- `apps/console` (Vite, React, strict TS), `packages/ui`, Tailwind v4 bound to M3 variables, Fontsource fonts, Material Symbols subset.
- Theme engine: seed to light/dark role tokens, persisted; `/dev/ui` kitchen sink route.
- MSW setup and typed mock Admin API (`apps/console/src/mocks`), seeded with realistic data (about 1,200 models, 40 providers, 500 requests).
- **Accept:** `pnpm verify` green; unit test asserts AA contrast for all text-on-surface role pairs in both modes for three seeds; fonts load with the network disabled.

### F1: UI kit (L) *(2 agents: inputs and surfaces; navigation and overlays)*
- Components from section 6 with stories on `/dev/ui`.
- **Accept:** each component has keyboard and axe tests; screenshots in light and dark; a11y gate green.

### F2: App shell (M) *(single agent)*
- Router, responsive nav (bar, rail), top app bar, command palette, snackbar host, error boundary, 404, offline banner, auth gate and `/login`.
- **Accept:** layout is correct at 390, 720, 1280; palette reaches every page; Playwright shell test passes.

### F3 to F8: Features (parallel, each owns `src/features/<name>`; all work against mocks)
- **F3 Home and Welcome** (M). Accept: first-run flow completes against mocks in three steps; stat cards link to prefiltered Activity.
- **F4 Models** (M). Accept: 1,200-row list scrolls smoothly (virtualized); filters reflect in the URL; "Ready to use" default with an honest "Show all N" link.
- **F5 Playground** (L). Accept: streaming render with stop and retry; compare mode with 3 columns and tab fallback on compact; "Why this model?" sheet renders a trace from the mock.
- **F6 Routing** (L). Accept: preset, reorder (mouse and keyboard), rule builder, test drawer, Advanced YAML with validation, version restore, all with Undo.
- **F7 Activity** (M). Accept: filters, live toggle, CSV export, attempts timeline for a fallback request.
- **F8 Settings** (M). Accept: all five sections; Worker and Local variants of Providers both render (switch via the mocked `/status` runtime).

### B-M10: Admin API (backend, M) *(parallel with F3 to F8; owns `packages/gateway/admin`)*
- Implements section 8 on both runtimes, with shared Zod schemas.
- **Accept:** contract tests; MSW mock handlers are generated from, or verified against, the same schemas so mocks cannot drift.

### F9: Integrate and polish (M)
- Switch from mocks to the real Admin API on local and Worker; embed `dist` in both servers; empty and error states audit; performance budget check; a11y and visual regression gates in CI.
- **Accept:** definition of done (section 12).

## 12. Definition of done

1. All five destinations plus Settings work against the real Admin API on both the local server and a deployed Worker.
2. Principles in section 1 are verified by a checklist run in a PR template (destination count, one primary action, column count, three-step first run).
3. First-run to first successful chat takes three steps and under two minutes on a clean local install with Ollama.
4. Light and dark themes pass AA contrast; axe has zero serious violations on every route.
5. Initial JS under 200 KB gzipped; Home Lighthouse performance 90+.
6. The console works offline against the local server (fonts, icons, and assets are self-hosted).
7. Provider keys are never readable through any UI or Admin API route after being saved.

## 13. Risks and decisions to confirm

- **Worker provider keys cannot be set from the UI** unless you later integrate the Cloudflare API. Phase 1 shows status plus the exact `wrangler secret put` command. Decide whether local mode stores keys in an encrypted SQLite column (needs a local master key) or only writes to `.env.local`. Default recommendation: `.env.local`, simplest and transparent.
- **Admin exposure on Workers.** Without Cloudflare Access or `ADMIN_TOKEN`, `/admin` would be public. The Worker must refuse to serve Admin routes when neither is configured.
- **Material Web is in maintenance mode, and Expressive is not on web.** We follow the M3 baseline through tokens and our own components; expect no official component drops.
- **Large lists.** 1,000+ models and long logs require virtualization and server-side pagination; do not render them all.
- **Privacy.** Prompt storage defaults to off; the UI must make the current state obvious wherever content could appear (Activity detail, Settings).
- **Latin-focused font.** Fine for an English UI; plan a font fallback if you localize.
- **Scope creep guard.** Benchmarks/Evals UI, charts beyond sparklines, team and billing screens are explicitly Phase 1.5+.
