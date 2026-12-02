import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const repository = fileURLToPath(new URL("../", import.meta.url));
const destination = resolve(process.argv[2] ?? "training/data/exports/routerlm-collection/collector.mjs");
if (process.argv.length > 3 || !destination.endsWith(".mjs")) {
  throw new Error("Pass at most one .mjs output path.");
}

await build({
  absWorkingDir: repository, entryPoints: ["scripts/routerlm-collect.ts"],
  outfile: destination, bundle: true, platform: "node", format: "esm", target: "node22",
  // Some bundled dependencies load Node built-ins through CommonJS.
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
});
console.log(destination);
