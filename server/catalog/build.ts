/**
 * Turns the models.dev list into our catalog: one canonical model, and one endpoint for each provider that offers it.
 * Pure, so `npm run catalog:sync` and the daily check (./watch) build it in the same way.
 */
import { hashString } from "../core/rng";
import { picoPerTokenFromPerMTok } from "../core/money";
import { isModifiedCopy } from "../router/model-identity";
import { snapshotSchema, type CatalogEndpoint, type CatalogModel, type CatalogSnapshot, type Provider, type SizeClass } from "./schema";

export const SOURCE_URL = "https://models.dev/api.json";
/** The dearest real model costs a few hundred dollars. More is a mistake in the units. */
const MAX_USD_PER_MTOK = 10_000;
const LICENSE = "MIT (models.dev)";

export interface ModelsDevModel {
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

export interface ModelsDevProvider {
  id?: string;
  name?: string;
  api?: string;
  env?: string[];
  npm?: string;
  models?: Record<string, ModelsDevModel>;
}

export type Payload = Record<string, ModelsDevProvider>;

/** Providers whose API base models.dev omits because their SDK knows it. */
const KNOWN: Record<string, { baseUrl: string; kind: Provider["kind"]; scheme: Provider["auth"]["scheme"] }> = {
  openai: { baseUrl: "https://api.openai.com/v1", kind: "openai-compatible", scheme: "bearer" },
  anthropic: { baseUrl: "https://api.anthropic.com/v1", kind: "anthropic", scheme: "x-api-key" },
  google: { baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", kind: "google-openai", scheme: "bearer" },
  mistral: { baseUrl: "https://api.mistral.ai/v1", kind: "openai-compatible", scheme: "bearer" },
  togetherai: { baseUrl: "https://api.together.xyz/v1", kind: "openai-compatible", scheme: "bearer" },
  deepinfra: { baseUrl: "https://api.deepinfra.com/v1/openai", kind: "openai-compatible", scheme: "bearer" },
  vercel: { baseUrl: "https://ai-gateway.vercel.sh/v1", kind: "openai-compatible", scheme: "bearer" },
  // OpenRouter documents an OpenAI-compatible API: https://openrouter.ai/docs/quickstart
  openrouter: { baseUrl: "https://openrouter.ai/api/v1", kind: "openai-compatible", scheme: "bearer" },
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

function isLocalHost(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
  } catch {
    return false;
  }
}

/** Only the model runtimes on this computer may use plain HTTP. An address inside a private network is never right. */
function isSafeAddress(api: string): boolean {
  // `https://${HOST}/…` has a blank for the user's own workspace. No request is sent while it is blank.
  if (isLocalHost(api) || /^https:\/\/\$\{\w+\}\//.test(api)) return true;
  const { protocol, hostname, username, password } = new URL(api);
  return protocol === "https:" && !username && !password && /\.[a-z]{2,}$/i.test(hostname) && !/\.(?:local|internal|localhost|lan|home|arpa)$/i.test(hostname);
}

const VALID_ID = /^[~\w@][^\p{C}<>"'`\\]{0,199}$/u;
const plainText = (text: string): string => text.replace(/[\p{C}\s]+/gu, " ").trim().slice(0, 160);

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

export interface BuildReport {
  skippedProviders: { id: string; reason: string }[];
  skippedModels: number;
  unpriced: number;
  duplicateEndpointIds: number;
  aliasConflicts: number;
}

/** Throws when the result is not a complete, valid catalog. */
export function buildSnapshot(payload: Payload, fetchedAt: string): { snapshot: CatalogSnapshot; report: BuildReport } {
  const providers: Provider[] = [];
  const models = new Map<string, CatalogModel & { aliasSet: Set<string> }>();
  const endpoints: CatalogEndpoint[] = [];
  const report: BuildReport = {
    skippedProviders: [],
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
      if (!isSafeAddress(api)) {
        report.skippedProviders.push({ id: providerId, reason: "the address is not public HTTPS" });
        continue;
      }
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
      name: plainText(raw.name ?? "") || providerId,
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
      if (![upstreamModelId, source.id ?? upstreamModelId, source.canonical_model_id ?? upstreamModelId].every((id) => VALID_ID.test(id))) {
        report.skippedModels++;
        continue;
      }
      if (!source.cost && !local) {
        report.unpriced++;
        continue;
      }
      const listedAs = source.canonical_model_id ?? source.id ?? upstreamModelId;
      // Some lists file an "uncensored" copy under the original. A request for the original must not reach the copy.
      const changedCopy = isModifiedCopy(upstreamModelId) && !isModifiedCopy(listedAs);
      const canonicalId = !changedCopy ? listedAs : upstreamModelId.includes("/") ? upstreamModelId : `${providerId}/${upstreamModelId}`;
      const promptPrice = local ? 0 : Number(source.cost?.input ?? 0);
      const completionPrice = local ? 0 : Number(source.cost?.output ?? 0);
      if (![promptPrice, completionPrice].every((price) => Number.isFinite(price) && price >= 0 && price < MAX_USD_PER_MTOK)) {
        report.unpriced++;
        continue;
      }

      let model = models.get(canonicalId);
      if (!model) {
        model = {
          id: canonicalId,
          name: plainText(source.name ?? "") || canonicalId,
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

  const parsed = snapshotSchema.parse(snapshot);
  if (parsed.counts.endpoints < 1_000) {
    throw new Error(`Catalog only has ${parsed.counts.endpoints} endpoints; the gate is 1000.`);
  }
  return { snapshot: parsed, report };
}
