import { z } from "zod";

/**
 * Normalized catalog. One Model is canonical (for example `openai/gpt-5`), and
 * one Endpoint is a provider's offering of it, with its own price and limits.
 * Money is integer pico-USD per token.
 */

export const providerKindSchema = z.enum(["openai-compatible", "anthropic", "google-openai", "local"]);
export type ProviderKind = z.infer<typeof providerKindSchema>;

export const sizeClassSchema = z.enum(["tiny", "small", "medium", "large", "frontier"]);
export type SizeClass = z.infer<typeof sizeClassSchema>;

export const modalitySchema = z.enum(["text", "image", "audio", "pdf", "video"]);
export type Modality = z.infer<typeof modalitySchema>;

export const quantizationSchema = z.enum(["fp4", "fp6", "fp8", "fp16", "bf16", "int4", "int8", "unknown"]);
export type Quantization = z.infer<typeof quantizationSchema>;

export const modelResearchSchema = z.object({
  id: z.string(),
  facts: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
  scores: z.record(z.string(), z.object({ affinity: z.number().min(0).max(1), lower: z.number().min(0).max(1) })),
  codeObservation: z.object({
    benchmark: z.string(), percent: z.number().min(0).max(100), runDate: z.iso.date(), setting: z.string(),
  }).optional(),
  sources: z.array(z.object({ url: z.url(), publisher: z.string() })),
});
export type ModelResearch = z.infer<typeof modelResearchSchema>;
export const catalogWorkflowSchema = z.object({
  name: z.string(), surface: z.string(), planner: z.string(), executor: z.string(), url: z.url().optional(),
});
export type CatalogWorkflow = z.infer<typeof catalogWorkflowSchema>;

export const providerSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  kind: providerKindSchema,
  baseUrl: z.string().url(),
  auth: z.object({
    scheme: z.enum(["bearer", "x-api-key", "none"]),
    envVar: z.string().nullable(),
  }),
  dataPolicy: z.object({
    trainsOnData: z.boolean().nullable(),
    retention: z.enum(["none", "30d", "unknown"]),
    zdr: z.boolean(),
  }),
  quirks: z.object({
    maxTokensField: z.enum(["max_tokens", "max_completion_tokens"]).optional(),
    noStreamUsage: z.boolean().optional(),
    noTools: z.boolean().optional(),
  }),
});
export type Provider = z.infer<typeof providerSchema>;

export const modelSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  author: z.string(),
  family: z.string().optional(),
  modalities: z.object({ input: z.array(modalitySchema), output: z.array(modalitySchema) }),
  contextLength: z.number().int().min(0),
  openWeights: z.boolean().optional(),
  sizeClass: sizeClassSchema.optional(),
  /** ISO date or YYYY-MM, when the source lists one. */
  releaseDate: z.string().optional(),
  /** Billions of parameters, when the runtime reports them. */
  paramsB: z.number().positive().optional(),
  aliases: z.array(z.string()).default([]),
  research: modelResearchSchema.optional(),
});
export type CatalogModel = z.infer<typeof modelSchema>;

export const endpointSchema = z.object({
  id: z.string().min(1),
  modelId: z.string().min(1),
  providerId: z.string().min(1),
  upstreamModelId: z.string().min(1),
  pricing: z.object({
    promptPico: z.number().int().min(0),
    completionPico: z.number().int().min(0),
    cacheReadPico: z.number().int().min(0).optional(),
    cacheWritePico: z.number().int().min(0).optional(),
    requestPico: z.number().int().min(0).optional(),
  }),
  contextLength: z.number().int().min(0),
  maxCompletionTokens: z.number().int().min(0).optional(),
  supportedParameters: z.array(z.string()),
  /** Verified input support for the provider's configured API surface. */
  inputModalities: z.array(modalitySchema).optional(),
  quantization: quantizationSchema.optional(),
  status: z.enum(["active", "deprecated", "unavailable"]),
  local: z.boolean().optional(),
  source: z.object({
    name: z.string(),
    fetchedAt: z.string(),
    confidence: z.enum(["high", "medium", "low"]),
  }),
});
export type CatalogEndpoint = z.infer<typeof endpointSchema>;

export const snapshotSchema = z.object({
  version: z.string().min(1),
  generatedAt: z.number().int().min(0),
  source: z.object({
    name: z.string(),
    url: z.string().url(),
    license: z.string(),
    attribution: z.string(),
  }),
  counts: z.object({
    providers: z.number().int().min(0),
    models: z.number().int().min(0),
    endpoints: z.number().int().min(0),
  }),
  providers: z.array(providerSchema),
  models: z.array(modelSchema),
  endpoints: z.array(endpointSchema),
  workflows: z.array(catalogWorkflowSchema).optional(),
});
export type CatalogSnapshot = z.infer<typeof snapshotSchema>;

export const snapshotSummarySchema = z.object({
  version: z.string(),
  generatedAt: z.number(),
  source: snapshotSchema.shape.source,
  counts: snapshotSchema.shape.counts,
});
export type SnapshotSummary = z.infer<typeof snapshotSummarySchema>;

export function snapshotSummary(snapshot: CatalogSnapshot): SnapshotSummary {
  return {
    version: snapshot.version,
    generatedAt: snapshot.generatedAt,
    source: snapshot.source,
    counts: snapshot.counts,
  };
}
