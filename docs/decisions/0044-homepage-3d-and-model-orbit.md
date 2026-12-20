# 0044: Homepage 3D backdrop and model orbit

Status: accepted (2026-12-20).

## Decision

The marketing homepage (`/`) gets two scroll-driven pieces.

### 1. WebGL backdrop (`home-backdrop.tsx`, `home-backdrop-scene.ts`)

A three.js particle field is fixed behind the whole page.

- **Shapes:** each section names a shape with `data-backdrop`. There are five:
  - core: a sphere;
  - routes: lanes fanning out to the models;
  - trace: a double helix;
  - catalog: a rippling grid;
  - answer: a spiral.
- **Movement:** the field holds a shape while its section is centred, then
  morphs to the next. Particles leave a little after one another. `stageAt` is
  a pure function with a unit test.
- **Colour:** the colours come from the M3 tokens, read at runtime.

**Cost:**
- three.js loads with `import()` when the page is idle, so it is a separate
  chunk and never delays the first paint.
- There are 5,200 points on desktop and 2,200 on phones, and the pixel ratio is
  capped at 1.75.
- Rendering stops while the tab is hidden.
- There is no backdrop with reduced motion or without WebGL; the existing CSS
  background stays.

### 2. Model orbit (`home-models.tsx`, `home-orbit.css`)

A pinned section after the hero.

**What it shows:**
- Model marks fly into a tilted 3D orbit.
- They light up one at a time as the reader scrolls.
- They fall into the router core. Claude stays beside the core as the model
  that fits.
- Three steps beside the orbit follow the same progress.

**How it works:**
- Pure CSS 3D. It reads `--scene-p` and `--pin-p` from the existing scroll
  choreography, so nothing re-renders. The choreography now writes `--pin-p` on
  phones too, for pins without a card runway.
- With reduced motion the section is a static orbit at normal height.
- The rings are a flat tilted layer behind the orbit, not part of its 3D
  scene. When they shared it, chips that crossed the ring plane were split and
  half hidden, and glows were cut into rectangles.
- The logo in focus moves toward the viewer by up to one orbit radius, so its
  label draws in front of a neighbour's chip. The label sits on a soft pill, so
  it reads over a chip or the particles.

The hero marquee also shows each model family's mark.

## Logos

- **Source:** marks come from Simple Icons (CC0 path data): Claude, Gemini,
  DeepSeek, Meta (Llama), Mistral, Qwen, Cloudflare (Workers AI) and Ollama.
  They are drawn unaltered and single-colour.
- **Brand colour:** this is logo data, not UI colour. It tints a mark only while
  that mark is in focus. Near-black brand colours keep the text colour.
- **OpenAI:** OpenAI's mark is not in Simple Icons. The ChatGPT mark uses the
  path data of Wikimedia Commons `File:ChatGPT-Logo.svg`, unaltered, in
  `src/app/home-logo-chatgpt.ts`. Commons lists that file as public domain,
  because the shape is too simple for copyright, and notes it is still
  OpenAI's trademark. The file's SHA-1 matched the one Commons publishes. The
  mark has no brand colour, so it keeps the text colour.
- **Note:** a line under the orbit says names and logos belong to their owners.

## Accessibility

- Axe reports no serious violations, with or without reduced motion.
- Dimmed text uses the muted text colour, not opacity, so it keeps AA contrast.
- Orbit text never sits half-faded. Chips fade with the scroll, but a label
  shows once its logo has landed and goes when the merge starts, and the maker
  line shows only while the logo is in focus. Axe is clean at 21 scroll points
  down the page, on desktop and phone.
- The orbit is a labelled list. The backdrop is `aria-hidden`.
