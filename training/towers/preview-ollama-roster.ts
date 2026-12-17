import { z } from "zod";
import { CatalogIndex } from "../../server/catalog/index";
import type { CatalogEndpoint, CatalogModel, Modality, Provider } from "../../server/catalog/schema";
import { PANEL_TIERS } from "./panel-policies";

export const OLLAMA_PREVIEW_PROVIDER_ID = "ollama-preview";
const OLLAMA_ORIGIN = "http://127.0.0.1:11434";
const MEASURED_CONTEXT = 1_024;

// These are the exact builds captured in the completed RouterLM local study.
const BUILDS = {
  "qwen3.5:2b": { digest: "0689d44085e06d165161a8a9a1731344278cfb5aade63a3c3dbdb48ab54b130a", context: 262_144, vision: true },
  "qwen3.5:0.8b": { digest: "de63045f29755d4721c09d54c9b45c2dadb644f4fd7d604d4cac90d96049971c", context: 262_144, vision: true },
  "granite4:350m": { digest: "5eee845b49c4b72ef9e385463a1e2ea9f6f937e08b019f3bbecec12bc1927221", context: 32_768, vision: false },
  "qwen3.5:4b-q4_K_M": { digest: "d8b0f5e9760cd1682034f292d7ef72ec46f432149be0df7574bf2d6e92e38c04", context: 262_144, vision: true },
  "phi4-mini:3.8b": { digest: "78fad5d182a7c33065e153a5f8ba210754207ba9d91973f57dffa7f487363753", context: 131_072, vision: false },
  "ministral-3:3b": { digest: "f04aa1c738f64e13c625b82ae92504fc0260fa6723b509ed1ece0fa188179b1d", context: 262_144, vision: true },
  "qwen2.5-coder:7b": { digest: "dae161e27b0e90dd1856c8bb3209201fd6736d8eb66298e75ed87571486f4364", context: 32_768, vision: false },
  "mistral:7b-instruct-v0.3-q4_K_M": { digest: "6577803aa9a036369e481d648a2baebb381ebc6e897f2bb9a766a2aa7bfbc1cf", context: 32_768, vision: false },
} as const satisfies Record<keyof typeof PANEL_TIERS, { digest: string; context: number; vision: boolean }>;

const tagList = z.object({ models: z.array(z.unknown()).max(4_096) });
const tagEntry = z.object({
  name: z.string(),
  digest: z.string(),
  remote: z.boolean().optional(),
  remote_host: z.string().nullish(),
  remote_model: z.string().nullish(),
  details: z.object({ context_length: z.number().int().positive().optional() }).optional(),
  capabilities: z.array(z.string()).max(50).optional(),
});

export interface PreviewOllamaModel {
  tag: keyof typeof BUILDS;
  digest: string;
  contextLength: number;
  vision: boolean;
  tools: boolean;
}

/** One loopback metadata request. Return no installed choices if the runtime is unavailable. */
export async function discoverPreviewOllama(fetchImpl: typeof fetch = fetch): Promise<PreviewOllamaModel[]> {
  try {
    const response = await fetchImpl(`${OLLAMA_ORIGIN}/api/tags`, {
      method: "GET", redirect: "error", signal: AbortSignal.timeout(1_500),
    });
    if (!response.ok || response.redirected) return [];
    const listed = tagList.safeParse(await response.json());
    if (!listed.success) return [];
    const roster = new Map<string, PreviewOllamaModel>();
    const seen = new Set<string>();
    for (const item of listed.data.models) {
      const parsed = tagEntry.safeParse(item);
      if (!parsed.success || !Object.hasOwn(BUILDS, parsed.data.name)) continue;
      const entry = parsed.data;
      const tag = entry.name as keyof typeof BUILDS;
      if (seen.has(tag)) {
        roster.delete(tag);
        continue;
      }
      seen.add(tag);
      const build = BUILDS[tag];
      if (entry.digest !== build.digest || entry.remote || entry.remote_host || entry.remote_model ||
          (entry.capabilities && !entry.capabilities.includes("completion"))) continue;
      roster.set(tag, {
        tag,
        digest: entry.digest,
        contextLength: Math.min(entry.details?.context_length ?? MEASURED_CONTEXT, build.context),
        vision: build.vision && (entry.capabilities?.includes("vision") ?? false),
        tools: entry.capabilities?.includes("tools") ?? false,
      });
    }
    return [...roster.values()].sort((left, right) => left.tag.localeCompare(right.tag));
  } catch {
    return [];
  }
}

const provider: Provider = {
  id: OLLAMA_PREVIEW_PROVIDER_ID, name: "Installed Ollama", kind: "local", baseUrl: `${OLLAMA_ORIGIN}/v1`,
  auth: { scheme: "none", envVar: null },
  dataPolicy: { trainsOnData: false, retention: "unknown", zdr: false },
  quirks: {},
};

/** Construct a preview-only catalog. The source catalog and serving configuration stay immutable. */
export function withPreviewOllama(catalog: CatalogIndex, roster: readonly PreviewOllamaModel[], now: number): CatalogIndex {
  if (roster.length === 0 || catalog.getProvider(provider.id)) return catalog;
  const localModels: CatalogModel[] = [];
  const localEndpoints: CatalogEndpoint[] = [];
  const added = new Set<string>();
  const fetchedAt = new Date(now).toISOString();
  for (const model of roster) {
    const { tag, vision, tools } = model;
    const build = BUILDS[tag];
    if (!build || model.digest !== build.digest || !Number.isSafeInteger(model.contextLength) || model.contextLength < 1) continue;
    const id = `ollama/${tag.toLowerCase().replace(/[:_]/g, "-")}`;
    const endpointId = `${provider.id}:${id}`;
    if (added.has(id) || catalog.getModel(id) || catalog.getEndpoint(endpointId)) continue;
    added.add(id);
    const inputModalities: Modality[] = build.vision && vision ? ["text", "image"] : ["text"];
    const contextLength = Math.min(model.contextLength, build.context);
    localModels.push({
      id, name: tag, author: "ollama", aliases: [], contextLength, sizeClass: PANEL_TIERS[tag],
      openWeights: true, modalities: { input: inputModalities, output: ["text"] },
    });
    localEndpoints.push({
      id: endpointId, modelId: id, providerId: provider.id, upstreamModelId: tag,
      pricing: { promptPico: 0, completionPico: 0 }, contextLength, inputModalities,
      supportedParameters: ["response_format", ...(tools ? ["tools"] : [])],
      status: "active", local: true, source: { name: "local-ollama-tags", fetchedAt, confidence: "high" },
    });
  }
  if (localModels.length === 0) return catalog;
  const models = catalog.listModels();
  const endpoints = models.flatMap((model) => catalog.getEndpoints(model.id));
  const providers = catalog.listProviders();
  return CatalogIndex.fromSnapshot({
    version: catalog.version, generatedAt: catalog.generatedAt, source: catalog.source, workflows: [...catalog.workflows],
    counts: { models: models.length + localModels.length, endpoints: endpoints.length + localEndpoints.length, providers: providers.length + 1 },
    models: [...models, ...localModels], endpoints: [...endpoints, ...localEndpoints], providers: [...providers, provider],
  });
}
