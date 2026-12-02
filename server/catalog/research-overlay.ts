import { z } from "zod";
import { picoPerTokenFromPerMTok } from "../core/money";
import { catalogWorkflowSchema, modelResearchSchema, type CatalogEndpoint, type CatalogModel, type CatalogSnapshot, type ModelResearch, type Modality } from "./schema";

export const researchOverlaySchema = z.object({
  date: z.iso.date(),
  models: z.array(modelResearchSchema),
  offers: z.array(z.object({
    id: z.string(), provider: z.string(), upstream: z.string(),
    input: z.number().nonnegative(), output: z.number().nonnegative(), context: z.number().int().positive(),
    status: z.string().nullable(), availabilityRestricted: z.boolean(),
  })),
  routedProfiles: z.array(catalogWorkflowSchema),
});
export type ResearchOverlay = z.infer<typeof researchOverlaySchema>;

const MODALITIES: readonly Modality[] = ["text", "image", "audio", "pdf", "video"];
const VENDORS: Record<string, string> = {
  "deepseek-ai": "deepseek", "meta-llama": "meta", "mistralai": "mistral",
  "x-ai": "xai", "qwen": "alibaba",
};
const RESPONSES_TOOLS = /^(gpt-6\.2-(astra|sol)|gpt-6\.1-(sol|terra))$/;
const GEMINI_4 = /^gemini-4-(neon|carbon|argon|hydrogen)$/;

function comparableId(id: string): string {
  const [vendor = "", ...model] = id.toLowerCase().split("/");
  return [VENDORS[vendor] ?? vendor, ...model].join("/");
}

function researchedModalities(model: ModelResearch, direction: "input" | "output", fallback: Modality[] = []): Modality[] {
  return MODALITIES.filter((modality) => {
    const value = model.facts[direction + "_" + modality];
    return value === true || (value === undefined && fallback.includes(modality));
  });
}

function mergeModel(research: ModelResearch, previous?: CatalogModel): CatalogModel {
  const id = previous?.id ?? research.id;
  const name = research.facts.display_name;
  const context = research.facts.context_window;
  const family = research.facts.family;
  const weights = research.facts.open_weights;
  return {
    ...previous,
    id,
    author: previous?.author ?? id.split("/")[0]!,
    name: typeof name === "string" ? name : previous?.name ?? id,
    ...(typeof family === "string" ? { family } : {}),
    ...(typeof weights === "boolean" ? { openWeights: weights } : {}),
    contextLength: typeof context === "number" ? context : previous?.contextLength ?? 0,
    modalities: {
      input: researchedModalities(research, "input", previous?.modalities.input),
      output: researchedModalities(research, "output", previous?.modalities.output),
    },
    aliases: Array.from(new Set([...(previous?.aliases ?? []), ...(id !== research.id ? [research.id] : [])])),
    research,
  };
}

function updateDirectSurface(endpoint: CatalogEndpoint, model: CatalogModel): CatalogEndpoint {
  const known = new Set(endpoint.supportedParameters);
  const core = model.research?.facts;
  const provider = endpoint.providerId;
  const upstream = endpoint.upstreamModelId;
  if (provider === "openai" && RESPONSES_TOOLS.test(upstream)) {
    for (const field of ["tools", "tool_choice", "parallel_tool_calls", "temperature", "top_p", "logprobs", "top_logprobs"]) known.delete(field);
    if (core?.json_schema_outputs === true) known.add("response_format");
    return { ...endpoint, inputModalities: model.modalities.input.filter((modality) => modality === "text" || modality === "image"), supportedParameters: [...known] };
  }
  if (provider === "google" && GEMINI_4.test(upstream)) {
    known.add("response_format");
    if (core?.tools === true) known.add("tools");
    return {
      ...endpoint,
      inputModalities: model.modalities.input.filter((modality) => ["text", "image", "audio"].includes(modality)),
      supportedParameters: [...known],
    };
  }
  return endpoint;
}

/** Join verified identities onto the existing provider configuration. */
export function mergeResearchOverlay(base: CatalogSnapshot, overlay: ResearchOverlay): CatalogSnapshot {
  const models = new Map(base.models.map((model) => [model.id, model]));
  const identities = new Map<string, string | null>();
  for (const id of models.keys()) {
    const comparable = comparableId(id);
    identities.set(comparable, identities.has(comparable) ? null : id);
  }
  const canonical = new Map<string, string>();
  for (const research of overlay.models) {
    const existing = models.get(research.id) ?? models.get(identities.get(comparableId(research.id)) ?? "");
    const merged = mergeModel(research, existing);
    canonical.set(research.id, merged.id);
    models.set(merged.id, merged);
  }

  const providers = new Set(base.providers.map((provider) => provider.id));
  const endpoints = new Map(base.endpoints.map((endpoint) => [endpoint.id, endpoint]));
  const endpointByOffer = new Map(base.endpoints.map((endpoint) => [
    [endpoint.modelId, endpoint.providerId, endpoint.upstreamModelId].join("\0"), endpoint,
  ]));
  for (const offer of overlay.offers) {
    const modelId = canonical.get(offer.id);
    const model = modelId ? models.get(modelId) : undefined;
    const research = model?.research?.facts;
    if (!model || !modelId || !research || !providers.has(offer.provider) || offer.availabilityRestricted) continue;
    if (research.status === "retired" || research.status === "deprecated" || offer.status === "deprecated") continue;
    if (!model.modalities.output.includes("text") || research.output_embedding === true) continue;
    const previous = endpointByOffer.get([modelId, offer.provider, offer.upstream].join("\0"));
    // New chat endpoints require an audited direct API surface. Other new
    // models still appear in the inventory and retain any existing offers.
    const audited = (offer.provider === "openai" && RESPONSES_TOOLS.test(offer.upstream))
      || (offer.provider === "google" && GEMINI_4.test(offer.upstream));
    if (!previous && !audited) continue;
    const input = typeof research.input_price === "number" ? research.input_price : offer.input;
    const output = typeof research.output_price === "number" ? research.output_price : offer.output;
    const capabilities = previous ? [...previous.supportedParameters] : [];
    if (research.reasoning_mode_supported === true && !capabilities.includes("reasoning")) capabilities.push("reasoning");
    const replacement: CatalogEndpoint = {
      ...previous,
      id: previous?.id ?? [modelId, offer.provider, offer.upstream].join("::"),
      modelId, providerId: offer.provider, upstreamModelId: offer.upstream,
      pricing: { ...previous?.pricing, promptPico: picoPerTokenFromPerMTok(input), completionPico: picoPerTokenFromPerMTok(output) },
      contextLength: offer.context,
      ...(typeof research.max_output_tokens === "number" ? { maxCompletionTokens: research.max_output_tokens } : {}),
      supportedParameters: capabilities,
      status: previous?.status ?? "active",
      source: { name: "routing-research", fetchedAt: overlay.date + "T00:00:00Z", confidence: "medium" },
    };
    endpoints.set(replacement.id, updateDirectSurface(replacement, model));
  }
  return {
    ...base,
    version: base.version + "+research-" + overlay.date,
    workflows: overlay.routedProfiles.map((profile) => ({
      ...profile, planner: canonical.get(profile.planner) ?? profile.planner, executor: canonical.get(profile.executor) ?? profile.executor,
    })),
    counts: { providers: base.providers.length, models: models.size, endpoints: endpoints.size },
    models: [...models.values()],
    endpoints: [...endpoints.values()].map((endpoint) => {
      const model = models.get(endpoint.modelId);
      if (!model?.research) return endpoint;
      const status = model.research.facts.status;
      if (status === "retired" || status === "deprecated") return { ...endpoint, status: status === "retired" ? "unavailable" : "deprecated" };
      return updateDirectSurface(endpoint, model);
    }),
  };
}
