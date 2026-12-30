/** The only addresses the daily check reads. None comes from a fetched page or from a request. */
import { z } from "zod";
import type { ModelsDevModel, ModelsDevProvider, Payload } from "../build";

export const SOURCES = {
  modelsDev: { name: "models.dev", url: "https://models.dev/api.json", maxBytes: 40_000_000 },
  openRouter: { name: "OpenRouter", url: "https://openrouter.ai/api/v1/models", maxBytes: 15_000_000 },
  epoch: { name: "Epoch AI", url: "https://epoch.ai/data/benchmark_data.zip", maxBytes: 30_000_000 },
} as const;
export type SourceId = keyof typeof SOURCES;

const REPOSITORY = /^[A-Za-z0-9][\w.-]{0,95}\/[A-Za-z0-9][\w.-]{0,95}$/;

/** Hugging Face's own data about a model and its official page, or null for a name that is not a plain repository. */
export function huggingFaceUrls(repository: string): { data: string; card: string } | null {
  if (!REPOSITORY.test(repository) || repository.includes("..")) return null;
  return { data: `https://huggingface.co/api/models/${repository}`, card: `https://huggingface.co/${repository}/raw/main/README.md` };
}

export type Download = (url: string, maxBytes: number) => Promise<Uint8Array>;

/** A redirect could lead anywhere, so it counts as a failure. So does a page that is longer than expected. */
export function createDownload(fetchImpl: typeof fetch = fetch, timeoutMs = 60_000): Download {
  return async (url, maxBytes) => {
    const response = await fetchImpl(url, { headers: { accept: "*/*", "user-agent": "catalog-check" }, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok || !response.body) throw new Error(`The site answered with HTTP ${response.status}.`);
    const parts: Uint8Array[] = [];
    let size = 0;
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) { await reader.cancel(); throw new Error("The file is larger than expected."); }
      parts.push(value);
    }
    const all = new Uint8Array(size);
    let at = 0;
    for (const part of parts) { all.set(part, at); at += part.length; }
    return all;
  };
}

const usd = z.number().optional();
const modelSchema = z.object({
  id: z.string().optional(), name: z.string().optional(), family: z.string().optional(), canonical_model_id: z.string().optional(),
  attachment: z.boolean().optional(), reasoning: z.boolean().optional(), tool_call: z.boolean().optional(), structured_output: z.boolean().optional(),
  temperature: z.boolean().optional(), open_weights: z.boolean().optional(), release_date: z.string().max(10).optional(),
  modalities: z.object({ input: z.array(z.string()).optional(), output: z.array(z.string()).optional() }).optional(),
  limit: z.object({ context: z.number().int().nonnegative().optional(), output: z.number().int().nonnegative().optional() }).optional(),
  cost: z.object({ input: usd, output: usd, cache_read: usd, cache_write: usd, request: usd }).optional(),
});
const providerSchema = z.object({
  id: z.string().optional(), name: z.string().optional(), api: z.string().optional(), npm: z.string().optional(),
  env: z.array(z.string().regex(/^[A-Z0-9][A-Z0-9_]{1,80}$/)).optional(), models: z.record(z.string(), z.unknown()).optional(),
});

/** Reads the models.dev list entry by entry: one broken entry is left out, and a list with many is refused. */
export function parseModelsDev(raw: unknown): Payload {
  const payload: Payload = {};
  let read = 0;
  let broken = 0;
  for (const [id, entry] of Object.entries(z.record(z.string(), z.unknown()).parse(raw))) {
    const provider = providerSchema.safeParse(entry);
    if (!provider.success || !/^[a-z0-9][\w.-]{0,63}$/i.test(id)) { broken += 1; continue; }
    const models: Record<string, ModelsDevModel> = {};
    for (const [modelId, value] of Object.entries(provider.data.models ?? {})) {
      const model = modelSchema.safeParse(value);
      read += 1;
      if (model.success) models[modelId] = defined(model.data); else broken += 1;
    }
    payload[id] = { ...defined<Omit<ModelsDevProvider, "models">>({ id: provider.data.id, name: provider.data.name, api: provider.data.api, npm: provider.data.npm, env: provider.data.env }), models };
  }
  if (read < 1_000 || broken > read * 0.05) throw new Error("The models.dev list has changed its form.");
  return payload;
}

/** Leaves out fields without a value, as the source does. */
function defined<T extends object>(value: { [K in keyof T]?: T[K] | undefined }): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;
}
