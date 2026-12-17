import { z } from "zod";

/**
 * Artifact contract for the frozen router prior. Validation happens at load
 * time only, never per token. `contentHash` is over the payload with the hash
 * field removed, so a hand-edited weight is rejected instead of silently used.
 */

export const PRIOR_ARTIFACT_VERSION = "router-prior.v1";

const splitMetricsSchema = z.object({
  pairs: z.number().int().min(0),
  accuracy: z.number().min(0).max(1),
});

export const priorArtifactSchema = z.object({
  version: z.literal(PRIOR_ARTIFACT_VERSION),
  contentHash: z.string().regex(/^[0-9a-f]{8}$/),
  trainedAt: z.string().min(1),
  featureVersion: z.literal("prior-features-v1"),
  featureNames: z.array(z.string().min(1)).min(1),
  categories: z.array(z.string().min(1)),
  model: z.object({
    kind: z.literal("logistic"),
    weights: z.record(z.string(), z.array(z.number().finite())),
    bias: z.record(z.string(), z.number().finite()),
  }),
  calibration: z.record(z.string(), z.object({ a: z.number().finite(), b: z.number().finite() })),
  ood: z.object({
    maxPromptTokens: z.number().int().positive(),
    maxTurns: z.number().int().positive(),
    minMargin: z.number().min(0).max(1),
  }),
  metrics: z.object({
    pairs: z.number().int().min(0),
    pairwiseAccuracy: z.number().min(0).max(1),
    bySplit: z.record(z.string(), splitMetricsSchema),
    byCategory: z.record(
      z.string(),
      z.object({
        pairs: z.number().int().min(0),
        trainPairs: z.number().int().min(0),
        heldOutPairs: z.number().int().min(0),
        accuracy: z.number().min(0).max(1),
      }),
    ),
    byLabelClass: z.record(z.string(), splitMetricsSchema),
    calibration: z.object({
      brier: z.number().min(0).max(1),
      ece: z.number().min(0).max(1),
      bins: z.number().int().positive(),
    }),
    ngramAblation: z.object({
      withNgrams: z.number().min(0).max(1),
      withoutNgrams: z.number().min(0).max(1),
    }),
    meanRegret: z.number().min(0).max(1),
  }),
  manifest: z.object({
    datasets: z.array(
      z.object({
        id: z.string().min(1),
        path: z.string().min(1),
        hash: z.string().min(1),
        rows: z.number().int().min(0),
        license: z.string().min(1),
        labelClass: z.string().min(1),
        redistributable: z.boolean(),
      }),
    ),
    labelCounts: z.record(z.string(), z.number().int().min(0)),
    splits: z.record(z.string(), z.object({ heldOutPairs: z.number().int().min(0), description: z.string() })),
    omittedCategories: z.array(z.string()),
    notes: z.array(z.string()),
  }),
});

export type PriorArtifact = z.infer<typeof priorArtifactSchema>;

export interface DatasetRef {
  id: string;
  path: string;
  hash: string;
  rows: number;
  license: string;
  labelClass: string;
  redistributable: boolean;
}

export const DEFAULT_OOD = {
  maxPromptTokens: 120_000,
  maxTurns: 40,
  minMargin: 0.05,
} as const;
