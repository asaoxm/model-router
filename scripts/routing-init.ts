/**
 * Generate a routing policy from configured endpoints and research evidence.
 *
 *   npm run routing:init -- --style quality --dry-run
 *   npm run routing:init -- --style balanced --force
 *
 * Existing policies are compared before writing. Use --force to replace one.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { stringify } from "yaml";
import { loadCatalogIndex } from "../server/catalog/load";
import { loadPolicy } from "../server/router/policy";
import { generateStaticPolicy, POLICY_STYLES, type PolicyStyle } from "../server/router/generate-policy";
import { ProfileIndex } from "../server/research/index";

const args = process.argv.slice(2);
const value = args.find((arg) => arg.startsWith("--style="))?.slice("--style=".length)
  ?? (args.includes("--style") ? args[args.indexOf("--style") + 1] : "balanced");
if (!POLICY_STYLES.includes(value as PolicyStyle)) throw new Error(`Use --style ${POLICY_STYLES.join("|")}.`);
const style = value as PolicyStyle;
const output = process.env.ROUTING_CONFIG_PATH ?? resolve("routing.config.yaml");
const read = (file: string | null) => file && existsSync(file) ? readFileSync(file, "utf8") : undefined;
const snapshot = readFileSync(process.env.CATALOG_PATH ?? resolve("catalog/snapshot.json"), "utf8");
const catalog = loadCatalogIndex(snapshot, read(process.env.ROUTING_RESEARCH_PATH
  ?? (process.env.CATALOG_PATH ? null : resolve("catalog/research/routing-catalog.json"))), process.env.CLOUDFLARE_ACCOUNT_ID);
const profile = read(process.env.RESEARCH_INDEX_PATH ?? resolve("catalog/research/index.json"));
const available = new Set<string>();
await Promise.all(catalog.listProviders().map(async (provider) => {
  if (provider.kind !== "local") {
    if (provider.auth.envVar && process.env[provider.auth.envVar]) available.add(provider.id);
    return;
  }
  try {
    const response = await fetch(`${provider.baseUrl.replace(/\/$/, "")}/models`, { signal: AbortSignal.timeout(300) });
    if (response.ok) available.add(provider.id);
  } catch {
    // The runtime is offline.
  }
}));

const { policy, explanations } = generateStaticPolicy(catalog, available, style, profile ? ProfileIndex.parse(profile) : undefined);
const next = `# Generated with routing:init --style ${style}\n${explanations.map((entry) => `# ${entry}`).join("\n")}\n${stringify(policy)}`;
loadPolicy(next);
const previous = read(output);
if (previous === next) {
  console.log("Routing policy is already up to date.");
} else {
  if (previous) {
    const before = previous.replace(/\r\n/g, "\n").trimEnd().split("\n");
    const after = next.trimEnd().split("\n");
    let start = 0;
    while (start < Math.min(before.length, after.length) && before[start] === after[start]) start++;
    let end = 0;
    while (end < Math.min(before.length, after.length) - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
    console.log(`--- ${output}\n+++ Generated ${style} policy\n@@ -${start + 1},${before.length - start - end} +${start + 1},${after.length - start - end} @@`);
    for (const line of before.slice(start, before.length - end)) console.log(`-${line}`);
    for (const line of after.slice(start, after.length - end)) console.log(`+${line}`);
  } else {
    console.log(args.includes("--dry-run") ? next : explanations.join("\n"));
  }
  if (!args.includes("--dry-run") && (!previous || args.includes("--force"))) {
    writeFileSync(output, next, "utf8");
    console.log(`Wrote ${output}.`);
  } else if (previous && !args.includes("--dry-run")) {
    console.log("Pass --force to apply the displayed changes.");
  }
}
