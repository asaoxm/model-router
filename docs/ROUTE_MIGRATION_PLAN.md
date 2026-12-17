# Route migration and homepage rebuild

Status: complete (2026-11-07).

## Route map

```
/                        marketing homepage (standalone, no AppShell)
/control                 sign-in (moved from /login)
/dashboard               console home (moved from /)
/dashboard/activity
/dashboard/playground
/dashboard/models
/dashboard/routing
/dashboard/settings
/dashboard/settings/providers
/dashboard/settings/access-keys
/dashboard/settings/appearance
/dashboard/settings/data-and-privacy
/dashboard/settings/about
/dashboard/welcome
/dashboard/dev/ui
```

`src/app/dashboard/layout.tsx` owns the `AppShell` wrapper, so the marketing
homepage can render its own nav and footer. Internal links, `PAGE_TITLES`, the
not-found page, and `safeNextPath` all point at `/dashboard/...`.

## Homepage architecture

`src/app/page.tsx` imports `home.css` and renders `HomePageShell` from
`src/app/home-page.tsx`. The shell owns only two pieces of shared state
(routing strategy and demo language) and the reveal observer; every scene is a
client component with its own animation loop and cleanup.

Scene order (the numbers match the `Scene NN` rail labels):

| # | Component | Purpose |
|---|---|---|
| hero | `home-hero` | Endpoint promise, live routing diagram, endpoint switcher |
| 02 | `home-router` | Strategy picker, candidate scores, winner, code sample |
| 03 | `home-static` | Static policy vs learned router, same interface |
| 04 | `home-trace` | Step-by-step routing trace with scores and fallback |
| 05 | `home-runtimes` | Local Node/SQLite and Cloudflare Worker parity |
| 06 | `home-catalog` | Filterable sample catalog |
| 07 | `home-security` | Key handling and prompt-logging switch |
| 08 | `home-how` | Three-step integration guide |
| 09 | `home-demo` | Single API call, response, and trace in three languages |
| 10 | `home-roadmap` | Phase track plus readable phase cards |
| 11 | `home-faq` | Accessible accordion |
| 12 | `home-cta` | Final playground / sign-in call to action |

Supporting components: `home-nav`, `home-footer`.

## Decisions

- **The marketing page is permanently dark.** The diagrams are drawn for a
  dark canvas (light text on translucent panels), so `.homepage` carries the
  `.dark` M3 role set. The console keeps its own light/dark theme behavior.
- **All color, radius, and type sizes are tokens.** `home.css` maps `--energy-0..4`
  onto M3 roles (primary, tertiary, secondary, warning, success) and defines the
  local type scale and spacing units. No scene stylesheet hard-codes hex values;
  the only fixed colors left are inside the illustrative SVGs, which are treated
  as artwork.
- **Scenes reveal once.** `HomePageShell` adds `.is-revealed` with an
  `IntersectionObserver`; CSS owns the transition and `prefers-reduced-motion`
  disables it entirely.
- **Chapter rails follow scroll position.** `home-motion.ts` writes `--scene-p`
  and `--scene-focus` per section. The rail line fills with `scaleX` and the
  scene tag/eyebrow emphasis follows focus, so all motion stays transform- and
  opacity-only and the page never reflows. Reduced-motion users get the static
  end state.
- **SVG gradient stops use `style={{ stopColor }}`**, not the `stopColor`
  attribute: `var()` is invalid in presentation attributes. Horizontal lines use
  solid strokes because an `objectBoundingBox` gradient on a zero-height line
  never paints.
- **Illustrative diagrams are hidden below 600 px** where their labels would
  render smaller than readable text: the static flow, security diagram, and
  roadmap track. Their content remains in the cards and step lists.

## Accessibility

- Mobile menu: `aria-expanded`, `aria-controls`, scrim, Escape to close, and
  links close the panel on navigation.
- FAQ: proper `role="list"`/`listitem`, trigger/region pairing via `useId`.
- Prompt-logging switch: `aria-pressed` plus `aria-labelledby` pointing at the
  visible label.
- Scrollable code blocks are keyboard focusable (`tabIndex={0}`).
- Decorative visuals are `aria-hidden`; interactive endpoint and runtime
  controls are real buttons with `aria-pressed`.
- Axe (WCAG 2.1 A/AA): **0 violations** at 390 px and 1280 px.

## Verification

- `npm run typecheck` — pass
- `npm run lint` — pass (2 pre-existing warnings: TanStack Virtual memoization
  in `data-list.tsx`, and `window.location.href` in `lib/api/client.ts`)
- `npm run test` — 312/312 pass
- `npm run build` — pass; `/` is prerendered
- Headless Chrome review at 390, 720, and 1280 px (light and dark color
  schemes; the page is dark by design) — no console errors, no horizontal
  overflow
- Screenshots: `test-results/homepage/` (full pages, per-section, mobile menu)

## Follow-ups worth considering

- Add a real interactive catalog preview or live request against the local
  gateway in the demo scene.
- Consider whether a future light-mode marketing variant is wanted; that would
  require reworking the SVG artwork colors, not just the page tokens.
