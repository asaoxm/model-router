import { z } from "zod";
import { CATEGORIES, type Category } from "../../research/types";
import { FEATURE_NAMES, featureVector, type RankCandidate, type RankNeeds } from "./features";

/**
 * The trained ranker is a linear learning-to-rank model: one weight vector per
 * capability category, applied to the fixed feature vector in `features.ts`.
 *
 * It is deliberately tiny (13 weights per category) so it can run on Workers,
 * be reviewed in a diff, and never make a request path allocate. Training lives
 * in `train.ts`; the artifact is produced by `npm run train:router`.
 */

export const routerModelSchema = z.object({
  version: z.literal(1),
  trainedAt: z.string().min(1),
  datasetHash: z.string().min(1),
  featureNames: z.array(z.string()),
  categories: z.array(z.string()),
  weights: z.record(z.string(), z.array(z.number().finite())),
  metrics: z.object({
    models: z.number().int().min(0),
    pairsTrained: z.number().int().min(0),
    heldOutPairs: z.number().int().min(0),
    pairwiseAccuracy: z.number().min(0).max(1),
    heldOutAccuracy: z.number().min(0).max(1),
    /** Mean utility gap between the ranker's pick and the best possible pick. */
    meanRegret: z.number().min(0).max(1),
    top1WithinTolerance: z.number().min(0).max(1),
    top1Accuracy: z.number().min(0).max(1),
    top3Recall: z.number().min(0).max(1),
  }),
  notes: z.array(z.string()),
});
export type RouterModelArtifact = z.infer<typeof routerModelSchema>;

export interface RankExplanation {
  category: Category;
  score: number;
  features: number[];
  contributions: { feature: string; value: number; weight: number; contribution: number }[];
}

export interface RouterRanker {
  readonly version: string;
  readonly trainedAt: string;
  readonly metrics: RouterModelArtifact["metrics"];
  weightsFor(category: Category): readonly number[];
  score(category: Category, candidate: RankCandidate, needs: RankNeeds): number;
  explain(category: Category, candidate: RankCandidate, needs: RankNeeds): RankExplanation;
}

const ZERO_WEIGHTS = () => FEATURE_NAMES.map(() => 0);

export function parseRouterModel(text: string): RouterModelArtifact {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("Router model is not valid JSON. Run `npm run train:router`.");
  }
  const parsed = routerModelSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`Router model is invalid at ${issue?.path.join(".") || "root"}: ${issue?.message ?? "unknown"}`);
  }
  for (const category of parsed.data.categories) {
    const weights = parsed.data.weights[category];
    if (!weights || weights.length !== FEATURE_NAMES.length) {
      throw new Error(
        `Router model weights for "${category}" must have ${FEATURE_NAMES.length} entries (one per named feature).`,
      );
    }
  }
  if (parsed.data.featureNames.join(",") !== FEATURE_NAMES.join(",")) {
    throw new Error("Router model was trained against a different feature set; retrain with `npm run train:router`.");
  }
  return parsed.data;
}

export function createRanker(artifact: RouterModelArtifact): RouterRanker {
  const weights = new Map<string, readonly number[]>();
  for (const category of artifact.categories) weights.set(category, artifact.weights[category] ?? ZERO_WEIGHTS());

  const weightsFor = (category: Category): readonly number[] =>
    weights.get(category) ?? weights.get("general-chat") ?? ZERO_WEIGHTS();

  return {
    version: artifact.datasetHash,
    trainedAt: artifact.trainedAt,
    metrics: artifact.metrics,
    weightsFor,
    score(category, candidate, needs) {
      const vector = featureVector(candidate, needs);
      const w = weightsFor(category);
      let score = 0;
      for (let index = 0; index < vector.length; index++) score += (w[index] ?? 0) * vector[index]!;
      return Number(score.toFixed(6));
    },
    explain(category, candidate, needs) {
      const vector = featureVector(candidate, needs);
      const w = weightsFor(category);
      const contributions = FEATURE_NAMES.map((feature, index) => ({
        feature,
        value: Number((vector[index] ?? 0).toFixed(6)),
        weight: w[index] ?? 0,
        contribution: Number(((w[index] ?? 0) * (vector[index] ?? 0)).toFixed(6)),
      }));
      const score = Number(contributions.reduce((sum, entry) => sum + entry.contribution, 0).toFixed(6));
      return { category, score, features: vector, contributions };
    },
  };
}

export function isKnownCategory(value: string): value is Category {
  return (CATEGORIES as readonly string[]).includes(value);
}
