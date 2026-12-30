import { picoPerTokenFromPerMTok } from "../core/money";
import type { CatalogModel, CatalogSnapshot, Quantization } from "./schema";

export const OLLAMA_PROVIDER_ID = "ollama";
export const OLLAMA_BASE_URL = "http://127.0.0.1:11434/v1";

export interface OllamaTag {
  name: string;
  details?: { parameter_size?: string; quantization_level?: string };
}

/**
 * Adds only models reported by the local loopback Ollama daemon. This runtime
 * overlay is never written to the committed catalog and is unavailable on Workers.
 */
export function withLocalOllama(snapshot: CatalogSnapshot, tags: readonly OllamaTag[], fetchedAt: string): CatalogSnapshot {
  if (tags.length === 0) return snapshot;
  const provider = {
    id: OLLAMA_PROVIDER_ID,
    name: "Ollama (local)",
    kind: "local" as const,
    baseUrl: OLLAMA_BASE_URL,
    auth: { scheme: "none" as const, envVar: null },
    dataPolicy: { trainsOnData: false, retention: "unknown" as const, zdr: false },
    quirks: {},
  };
  const providers = [...snapshot.providers.filter((entry) => entry.id !== provider.id), provider];
  const models = new Map(snapshot.models.map((entry) => [entry.id, entry]));
  const endpoints = snapshot.endpoints.filter((entry) => entry.providerId !== provider.id);

  for (const tag of tags) {
    const name = tag.name.trim();
    // Our prompt editor only edits prompts, so it is not offered for chat or routing.
    if (!name || name.startsWith("router-prompt:")) continue;
    const id = `ollama/${slug(name)}`;
    const paramsB = billions(tag.details?.parameter_size);
    const model: CatalogModel = {
      id,
      author: "ollama",
      name,
      family: name.split(/[:/]/)[0] || "ollama",
      contextLength: 32_768,
      sizeClass: sizeClass(tag.details?.parameter_size),
      openWeights: true,
      ...(paramsB ? { paramsB } : {}),
      aliases: [name],
      modalities: { input: ["text"], output: ["text"] },
    };
    models.set(id, model);
    endpoints.push({
      id: `${OLLAMA_PROVIDER_ID}:${id}`,
      providerId: OLLAMA_PROVIDER_ID,
      modelId: id,
      upstreamModelId: name,
      contextLength: model.contextLength,
      pricing: { promptPico: picoPerTokenFromPerMTok(0), completionPico: picoPerTokenFromPerMTok(0) },
      supportedParameters: ["temperature", "top_p"],
      inputModalities: ["text"],
      quantization: quantization(tag.details?.quantization_level),
      status: "active",
      local: true,
      source: { name: "Ollama local /api/tags", fetchedAt, confidence: "high" },
    });
  }

  return {
    ...snapshot,
    version: `${snapshot.version}+ollama-local`,
    providers,
    models: [...models.values()],
    endpoints,
    counts: { providers: providers.length, models: models.size, endpoints: endpoints.length },
  };
}

export async function discoverLocalOllama(fetchImpl: typeof fetch = fetch): Promise<OllamaTag[]> {
  try {
    // Listing takes seconds when the models are on a slow disk. Without Ollama the call fails at once.
    const response = await fetchImpl("http://127.0.0.1:11434/api/tags", { signal: AbortSignal.timeout(8_000) });
    if (!response.ok) return [];
    const body = await response.json() as { models?: unknown };
    if (!Array.isArray(body.models)) return [];
    return body.models.flatMap((value): OllamaTag[] => {
      if (!value || typeof value !== "object") return [];
      const row = value as { name?: unknown; details?: { parameter_size?: unknown; quantization_level?: unknown } };
      if (typeof row.name !== "string") return [];
      return [{
        name: row.name,
        details: {
          ...(typeof row.details?.parameter_size === "string" ? { parameter_size: row.details.parameter_size } : {}),
          ...(typeof row.details?.quantization_level === "string" ? { quantization_level: row.details.quantization_level } : {}),
        },
      }];
    });
  } catch {
    return [];
  }
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "model";
}

/** Ollama reports `4.2B` or `873.44M`. */
function billions(parameterSize: string | undefined): number | undefined {
  const match = /^(\d+(?:\.\d+)?)\s*([bm])$/i.exec(parameterSize?.trim() ?? "");
  return match ? Number(match[1]) / (match[2]!.toLowerCase() === "m" ? 1000 : 1) : undefined;
}

function sizeClass(parameterSize: string | undefined): "tiny" | "small" | "medium" | "large" | "frontier" {
  const billions = Number(parameterSize?.match(/(\d+(?:\.\d+)?)\s*b/i)?.[1]);
  if (!Number.isFinite(billions)) return "small";
  if (billions < 3) return "tiny";
  if (billions < 8) return "small";
  if (billions < 30) return "medium";
  if (billions < 200) return "large";
  return "frontier";
}

function quantization(value: string | undefined): Quantization {
  const normalized = value?.toLowerCase() ?? "";
  if (normalized.includes("q4") || normalized.includes("int4")) return "int4";
  if (normalized.includes("q8") || normalized.includes("int8")) return "int8";
  if (normalized.includes("bf16")) return "bf16";
  if (normalized.includes("fp16") || normalized.includes("f16")) return "fp16";
  if (normalized.includes("fp8")) return "fp8";
  return "unknown";
}
