/**
 * Zero-key routing plan: rank over the full catalog, then over what is actually
 * reachable, and print both. Nothing here calls a provider.
 *
 *   npm run route -- --explain '{"model":"router/best","messages":[...]}'
 *   npm run route -- --json '{"model":"router/best"}' | jq .
 *
 * The available plan is always filtered by real keys and by local runtimes that
 * answered discovery; the overall plan always ranks the whole catalog. So
 * `--assume-available` (alias `--all`, kept for the old invocation) changes
 * nothing: pretending to have keys must never leak into what is reported as
 * available. `--no-local` skips discovery, so the check makes no network calls.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadCatalogIndex } from "../server/catalog/load";
import type { CatalogIndex } from "../server/catalog/index";
import { ProfileIndex } from "../server/research/index";
import { parseRouterModel, createRanker } from "../server/router/learned/ranker";
import { createValueRouter, parseValueArtifact } from "../server/router/value/rank";
import { planComparison } from "../server/router/plan";
import { defaultPolicy, loadPolicy, type PolicyConfig } from "../server/router/policy";
import { summarizeComparison } from "../server/router/explain";
import { hashString } from "../server/core/rng";
import type { EndpointStat } from "../server/router/stats";

const DISCOVERY_TIMEOUT_MS = 300;

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const flags = new Set(argv.filter((arg) => arg.startsWith("--")));
  const asJson = flags.has("--json");
  const discover = !flags.has("--no-local") && !flags.has("--no-discover");
  const json = argv.find((arg) => !arg.startsWith("--"));

  if (!json) {
    console.error(
      'Usage: npm run route -- --explain \'{"model":"router/best","messages":[...]}\' [--assume-available] [--json] [--no-local]',
    );
    process.exit(2);
  }

  const catalogPath = process.env.CATALOG_PATH ?? resolve(process.cwd(), "catalog/snapshot.json");
  if (!existsSync(catalogPath)) {
    console.error(`No catalog at ${catalogPath}. Run \`npm run catalog:sync\` first.`);
    process.exit(2);
  }
  const overlayPath = process.env.ROUTING_RESEARCH_PATH ?? (process.env.CATALOG_PATH ? null : resolve("catalog/research/routing-catalog.json"));
  const catalog = loadCatalogIndex(
    readFileSync(catalogPath, "utf8"),
    overlayPath && existsSync(overlayPath) ? readFileSync(overlayPath, "utf8") : undefined,
    process.env.CLOUDFLARE_ACCOUNT_ID,
  );

  const policyPath = process.env.ROUTING_CONFIG_PATH ?? resolve(process.cwd(), "routing.config.yaml");
  let policy: PolicyConfig = defaultPolicy();
  if (existsSync(policyPath)) {
    try {
      policy = loadPolicy(readFileSync(policyPath, "utf8"));
    } catch (error) {
      console.error(`Policy rejected (${(error as Error).message}); using the default policy.`);
    }
  }

  const researchPath = resolve(process.cwd(), "catalog/research/index.json");
  const research = existsSync(researchPath) ? ProfileIndex.parse(readFileSync(researchPath, "utf8")) : undefined;
  const modelPath = resolve(process.cwd(), "catalog/research/router-model.json");
  const valuePath = process.env.ROUTER_VALUE_PATH ?? "catalog/research/router-value.v1.json";
  const value = existsSync(valuePath) ? createValueRouter(parseValueArtifact(readFileSync(valuePath, "utf8"))) : undefined;
  const ranker = existsSync(modelPath) ? createRanker(parseRouterModel(readFileSync(modelPath, "utf8"))) : undefined;

  // Three availability states: keyed, local up, local down.
  const configuredProviders = new Set<string>();
  for (const provider of catalog.listProviders()) {
    if (provider.kind === "local") continue;
    if (provider.auth.envVar && process.env[provider.auth.envVar]) configuredProviders.add(provider.id);
  }

  const { up: localUp, down: localDown } = discover
    ? await discoverLocalProviders(catalog)
    : { up: new Set<string>(), down: localDownFor(catalog) };
  for (const id of localUp) configuredProviders.add(id);

  const request = JSON.parse(json) as Record<string, unknown>;
  const seed = Number.parseInt(hashString(JSON.stringify(request)), 16) || 1;
  const stats = await loadEndpointStats();

  const comparison = planComparison(request as never, {
    catalog,
    policy,
    configuredProviders,
    ...(research ? { research } : {}),
    ...(ranker ? { ranker } : {}),
    ...(value ? { value } : {}),
    ...(localDown.size ? { localProvidersDown: localDown } : {}),
    ...(stats.size ? { stats } : {}),
    seed,
    now: Date.now(),
  });

  if (asJson) {
    console.log(JSON.stringify({ ...comparison, summary: summarizeComparison(comparison).lines }, null, 2));
    return;
  }

  for (const line of summarizeComparison(comparison).lines) console.log(line);
  if (!ranker) console.error("[route] no trained ranker found; run `npm run train:router` to enable learned ordering.");
}

async function loadEndpointStats(): Promise<Map<string, EndpointStat>> {
  const path = process.env.ENDPOINT_STATS_PATH ?? resolve(process.cwd(), "data/endpoint-stats.json");
  if (!existsSync(path)) return new Map();
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, EndpointStat>;
    const stats = new Map<string, EndpointStat>();
    for (const [id, stat] of Object.entries(raw)) {
      if (stat && typeof stat === "object" && typeof stat.sampleCount === "number") stats.set(id, { ...stat, endpointId: id });
    }
    return stats;
  } catch {
    console.error(`[route] ignored unreadable stats file at ${path}`);
    return new Map();
  }
}

function localDownFor(catalog: CatalogIndex): Set<string> {
  return new Set(catalog.listProviders().filter((provider) => provider.kind === "local").map((provider) => provider.id));
}

async function discoverLocalProviders(
  catalog: CatalogIndex,
): Promise<{ up: Set<string>; down: Set<string> }> {
  const up = new Set<string>();
  const down = new Set<string>();
  const locals = catalog.listProviders().filter((provider) => provider.kind === "local");

  await Promise.all(
    locals.map(async (provider) => {
      try {
        const response = await fetch(`${provider.baseUrl.replace(/\/$/, "")}/models`, {
          signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
        });
        (response.ok ? up : down).add(provider.id);
      } catch {
        down.add(provider.id);
      }
    }),
  );

  return { up, down };
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
