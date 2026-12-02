/**
 * Budget gate for the built landing page. Runs last in `npm run build`, so the
 * numbers come from the same files a visitor downloads.
 *
 * Budgets are gzipped transfer sizes. Raise one only with a measured reason.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const here = dirname(fileURLToPath(import.meta.url));
const dist = resolve(here, "../dist");
const assets = join(dist, "assets");

const BUDGETS = {
  js: 150 * 1024,
  css: 25 * 1024,
  font: 200 * 1024,
} as const;

const kb = (bytes: number) => `${(bytes / 1024).toFixed(1)} KB`;

async function walk(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(path)));
    else files.push(path);
  }
  return files;
}

const files = await walk(assets);
const totals = { js: 0, css: 0 };
const failures: string[] = [];

for (const file of files) {
  const extension = extname(file);
  const bytes = gzipSync(await readFile(file)).length;
  if (extension === ".js") {
    totals.js += bytes;
    console.log(`[web] ${kb(bytes).padStart(9)}  ${file.slice(dist.length + 1)}`);
  } else if (extension === ".css") {
    totals.css += bytes;
    console.log(`[web] ${kb(bytes).padStart(9)}  ${file.slice(dist.length + 1)}`);
  } else if (extension === ".woff2") {
    const raw = (await stat(file)).size;
    if (raw > BUDGETS.font) {
      failures.push(`${file.slice(dist.length + 1)} is ${kb(raw)} raw, over the ${kb(BUDGETS.font)} font budget`);
    }
  }
}

if (totals.js > BUDGETS.js) failures.push(`JavaScript is ${kb(totals.js)}, over the ${kb(BUDGETS.js)} budget`);
if (totals.css > BUDGETS.css) failures.push(`CSS is ${kb(totals.css)}, over the ${kb(BUDGETS.css)} budget`);

console.log(`[web] budget: ${kb(totals.js)} JS / ${kb(totals.css)} CSS (gzip)`);

if (failures.length > 0) {
  for (const failure of failures) console.error(`[web] budget exceeded: ${failure}`);
  process.exit(1);
}
