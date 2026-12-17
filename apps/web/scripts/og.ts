/**
 * Build-time Open Graph image.
 *
 * Crawlers do not render SVG reliably, so the card is a real PNG. It is drawn
 * once here with the same generated M3 tokens and catalog counts as the page —
 * no network access, and no browser work at request time. If Chromium or the
 * brand font is not available the build keeps the committed image and only warns.
 */
import { readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { catalogStats } from "../src/generated/stats";
import { formatCount } from "../src/lib/format";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

const theme = await readFile(resolve(here, "../src/generated/theme.css"), "utf8");
const markSvg = await readFile(resolve(here, "../public/favicon.svg"), "utf8");

let fontCss = "";
try {
  const font = await readFile(
    resolve(here, "../node_modules/@fontsource-variable/google-sans-flex/files/google-sans-flex-latin-wght-normal.woff2"),
  );
  fontCss = `@font-face{font-family:Brand;src:url(data:font/woff2;base64,${font.toString("base64")}) format("woff2");font-weight:100 1000;font-display:block;}`;
} catch {
  // A system-font card would replace the committed one with a different look on
  // every machine. Keep the committed image instead, as when Chromium is missing.
  console.warn("[web] og: brand font not installed (run `npm run install:web`); keeping the committed image");
  process.exit(0);
}

const models = formatCount(catalogStats.models);
const endpoints = formatCount(catalogStats.endpoints);
const providers = formatCount(catalogStats.providers);

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><style>
${theme}
${fontCss}
*{box-sizing:border-box;margin:0}
body{width:1200px;height:630px;overflow:hidden;background:var(--md-sys-color-surface);color:var(--md-sys-color-on-surface);font-family:Brand,Roboto,system-ui,sans-serif}
.card{position:relative;width:1200px;height:630px;padding:64px;display:grid;grid-template-columns:1fr 400px;gap:48px;align-items:center}
.card::before{content:"";position:absolute;inset:0;background:radial-gradient(circle at 12% 8%,color-mix(in srgb,var(--md-sys-color-primary) 16%,transparent),transparent 55%)}
.copy{position:relative}
.brand{display:flex;align-items:center;gap:14px;font-size:26px;font-weight:600}
.mark{display:flex;align-items:center;justify-content:center;width:52px;height:52px;border-radius:14px}
.mark svg{display:block;width:100%;height:100%}
.eyebrow{margin-top:56px;color:var(--md-sys-color-primary);font-size:16px;font-weight:600;letter-spacing:1px;text-transform:uppercase}
h1{margin-top:14px;font-size:64px;line-height:1.05;letter-spacing:-1.5px;font-weight:600}
p.lede{margin-top:22px;max-width:640px;color:var(--md-sys-color-on-surface-variant);font-size:23px;line-height:1.45}
.stats{margin-top:32px;font-size:17px;font-weight:500;color:var(--md-sys-color-on-surface-variant)}
.stats b{color:var(--md-sys-color-on-surface)}
.graph{position:relative;padding:26px;border:1px solid var(--md-sys-color-outline-variant);border-radius:28px;background:var(--md-sys-color-surface-container-low);box-shadow:0 12px 32px rgb(0 0 0 / 0.10)}
.node{padding:14px 16px;border:1px solid var(--md-sys-color-outline-variant);border-radius:14px;background:var(--md-sys-color-surface-container)}
.node.chosen{border-color:var(--md-sys-color-primary);background:var(--md-sys-color-primary-container);color:var(--md-sys-color-on-primary-container)}
.node strong{display:block;font-size:17px;font-weight:600}
.node span{display:block;margin-top:2px;font-size:13px;opacity:.8}
.router{margin:16px 0;padding:16px;border-radius:16px;background:var(--md-sys-color-secondary-container);color:var(--md-sys-color-on-secondary-container);border:1px solid var(--md-sys-color-secondary)}
.caption{margin-top:18px;padding-top:14px;border-top:1px solid var(--md-sys-color-outline-variant);font-size:13px;color:var(--md-sys-color-on-surface-variant)}
.dot{display:inline-block;width:8px;height:8px;margin-right:8px;border-radius:99px;background:var(--md-sys-color-success)}
</style></head>
<body><main class="card">
  <div class="copy">
    <div class="brand"><span class="mark">${markSvg}</span><span>ModelRouter</span></div>
    <p class="eyebrow">Static routing, fully explained</p>
    <h1>One endpoint.<br>Every model.<br>A decision you can read.</h1>
    <p class="lede">An OpenAI-compatible gateway with a deterministic router. Change your base URL, keep your client.</p>
    <p class="stats"><b>${endpoints}</b> endpoints · <b>${models}</b> models · <b>${providers}</b> providers</p>
  </div>
  <div class="graph">
    <div class="node"><strong>POST /chat</strong><span>+ /completions</span></div>
    <div class="router"><strong style="font-size:17px">Static router</strong><span style="display:block;margin-top:2px;font-size:13px">6 pure stages · seed 42</span></div>
    <div class="node chosen"><strong>Large option</strong><span>chosen · reason recorded</span></div>
    <div class="node" style="margin-top:12px"><strong>Small option</strong><span>fallback 1</span></div>
    <p class="caption"><span class="dot"></span>Nothing was sent to a model.</p>
  </div>
</main></body></html>`;

try {
  const { chromium } = require("@playwright/test") as typeof import("@playwright/test");
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
  await page.setContent(html, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  const png = await page.screenshot({ type: "png", clip: { x: 0, y: 0, width: 1200, height: 630 } });
  await browser.close();
  await writeFile(resolve(here, "../public/og.png"), png);
  console.log(`[web] og: wrote public/og.png (${Math.round(png.byteLength / 1024)} KB)`);
} catch (error) {
  console.warn(`[web] og: skipped image rendering (${(error as Error).message.split("\n")[0]})`);
}
