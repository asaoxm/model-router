/**
 * Catalog sync: fetch models.dev (public, MIT), normalize every provider
 * offering into one canonical Model and many Endpoints, and write
 * catalog/snapshot.json plus catalog/report.md.
 *
 * Run with `npm run catalog:sync`. Use `--input <file>` to replay a downloaded
 * payload offline (the committed snapshot is generated this way).
 *
 * Runtime-specific by design: node:fs and network live here, not in the
 * portable core.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { SOURCE_URL, buildSnapshot, type BuildReport, type Payload } from "../server/catalog/build";
import { snapshotSchema, type CatalogSnapshot } from "../server/catalog/schema";

interface Args {
  input: string | null;
  out: string;
  sourceUrl: string;
  /** Validate a normalized snapshot instead of regenerating the catalog. */
  snapshot: string | null;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { input: null, out: "catalog", sourceUrl: SOURCE_URL, snapshot: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--input") args.input = argv[++i] ?? null;
    else if (arg === "--out") args.out = argv[++i] ?? "catalog";
    else if (arg === "--source") args.sourceUrl = argv[++i] ?? SOURCE_URL;
    else if (arg === "--snapshot") args.snapshot = argv[++i] ?? null;
  }
  return args;
}

/** Re-validate the committed snapshot without pretending it is a models.dev payload. */
async function verifySnapshot(path: string): Promise<void> {
  const text = await readFile(path, "utf8");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`${path} is not valid JSON.`);
  }
  const parsed = snapshotSchema.parse(raw);
  const referencedModels = new Set(parsed.models.map((model) => model.id));
  const referencedProviders = new Set(parsed.providers.map((provider) => provider.id));
  const danglingModels = parsed.endpoints.filter((endpoint) => !referencedModels.has(endpoint.modelId));
  const danglingProviders = parsed.endpoints.filter((endpoint) => !referencedProviders.has(endpoint.providerId));
  const duplicateIds = parsed.endpoints.length - new Set(parsed.endpoints.map((endpoint) => endpoint.id)).size;
  const nonIntegerPrices = parsed.endpoints.filter(
    (endpoint) =>
      !Number.isInteger(endpoint.pricing.promptPico) || !Number.isInteger(endpoint.pricing.completionPico),
  );
  if (parsed.counts.endpoints < 1_000) {
    throw new Error(`Catalog only has ${parsed.counts.endpoints} endpoints; the gate is 1000.`);
  }
  if (parsed.counts.endpoints !== parsed.endpoints.length || parsed.counts.models !== parsed.models.length) {
    throw new Error("Catalog counts do not match the snapshot arrays.");
  }
  if (danglingModels.length > 0) throw new Error(`Catalog has ${danglingModels.length} endpoints with no model.`);
  if (danglingProviders.length > 0) throw new Error(`Catalog has ${danglingProviders.length} endpoints with no provider.`);
  if (duplicateIds > 0) throw new Error(`Catalog has ${duplicateIds} duplicate endpoint ids.`);
  if (nonIntegerPrices.length > 0) throw new Error("Catalog has non-integer pico-USD prices.");
  console.log(
    `catalog: ${parsed.counts.providers} providers, ${parsed.counts.models} models, ${parsed.counts.endpoints} endpoints — verified`,
  );
}

async function loadPayload(args: Args): Promise<{ payload: Payload; fetchedAt: string; bytes: number }> {
  if (args.input) {
    const raw = await readFile(args.input, "utf8");
    return { payload: JSON.parse(raw) as Payload, fetchedAt: new Date().toISOString(), bytes: Buffer.byteLength(raw) };
  }
  const response = await fetch(args.sourceUrl, { headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error(`Catalog source returned ${response.status}.`);
  const raw = await response.text();
  return { payload: JSON.parse(raw) as Payload, fetchedAt: new Date().toISOString(), bytes: Buffer.byteLength(raw) };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.snapshot) {
    await verifySnapshot(args.snapshot);
    return;
  }
  const { payload, fetchedAt, bytes } = await loadPayload(args);

  // Validates before writing; a broken snapshot must never reach the runtime.
  const { snapshot: parsed, report } = buildSnapshot(payload, fetchedAt);

  const outDir = resolve(args.out);
  await mkdir(outDir, { recursive: true });
  await writeFile(resolve(outDir, "snapshot.json"), JSON.stringify(parsed));
  await writeFile(resolve(outDir, "report.md"), renderReport(parsed, report, bytes));

  console.log(
    `catalog: ${parsed.counts.providers} providers, ${parsed.counts.models} models, ${parsed.counts.endpoints} endpoints -> ${outDir}/snapshot.json`,
  );
}

function renderReport(
  snapshot: CatalogSnapshot,
  report: BuildReport,
  bytes: number,
): string {
  const byProvider = new Map<string, number>();
  const bySize = new Map<string, number>();
  let tools = 0;
  let vision = 0;
  let zeroPriced = 0;
  let aliasCount = 0;
  for (const endpoint of snapshot.endpoints) {
    byProvider.set(endpoint.providerId, (byProvider.get(endpoint.providerId) ?? 0) + 1);
    if (endpoint.supportedParameters.includes("tools")) tools++;
    if (endpoint.supportedParameters.includes("vision")) vision++;
    if (endpoint.pricing.promptPico === 0 && endpoint.pricing.completionPico === 0) zeroPriced++;
  }
  for (const model of snapshot.models) {
    bySize.set(model.sizeClass ?? "unknown", (bySize.get(model.sizeClass ?? "unknown") ?? 0) + 1);
    aliasCount += model.aliases.length;
  }
  const top = [...byProvider.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15);

  return `# Catalog report

Generated: ${new Date(snapshot.generatedAt).toISOString()}
Version: \`${snapshot.version}\`
Source: [models.dev](${snapshot.source.url}) — ${snapshot.source.license}
Raw payload: ${(bytes / 1024 / 1024).toFixed(1)} MB

## Counts

| Metric | Value |
| --- | --- |
| Providers | ${snapshot.counts.providers} |
| Canonical models | ${snapshot.counts.models} |
| Endpoints | **${snapshot.counts.endpoints}** |
| Endpoints with tools | ${tools} |
| Endpoints with vision | ${vision} |
| Zero-priced endpoints | ${zeroPriced} |
| Aliases | ${aliasCount} |

Gate: at least 1,000 endpoints — **${snapshot.counts.endpoints >= 1_000 ? "met" : "NOT met"}**.

## Size classes (heuristic, overridable)

${[...bySize.entries()].map(([size, count]) => `- ${size}: ${count}`).join("\n")}

Size class is derived from the parameter count in the model name when present,
otherwise from the highest output price per million tokens. It is routing
metadata, not a benchmark result.

## Top providers by endpoints

${top.map(([id, count]) => `- ${id}: ${count}`).join("\n")}

## Skipped

- Providers (${report.skippedProviders.length}): ${report.skippedProviders.map((p) => `${p.id} (${p.reason})`).join(", ") || "none"}
- Models without pricing: ${report.unpriced}
- Duplicate endpoint ids disambiguated: ${report.duplicateEndpointIds}
- Alias conflicts: ${report.aliasConflicts}

## Caveats

Prices go stale and differ per provider. Every endpoint keeps its \`fetchedAt\`;
provider-reported usage wins when computing real cost. Model ids are canonical
across providers, but the same id can be served with different quantization or
context limits, which is why routing pins an endpoint and records what served.
`;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
