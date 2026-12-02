/**
 * Lighthouse budget run.
 *
 * `lhci` serves `dist` itself, so no dev server is needed. Chrome comes from
 * Playwright's install, which keeps the browser path out of the config and
 * means a machine that can run the e2e suite can run the budgets too.
 *
 * Environment quirk: this machine hands Chrome a Windows-style temp path, and
 * Chrome then creates its singleton socket in a directory literally named
 * `C:\Users\...` inside the working directory. Turbopack walks `apps/web` and
 * panics on that socket, breaking the next console build. Pin the temp
 * directory and sweep any stray directory afterwards.
 */
import { spawnSync } from "node:child_process";
import { readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tmp = "/tmp";

function removeStrayChromeDirs(): void {
  for (const entry of readdirSync(packageRoot)) {
    if (!entry.startsWith("C:")) continue;
    rmSync(join(packageRoot, entry), { recursive: true, force: true });
    console.warn(`[web] removed stray Chrome temp directory "${entry}"`);
  }
}

let chromePath: string | undefined;
try {
  chromePath = (require("@playwright/test") as typeof import("@playwright/test")).chromium.executablePath();
} catch {
  console.warn("[web] Lighthouse: Playwright Chromium not found, using the system Chrome");
}

removeStrayChromeDirs();

const result = spawnSync(process.platform === "win32" ? "lhci.cmd" : "lhci", ["autorun", "--config=./lighthouserc.json"], {
  stdio: "inherit",
  env: {
    ...process.env,
    ...(chromePath ? { CHROME_PATH: chromePath } : {}),
    TMPDIR: tmp,
    TMP: tmp,
    TEMP: tmp,
  },
});

removeStrayChromeDirs();

if (result.error) {
  console.error(`[web] Lighthouse could not start: ${result.error.message}`);
  process.exit(1);
}

process.exit(result.status ?? 1);
