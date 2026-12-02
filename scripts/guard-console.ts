#!/usr/bin/env tsx
/**
 * Console freeze guard.
 *
 * The admin console's look, layout, components, copy and routes are frozen for
 * this milestone. This script hashes every protected file and fails when one
 * of them changes outside the explicit allowlist.
 *
 *   npm run guard:console          verify (exit 1 on a violation)
 *   npm run guard:console:update   rewrite the baseline
 *
 * There is no git repository in this checkout, so the baseline manifest is the
 * reference state rather than a commit. The manifest is committed alongside the
 * code, which makes the guard work in CI the same way.
 */
import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, sep } from "node:path";

/** Directories whose contents are frozen. */
const PROTECTED_ROOTS = ["src", "public"];

/**
 * The only permitted touches. Keep this list short: every entry is a place the
 * console is allowed to move during this milestone.
 */
const ALLOWLIST = [
  // 1. Login page (replaces the admin-token form with email + password).
  "src/app/login/",
  // 2. One account menu plus its single mount point in the existing top bar.
  "src/components/shell/account-menu.tsx",
  "src/components/shell/top-app-bar.tsx",
  // 3. Non-visual auth plumbing.
  "src/lib/auth/",
  "src/lib/api/client.ts",
  "src/lib/api/queries.ts",
  // MSW handlers mirror the new auth endpoints. Test data only, never rendered.
  "src/lib/mock/handlers.ts",
  "src/components/providers.tsx",
  // Route guards and the login redirect live in the shell; the guard records a
  // diff but review must confirm it is non-visual and adds no markup.
  "src/components/shell/app-shell.tsx",
  // 4. Routing decision moved from a side sheet to a centered dialog, on
  // explicit request. This one is a visual change, not freeze-safe plumbing.
  "src/features/routing/routing-view.tsx",
];

const BASELINE = ".guard/console-baseline.json";
const IGNORED = new Set([".DS_Store"]);

interface Manifest {
  generatedAt: string;
  roots: string[];
  allowlist: string[];
  files: Record<string, string>;
}

function sha256(content: Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

async function walk(root: string, out: string[]): Promise<void> {
  if (!existsSync(root)) return;
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (IGNORED.has(entry.name)) continue;
    const path = join(root, entry.name);
    if (entry.isDirectory()) await walk(path, out);
    else if (entry.isFile()) out.push(path);
  }
}

async function manifest(): Promise<Manifest> {
  const files: Record<string, string> = {};
  for (const root of PROTECTED_ROOTS) {
    const paths: string[] = [];
    await walk(root, paths);
    for (const path of paths) {
      const key = path.split(sep).join("/");
      files[key] = sha256(await readFile(path));
    }
  }
  const sorted = Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)));
  return {
    generatedAt: new Date().toISOString(),
    roots: PROTECTED_ROOTS,
    allowlist: ALLOWLIST,
    files: sorted,
  };
}

function allowed(path: string): boolean {
  return ALLOWLIST.some((prefix) => path === prefix || (prefix.endsWith("/") ? path.startsWith(prefix) : path.startsWith(`${prefix}/`)));
}

async function main(): Promise<void> {
  const update = process.argv.includes("--update");
  const current = await manifest();

  if (update) {
    await writeFile(BASELINE, `${JSON.stringify(current, null, 2)}\n`, "utf8");
    console.log(`guard-console: baseline written (${Object.keys(current.files).length} files) -> ${BASELINE}`);
    return;
  }

  if (!existsSync(BASELINE)) {
    console.error(`guard-console: no baseline at ${BASELINE}. Run npm run guard:console:update on the frozen tree first.`);
    process.exit(2);
  }

  const baseline = JSON.parse(await readFile(BASELINE, "utf8")) as Manifest;
  const changes: string[] = [];
  const violations: string[] = [];

  const keys = new Set([...Object.keys(baseline.files), ...Object.keys(current.files)]);
  for (const key of [...keys].sort()) {
    const before = baseline.files[key];
    const after = current.files[key];
    if (before === after) continue;
    const kind = before === undefined ? "added" : after === undefined ? "deleted" : "modified";
    changes.push(`${kind.padEnd(8)} ${key}`);
    if (!allowed(key)) violations.push(`${kind} ${key}`);
  }

  const allowedChanges = changes.filter((line) => {
    const path = line.split(/\s+/)[1];
    return path !== undefined && allowed(path);
  });

  const report = {
    baseline: baseline.generatedAt,
    checked: Object.keys(current.files).length,
    allowedChanges,
    violations,
  };
  await writeFile(".guard/console-diff.json", `${JSON.stringify(report, null, 2)}\n`, "utf8");

  if (changes.length === 0) {
    console.log(`guard-console: OK — ${report.checked} protected files match the baseline. Nothing in the console moved.`);
    return;
  }

  console.log(`guard-console: ${allowedChanges.length} allowed change(s), ${violations.length} violation(s).`);
  for (const line of allowedChanges) console.log(`  allowed  ${line}`);
  for (const line of violations) console.error(`  BLOCKED  ${line}`);

  if (violations.length > 0) {
    console.error(
      "\nguard-console: the admin console is frozen. Revert the blocked files above, or extend\n" +
        "ALLOWLIST in scripts/guard-console.ts only if I approve the exception.",
    );
    process.exit(1);
  }

  console.log("guard-console: every change is inside the allowlist. Visual review still required.");
}

/** Exported for the unit test: the allowlist must stay narrow. */
export { ALLOWLIST, allowed };

if (process.argv[1] && process.argv[1].endsWith("guard-console.ts")) {
  await main();
}
