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
import { hashString } from "../server/core/rng";
import { picoPerTokenFromPerMTok } from "../server/core/money";
import {
  snapshotSchema,
  type CatalogEndpoint,
  type CatalogModel,
  type CatalogSnapshot,
  type Provider,
  type SizeClass,
} from "../server/catalog/schema";

const SOURCE_URL = "https://models.dev/api.json";
const LICENSE = "MIT (models.dev)";

interface ModelsDevModel {
  id?: string;
  name?: string;
  family?: string;
  attachment?: boolean;
  reasoning?: boolean;
  tool_call?: boolean;
  structured_output?: boolean;
  temperature?: boolean;
  modalities?: { input?: string[]; output?: string[] };
  open_weights?: boolean;
  limit?: { context?: number; output?: number };
  cost?: { input?: number; output?: number; cache_read?: number; cache_write?: number; request?: number };
  canonical_model_id?: string;
  release_date?: string;
}

interface ModelsDevProvider {
  id?: string;
  name?: string;
  api?: string;
  env?: string[];
  npm?: string;
  models?: Record<string, ModelsDevModel>;
}

type Payload = Record<string, ModelsDevProvider>;

/** Providers whose API base models.dev omits because their SDK knows it. */
const KNOWN: Record<string, { baseUrl: string; kind: Provider["kind"]; scheme: Provider["auth"]["scheme"] }> = {
  openai: { baseUrl: "https://api.openai.com/v1", kind: "openai-compatible", scheme: "bearer" },
  anthropic: { baseUrl: "https://api.anthropic.com/v1", kind: "anthropic", scheme: "x-api-key" },
  google: { baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", kind: "google-openai", scheme: "bearer" },
  mistral: { baseUrl: "https://api.mistral.ai/v1", kind: "openai-compatible", scheme: "bearer" },
  togetherai: { baseUrl: "https://api.together.xyz/v1", kind: "openai-compatible", scheme: "bearer" },
  deepinfra: { baseUrl: "https://api.deepinfra.com/v1/openai", kind: "openai-compatible", scheme: "bearer" },
  vercel: { baseUrl: "https://ai-gateway.vercel.sh/v1", kind: "openai-compatible", scheme: "bearer" },
  // Groq documents an OpenAI-compatible API: https://console.groq.com/docs/openai
  groq: { baseUrl: "https://api.groq.com/openai/v1", kind: "openai-compatible", scheme: "bearer" },
};

/**
 * Providers we cannot serve in Phase 1: they need SigV4, OAuth, or an
 * account-specific host. Catalog entries from them would not be routable, and a
 * base URL guessed from a request would be an SSRF risk.
 */
const SKIP = new Set([
  "amazon-bedrock",
  "google-vertex",
  "azure-cognitive-services",
  "cloudflare-ai-gateway",
  "cloudflare-workers-ai",
]);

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

function isLocalHost(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
  } catch {
    return false;
  }
}

function sizeClass(name: string, outputPrice: number): SizeClass {
  const params = /(\d+(?:\.\d+)?)\s*b\b/i.exec(name)?.[1];
  if (params) {
    const billions = Number(params);
    if (billions >= 200) return "frontier";
    if (billions >= 30) return "large";
    if (billions >= 8) return "medium";
    if (billions >= 3) return "small";
    return "tiny";
  }
  const lower = name.toLowerCase();
  if (/opus|ultra|(^|[^a-z])(pro|max)([^a-z]|$)/.test(lower)) return "frontier";
  if (outputPrice >= 30) return "frontier";
  if (outputPrice >= 8) return "large";
  if (outputPrice >= 2) return "medium";
  if (outputPrice >= 0.4) return "small";
  return "tiny";
}

function kindFor(providerId: string, npm: string | undefined, api: string): Provider["kind"] {
  if (KNOWN[providerId]) return KNOWN[providerId].kind;
  if (isLocalHost(api)) return "local";
  if (npm === "@ai-sdk/anthropic") return "anthropic";
  if (npm === "@ai-sdk/google") return "google-openai";
  return "openai-compatible";
}

function supportedParameters(model: ModelsDevModel): string[] {
  const params = new Set<string>();
  if (model.tool_call) params.add("tools");
  if (model.structured_output) params.add("response_format");
  if (model.reasoning) params.add("reasoning");
  if (model.temperature !== false) params.add("temperature");
  if (model.attachment) params.add("vision");
  return [...params].sort();
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.snapshot) {
    await verifySnapshot(args.snapshot);
    return;
  }
  const { payload, fetchedAt, bytes } = await loadPayload(args);

  const providers: Provider[] = [];
  const models = new Map<string, CatalogModel & { aliasSet: Set<string> }>();
  const endpoints: CatalogEndpoint[] = [];
  const report = {
    skippedProviders: [] as { id: string; reason: string }[],
    skippedModels: 0,
    unpriced: 0,
    duplicateEndpointIds: 0,
    aliasConflicts: 0,
  };
  const endpointIds = new Set<string>();

  for (const providerId of Object.keys(payload).sort()) {
    const raw = payload[providerId]!;
    const known = KNOWN[providerId];
    const api = (raw.api ?? known?.baseUrl)?.replace(/\/+$/, "");
    if (!api) {
      report.skippedProviders.push({ id: providerId, reason: "no API base URL" });
      continue;
    }
    try {
      const parsed = new URL(api);
      if (!/^https?:$/.test(parsed.protocol)) throw new Error("not http");
    } catch {
      // Templated hosts (for example "${GATEWAY}/v1") cannot be a fixed catalog
      // base URL, and a request-supplied one would be an SSRF risk.
      report.skippedProviders.push({ id: providerId, reason: "no fixed HTTP base URL" });
      continue;
    }
    if (SKIP.has(providerId) || /bedrock|vertex|azure/.test(providerId)) {
      report.skippedProviders.push({ id: providerId, reason: "unsupported protocol in Phase 1" });
      continue;
    }
    if (!known && raw.npm && !/openai|gateway|anthropic|deepinfra|togetherai|mistral/.test(raw.npm)) {
      report.skippedProviders.push({ id: providerId, reason: `unsupported SDK ${raw.npm}` });
      continue;
    }

    const local = isLocalHost(api);
    const provider: Provider = {
      id: providerId,
      name: raw.name ?? providerId,
      kind: kindFor(providerId, raw.npm, api),
      baseUrl: api,
      auth: {
        scheme: local ? "none" : (known?.scheme ?? (raw.npm === "@ai-sdk/anthropic" ? "x-api-key" : "bearer")),
        envVar: local ? null : (raw.env?.[0] ?? `${providerId.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_API_KEY`),
      },
      dataPolicy: { trainsOnData: null, retention: "unknown", zdr: false },
      quirks: {
        ...(raw.npm === "@ai-sdk/anthropic" ? { maxTokensField: "max_tokens" as const } : {}),
      },
    };
    providers.push(provider);

    for (const upstreamModelId of Object.keys(raw.models ?? {}).sort()) {
      const source = raw.models![upstreamModelId]!;
      if (!source.cost && !local) {
        report.unpriced++;
        continue;
      }
      const canonicalId = source.canonical_model_id ?? source.id ?? upstreamModelId;
      const promptPrice = local ? 0 : Number(source.cost?.input ?? 0);
      const completionPrice = local ? 0 : Number(source.cost?.output ?? 0);
      if (!local && (!Number.isFinite(promptPrice) || !Number.isFinite(completionPrice))) {
        report.unpriced++;
        continue;
      }

      let model = models.get(canonicalId);
      if (!model) {
        model = {
          id: canonicalId,
          name: source.name ?? canonicalId,
          author: canonicalId.includes("/") ? canonicalId.split("/")[0]! : providerId,
          ...(source.family ? { family: source.family } : {}),
          modalities: { input: [], output: [] },
          contextLength: 0,
          aliases: [],
          aliasSet: new Set(),
          ...(source.open_weights !== undefined ? { openWeights: source.open_weights } : {}),
        };
        models.set(canonicalId, model);
      }
      model.contextLength = Math.max(model.contextLength, Number(source.limit?.context ?? 0));
      for (const modality of source.modalities?.input ?? []) {
        if (!model.modalities.input.includes(modality as never)) model.modalities.input.push(modality as never);
      }
      for (const modality of source.modalities?.output ?? []) {
        if (!model.modalities.output.includes(modality as never)) model.modalities.output.push(modality as never);
      }
      if (source.open_weights === true) model.openWeights = true;
      // The earliest listing: resellers date a model by when they added it.
      if (source.release_date && source.release_date < (model.releaseDate ?? "9999")) model.releaseDate = source.release_date;
      if (upstreamModelId !== canonicalId && upstreamModelId !== source.id) model.aliasSet.add(upstreamModelId);
      if (source.id && source.id !== canonicalId) model.aliasSet.add(source.id);

      let id = `${providerId}:${upstreamModelId}`;
      if (endpointIds.has(id)) {
        report.duplicateEndpointIds++;
        id = `${id}#${endpointIds.size}`;
      }
      endpointIds.add(id);
      endpoints.push({
        id,
        modelId: canonicalId,
        providerId,
        upstreamModelId,
        pricing: {
          promptPico: picoPerTokenFromPerMTok(promptPrice),
          completionPico: picoPerTokenFromPerMTok(completionPrice),
          ...(source.cost?.cache_read !== undefined ? { cacheReadPico: picoPerTokenFromPerMTok(Number(source.cost.cache_read)) } : {}),
          ...(source.cost?.cache_write !== undefined ? { cacheWritePico: picoPerTokenFromPerMTok(Number(source.cost.cache_write)) } : {}),
          ...(source.cost?.request !== undefined ? { requestPico: picoPerTokenFromPerMTok(Number(source.cost.request)) } : {}),
        },
        contextLength: Number(source.limit?.context ?? 0),
        ...(source.limit?.output ? { maxCompletionTokens: Number(source.limit.output) } : {}),
        supportedParameters: supportedParameters(source),
        status: "active",
        ...(local ? { local: true } : {}),
        source: { name: "models.dev", fetchedAt, confidence: "medium" },
      });
    }
  }

  // Model-level size class uses the most expensive provider offering, so a
  // cheap mirror of a large model does not reclassify it.
  const maxOutputPrice = new Map<string, number>();
  for (const endpoint of endpoints) {
    const perMtok = endpoint.pricing.completionPico / 1_000_000;
    maxOutputPrice.set(endpoint.modelId, Math.max(maxOutputPrice.get(endpoint.modelId) ?? 0, perMtok));
  }
  // Only unambiguous aliases are safe to route: the same upstream id can appear
  // under two different canonical models, and guessing would be a silent
  // misroute.
  const canonicalIds = new Set(models.keys());
  const aliasOwners = new Map<string, Set<string>>();
  for (const model of models.values()) {
    for (const alias of model.aliasSet) {
      const owners = aliasOwners.get(alias) ?? new Set<string>();
      owners.add(model.id);
      aliasOwners.set(alias, owners);
    }
  }
  for (const model of models.values()) {
    model.sizeClass = sizeClass(model.name, maxOutputPrice.get(model.id) ?? 0);
    model.aliases = [...model.aliasSet]
      // An alias must not shadow another model's canonical id.
      .filter((alias) => aliasOwners.get(alias)?.size === 1 && !canonicalIds.has(alias))
      .sort()
      .slice(0, 24);
    model.modalities.input.sort();
    model.modalities.output.sort();
    if (model.modalities.output.length === 0) model.modalities.output.push("text");
    delete (model as { aliasSet?: unknown }).aliasSet;
  }

  const version = `modelsdev-${fetchedAt.slice(0, 10).replace(/-/g, "")}-${hashString(
    [...endpointIds].sort().join(","),
  )}`;

  // A provider whose models all lacked pricing contributes nothing routable;
  // listing it would only add noise to the console.
  const usedProviders = new Set(endpoints.map((endpoint) => endpoint.providerId));
  const listedProviders = providers.filter((provider) => usedProviders.has(provider.id));

  const snapshot: CatalogSnapshot = {
    version,
    generatedAt: Date.parse(fetchedAt),
    source: {
      name: "models.dev",
      url: SOURCE_URL,
      license: LICENSE,
      attribution: "Catalog data from models.dev (MIT). Normalized by this project; verify prices before relying on them.",
    },
    counts: { providers: listedProviders.length, models: models.size, endpoints: endpoints.length },
    providers: listedProviders.sort((a, b) => a.id.localeCompare(b.id)),
    models: [...models.values()]
      .map(({ aliasSet: _aliasSet, ...model }) => model as CatalogModel)
      .sort((a, b) => a.id.localeCompare(b.id)),
    endpoints: endpoints.sort((a, b) => a.id.localeCompare(b.id)),
  };

  // Validate before writing; a broken snapshot must never reach the runtime.
  const parsed = snapshotSchema.parse(snapshot);
  if (parsed.counts.endpoints < 1_000) {
    throw new Error(`Catalog only has ${parsed.counts.endpoints} endpoints; the gate is 1000.`);
  }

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
  report: { skippedProviders: { id: string; reason: string }[]; skippedModels: number; unpriced: number; duplicateEndpointIds: number; aliasConflicts: number },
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
