/** Adds what OpenRouter's own public list knows to the models.dev list: models it lacks, and OpenRouter's own prices. */
import { z } from "zod";
import type { ModelsDevModel, Payload } from "../build";

const price = z.string().transform(Number).refine((value) => Number.isFinite(value));
const listedSchema = z.object({
  id: z.string().min(1).max(200),
  name: z.string(),
  created: z.number().int().positive(),
  hugging_face_id: z.string().nullish(),
  context_length: z.number().int().nonnegative().nullish(),
  architecture: z.object({ input_modalities: z.array(z.string()), output_modalities: z.array(z.string()) }),
  pricing: z.object({ prompt: price, completion: price, input_cache_read: price.optional(), input_cache_write: price.optional(), request: price.optional() }),
  top_provider: z.object({ max_completion_tokens: z.number().int().nonnegative().nullish() }).nullish(),
  supported_parameters: z.array(z.string()).nullish(),
});
export type OpenRouterModel = z.infer<typeof listedSchema>;

/** One entry that we cannot read is skipped; a list where most are unreadable is refused. */
export function parseOpenRouter(raw: unknown): OpenRouterModel[] {
  const { data } = z.object({ data: z.array(z.unknown()) }).parse(raw);
  const models = data.flatMap((entry) => { const parsed = listedSchema.safeParse(entry); return parsed.success ? [parsed.data] : []; });
  if (models.length < 100 || models.length < data.length * 0.8) throw new Error("OpenRouter's list has changed its form.");
  return models;
}

/** Batch prices, moving names (`~…`) and routers (price -1) are not models one can place. */
const isModel = (model: OpenRouterModel) => !/^~|:batch$|^openrouter\//.test(model.id) && model.pricing.prompt >= 0 && model.pricing.completion >= 0;

/** Letters and digits only, so `claude-mythos-5.1` meets `claude-mythos-5-1`. A date or a suffix stays: it may be another model. */
const exactKey = (id: string) => id.toLowerCase().split("/").at(-1)!.replace(/[\s._-]+/g, "-");

const MODALITIES: Readonly<Record<string, string>> = { file: "pdf" };
const perMTok = (usd: number) => Number((usd * 1e6).toPrecision(12));

export function withOpenRouter(payload: Payload, listed: readonly OpenRouterModel[]): Payload {
  const shop = payload.openrouter;
  if (!shop) return payload;
  const known = new Map<string, Set<string>>();
  for (const provider of Object.values(payload)) {
    for (const [id, model] of Object.entries(provider.models ?? {})) {
      const canonical = model.canonical_model_id ?? model.id ?? id;
      if (canonical.includes("/")) known.set(exactKey(canonical), (known.get(exactKey(canonical)) ?? new Set()).add(canonical));
    }
  }
  const models: Record<string, ModelsDevModel> = { ...shop.models };
  for (const model of listed.filter(isModel)) {
    const cost = {
      input: perMTok(model.pricing.prompt), output: perMTok(model.pricing.completion),
      ...(model.pricing.input_cache_read !== undefined ? { cache_read: perMTok(model.pricing.input_cache_read) } : {}),
      ...(model.pricing.input_cache_write !== undefined ? { cache_write: perMTok(model.pricing.input_cache_write) } : {}),
    };
    const existing = models[model.id];
    if (existing) {
      // What the shop itself says about its prices beats what a list says about the shop.
      models[model.id] = { ...existing, cost: { ...existing.cost, ...cost } };
      continue;
    }
    const same = known.get(exactKey(model.id));
    const parameters = new Set(model.supported_parameters ?? []);
    models[model.id] = {
      id: model.id,
      ...(same?.size === 1 ? { canonical_model_id: [...same][0]! } : {}),
      name: model.name.replace(/^[^:]{1,40}: /, ""),
      cost,
      limit: { context: model.context_length ?? 0, ...(model.top_provider?.max_completion_tokens ? { output: model.top_provider.max_completion_tokens } : {}) },
      modalities: {
        input: readable(model.architecture.input_modalities), output: readable(model.architecture.output_modalities),
      },
      reasoning: parameters.has("reasoning"), tool_call: parameters.has("tools"), structured_output: parameters.has("structured_outputs"),
      temperature: parameters.has("temperature"), attachment: model.architecture.input_modalities.includes("image"),
      open_weights: Boolean(model.hugging_face_id),
      release_date: new Date(model.created * 1000).toISOString().slice(0, 10),
    };
  }
  return { ...payload, openrouter: { ...shop, models } };
}

const readable = (modalities: readonly string[]) => modalities.map((entry) => MODALITIES[entry] ?? entry).filter((entry) => ["text", "image", "audio", "pdf", "video"].includes(entry));
