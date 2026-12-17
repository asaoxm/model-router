import { CatalogIndex } from "../../server/catalog/index";
import type { CatalogEndpoint, CatalogModel, Provider, SizeClass } from "../../server/catalog/schema";
import { GatewayError } from "../../server/core/errors";
import { planRoute } from "../../server/router/plan";
import { defaultPolicy } from "../../server/router/policy";
import type { RouteContext } from "../../server/router/stages";

// These tiers are relative to this local panel and travel only with its report.
export const PANEL_TIERS = {
  "qwen3.5:2b": "small",
  "qwen3.5:0.8b": "tiny",
  "granite4:350m": "tiny",
  "qwen3.5:4b-q4_K_M": "medium",
  "phi4-mini:3.8b": "medium",
  "ministral-3:3b": "medium",
  "qwen2.5-coder:7b": "large",
  "mistral:7b-instruct-v0.3-q4_K_M": "large",
} as const satisfies Record<string, SizeClass>;

export const PANEL_TAGS = Object.keys(PANEL_TIERS);

export interface LocalPanelModel {
  name: string;
  details: { context_length?: number };
  capabilities?: readonly string[];
}

export function createLocalPanelPlanner(installed: readonly LocalPanelModel[], seed: number) {
  const provider: Provider = {
    id: "ollama-panel", name: "Ollama evaluation panel", kind: "local", baseUrl: "http://127.0.0.1:11434/v1",
    auth: { scheme: "none", envVar: null }, dataPolicy: { trainsOnData: false, retention: "unknown", zdr: false },
    quirks: {},
  };
  const models: CatalogModel[] = [];
  const endpoints: CatalogEndpoint[] = [];
  const byId = new Map<string, string>();
  const now = Date.UTC(2026, 10, 29);
  for (const model of installed) {
    const tag = model.name;
    if (!Object.hasOwn(PANEL_TIERS, tag)) throw new Error("Unexpected tag in the evaluated local roster.");
    const size = PANEL_TIERS[tag as keyof typeof PANEL_TIERS];
    const id = `ollama-panel/${tag.toLowerCase().replaceAll(":", "-").replaceAll("_", "-")}`;
    const input = model.capabilities?.includes("vision") ? ["text", "image"] as const : ["text"] as const;
    const contextLength = model.details.context_length ?? 0;
    byId.set(id, tag);
    models.push({
      id, name: tag, author: tag.split(":")[0]!, aliases: [], contextLength, sizeClass: size,
      modalities: { input: [...input], output: ["text"] }, openWeights: true,
    });
    endpoints.push({
      id, modelId: id, providerId: provider.id, upstreamModelId: tag, status: "active", local: true, contextLength,
      pricing: { promptPico: 0, completionPico: 0 }, inputModalities: [...input],
      supportedParameters: ["response_format", ...(model.capabilities?.includes("tools") ? ["tools"] : [])],
      source: { name: "local-ollama-tags", fetchedAt: new Date(now).toISOString(), confidence: "high" },
    });
  }
  const catalog = CatalogIndex.fromSnapshot({
    version: "routerlm-local-panel-v1", generatedAt: now,
    source: { name: "local-ollama-tags", url: provider.baseUrl, license: "local executable metadata", attribution: "Ollama" },
    counts: { models: models.length, providers: 1, endpoints: endpoints.length }, models, providers: [provider], endpoints,
  });
  const policy = defaultPolicy();
  for (const [tier, sizes] of [["tiny", ["tiny", "small"]], ["medium", ["medium"]], ["large", ["large"]]] as const) {
    policy.tiers[tier] = { models: models.filter(({ sizeClass }) => sizes.some((size) => size === sizeClass)).map(({ id }) => id) };
  }
  const context: RouteContext = { catalog, policy, configuredProviders: new Set([provider.id]), now, seed };
  return (prompt: string, maxTokens: number, style: "router/rules" | "router/smart") => {
    try {
      const plan = planRoute({ model: style, messages: [{ role: "user", content: prompt }], inputModalities: ["text"], max_tokens: maxTokens }, context);
      return [...new Set((plan.trace.recommendations ?? plan.attempts).map(({ modelId }) => byId.get(modelId)!))].slice(0, 3);
    } catch (error) {
      if (error instanceof GatewayError && error.code === "model_not_found") return [];
      throw error;
    }
  };
}
