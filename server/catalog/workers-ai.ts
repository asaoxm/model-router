import { picoPerTokenFromPerMTok } from "../core/money";
import type { CatalogModel, CatalogSnapshot, Provider } from "./schema";

export const WORKERS_AI_PROVIDER = "cloudflare-workers-ai";
export const WORKERS_AI_TOKEN = "CLOUDFLARE_WORKERS_AI_TOKEN";
export const WORKERS_AI_ACCOUNT = "CLOUDFLARE_ACCOUNT_ID";
export const WORKERS_AI_MODELS = [
  { id: "openai/gpt-oss-20b", name: "GPT-OSS 20B", context: 128_000, input: 0.20, output: 0.30, tier: "medium" },
  { id: "google/gemma-4-26b-a4b-it", name: "Gemma 4 26B A4B IT", context: 256_000, input: 0.10, output: 0.30, tier: "medium" },
  { id: "openai/gpt-oss-120b", name: "GPT-OSS 120B", context: 128_000, input: 0.35, output: 0.75, tier: "large" },
] as const;

export function withWorkersAi(snapshot: CatalogSnapshot, accountId: string): CatalogSnapshot {
  if (!/^[a-f\d]{32}$/i.test(accountId)) throw new Error("Cloudflare account ID must contain 32 hexadecimal characters.");
  const provider: Provider = {
    id: WORKERS_AI_PROVIDER,
    name: "Cloudflare Workers AI",
    kind: "openai-compatible",
    baseUrl: `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1`,
    auth: { scheme: "bearer", envVar: WORKERS_AI_TOKEN },
    dataPolicy: { trainsOnData: null, retention: "none", zdr: true },
    // GPT-OSS documents max_tokens and Gemma accepts it as well.
    quirks: {},
  };
  const providers = [...snapshot.providers.filter((entry) => entry.id !== provider.id), provider];
  const models = new Map(snapshot.models.map((entry) => [entry.id, entry]));
  const endpoints = snapshot.endpoints.filter((entry) => entry.providerId !== provider.id);
  for (const row of WORKERS_AI_MODELS) {
    const existing = models.get(row.id);
    const model: CatalogModel = existing ?? {
      id: row.id, author: row.id.split("/")[0]!, name: row.name, contextLength: row.context,
      sizeClass: row.tier, openWeights: true, aliases: [], modalities: { input: ["text"], output: ["text"] },
    };
    models.set(model.id, model);
    endpoints.push({
      id: `${provider.id}:${row.id}`, providerId: provider.id, modelId: model.id, upstreamModelId: `@cf/${row.id}`,
      contextLength: row.context,
      pricing: { promptPico: picoPerTokenFromPerMTok(row.input), completionPico: picoPerTokenFromPerMTok(row.output) },
      supportedParameters: ["tools", "temperature"],
      inputModalities: ["text"],
      status: "active",
      source: { name: "https://developers.cloudflare.com/workers-ai/platform/pricing/", fetchedAt: "2026-11-28", confidence: "high" },
    });
  }
  return { ...snapshot, providers, models: [...models.values()], endpoints, counts: { providers: providers.length, models: models.size, endpoints: endpoints.length } };
}
