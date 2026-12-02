import { z } from "zod";
import { CATEGORIES, TIERS } from "./types";

/** Validation boundary for research artifacts. Never imported by a per-token path. */

const factSchema = z.object({
  value: z.unknown(),
  source: z.string().min(1),
  retrievedAt: z.string().min(1),
  confidence: z.enum(["high", "medium", "low"]),
});

export const metricEvidenceSchema = z.object({
  benchmark: z.string().min(1),
  metric: z.string().min(1),
  value: z.number().finite(),
  normalised: z.number().min(0).max(1),
  sourceId: z.string().min(1),
  url: z.string().url(),
  note: z.string().optional(),
});

export const categoryProfileSchema = z.object({
  affinity: z.number().min(0).max(1).nullable(),
  evidence: z.enum(["A", "B", "C", "D"]),
  basis: z.string().min(1),
  metrics: z.array(metricEvidenceSchema),
});

export const offeringSchema = z.object({
  providerId: z.string().min(1),
  upstreamId: z.string().min(1),
  inputPerMTok: z.number().min(0).nullable(),
  outputPerMTok: z.number().min(0).nullable(),
  contextWindow: z.number().int().min(0),
  maxOutput: z.number().int().min(0).nullable(),
  quantization: z.string().nullable(),
  status: z.enum(["active", "deprecated", "unavailable"]),
});

export const researchModelSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  vendor: z.string().min(1),
  family: z.string().nullable(),
  aliases: z.array(z.string()),
  providerIds: z.record(z.string(), z.string()),
  lifecycle: z.object({
    status: z.enum(["active", "preview", "deprecated", "retired", "unknown"]),
    released: factSchema.nullable(),
    deprecated: factSchema.nullable(),
    retired: factSchema.nullable(),
  }),
  architecture: z.object({
    parameters: z.number().positive().nullable(),
    activeParameters: z.number().positive().nullable(),
    openWeights: factSchema.nullable(),
    license: factSchema.nullable(),
  }),
  modalities: z.object({ input: z.array(z.string()), output: z.array(z.string()) }),
  limits: z.object({
    contextWindow: factSchema.nullable(),
    maxOutput: factSchema.nullable(),
    knowledgeCutoff: factSchema.nullable(),
  }),
  features: z.record(z.string(), factSchema.nullable()),
  pricing: z.object({
    inputPerMTok: factSchema.nullable(),
    outputPerMTok: factSchema.nullable(),
    cachedReadPerMTok: factSchema.nullable(),
    cachedWritePerMTok: factSchema.nullable(),
    freeTier: z.boolean(),
  }),
  offerings: z.array(offeringSchema),
  performance: z.object({
    throughputTokPerSec: factSchema.nullable(),
    ttftMs: factSchema.nullable(),
  }),
  quirks: z.object({
    maxTokensField: z.enum(["max_tokens", "max_completion_tokens"]).nullable(),
    unsupportedParams: z.array(z.string()),
    restrictions: z.array(z.string()),
  }),
  dataPolicy: z.object({
    trainsOnData: factSchema.nullable(),
    zeroRetention: factSchema.nullable(),
  }),
  profile: z.object({
    tier: z.enum(TIERS),
    categories: z.record(z.enum(CATEGORIES), categoryProfileSchema),
    goodFor: z.array(z.string()),
    avoidFor: z.array(z.string()),
    routingHints: z.array(z.string()),
  }),
  provenance: z.object({
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
    sourceIds: z.array(z.string()),
  }),
});
export type ResearchModelInput = z.input<typeof researchModelSchema>;
export type ResearchModelParsed = z.infer<typeof researchModelSchema>;

export const profileEntrySchema = z.object({
  id: z.string().min(1),
  tier: z.enum(TIERS),
  contextWindow: z.number().int().min(0),
  inputPerMTok: z.number().min(0),
  outputPerMTok: z.number().min(0),
  modalities: z.object({ input: z.array(z.string()), output: z.array(z.string()) }),
  features: z.array(z.string()),
  knowledgeCutoff: z.string().nullable(),
  openWeights: z.boolean(),
  // Partial by design: a model that cannot accept a modality has no entry.
  // Keys are the category names from `CATEGORIES`.
  categories: z.record(
    z.string(),
    z.tuple([
      z.number().min(0).max(1),
      z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
    ]),
  ),
  routingHints: z.array(z.string()),
  lifecycleStatus: z.enum(["active", "preview", "deprecated", "retired", "unknown"]).optional(),
  trainsOnData: z.boolean().nullable().optional(),
  zeroRetention: z.boolean().nullable().optional(),
  updatedAt: z.string().min(1).optional(),
});

export const profileIndexSchema = z.object({
  version: z.string().min(1),
  generatedAt: z.string().min(1),
  counts: z.object({
    models: z.number().int().min(0),
    profiled: z.number().int().min(0),
    measured: z.number().int().min(0),
    vendors: z.number().int().min(0),
  }),
  models: z.record(z.string(), profileEntrySchema),
});

export const sourceRecordSchema = z.object({
  id: z.string().min(1),
  url: z.string().url(),
  title: z.string().min(1),
  retrievedAt: z.string().min(1),
  license: z.string().min(1),
  usedFor: z.array(z.string()),
  note: z.string().optional(),
});
