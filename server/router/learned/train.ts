import { round3 } from "../../research/affinity";
import type { Category } from "../../research/types";
import { CATEGORIES } from "../../research/types";
import { createRng, hashString } from "../../core/rng";
import { contextFit, evidenceValue, featureVector, type FeatureVector, type RankCandidate, type RankNeeds } from "./features";
import { routerModelSchema, type RouterModelArtifact } from "./ranker";
import { FEATURE_NAMES } from "./features";

/**
 * Deterministic learning-to-rank trainer.
 *
 * Training signal is the documented evidence-based utility below, not invented
 * traffic: we cannot observe a user's preference, so we learn to reproduce the
 * ranking the cited benchmarks justify, with price as a tie-breaker. The learned
 * weights then generalise that policy to feature combinations (for example
 * "high affinity but weak evidence" or "cheap and just good enough") that a
 * hand-written rule would have to special-case.
 *
 * Same input, same options -> byte-identical artifact.
 */

export interface TrainingModel {
  id: string;
  tier: RankCandidate["tier"];
  affinity: Partial<Record<Category, number>>;
  evidence: Partial<Record<Category, 0 | 1 | 2 | 3>>;
  pricePerMTok: number;
  contextLength: number;
  hasTools: boolean;
  hasVision: boolean;
  hasReasoning: boolean;
  hasStructured: boolean;
  openWeights: boolean;
}

export interface TrainOptions {
  trainedAt: string;
  seed?: number;
  epochs?: number;
  learningRate?: number;
  l2?: number;
  maxPairsPerCategory?: number;
  /** Prompt size used for the context-fit feature while training. */
  trainingPromptTokens?: number;
}

const DEFAULTS = {
  seed: 20_261_030,
  epochs: 60,
  learningRate: 0.35,
  l2: 0.002,
  maxPairsPerCategory: 6_000,
  trainingPromptTokens: 32_000,
};

/**
 * Evidence-first utility. Affinity dominates; price is a small, bounded
 * subtraction so a cheaper model only wins when quality is close. This is the
 * same trade-off the `balanced` policy generation style uses.
 */
export function utility(input: {
  affinity: number;
  pricePerMTok: number;
  contextFitValue: number;
  /** 0..1 evidence strength; unknown evidence is a real risk, so it is penalised. */
  evidence?: number;
}): number {
  const evidence = input.evidence ?? 1;
  return (
    input.affinity -
    0.10 * Math.log10(1 + Math.max(0, input.pricePerMTok)) -
    0.05 * (1 - Math.max(0, Math.min(1, input.contextFitValue))) -
    0.10 * (1 - Math.max(0, Math.min(1, evidence)))
  );
}

interface Sample {
  x: FeatureVector;
  y: FeatureVector;
  betterId: string;
  worseId: string;
  /** Importance weight: pairs with a large utility gap teach more. */
  weight: number;
}

interface CategoryData {
  models: TrainingModel[];
  vectors: FeatureVector[];
  utilities: number[];
  trainPairs: Sample[];
  holdoutPairs: Sample[];
}

function candidateFor(model: TrainingModel, category: Category): RankCandidate {
  return {
    affinity: model.affinity[category] ?? 0,
    evidenceCode: model.evidence[category] ?? 0,
    pricePerMTok: model.pricePerMTok,
    contextLength: model.contextLength,
    hasTools: model.hasTools,
    hasVision: model.hasVision,
    hasReasoning: model.hasReasoning,
    hasStructured: model.hasStructured,
    openWeights: model.openWeights,
    tier: model.tier,
  };
}

export function isHoldout(id: string): boolean {
  return Number.parseInt(hashString(id).slice(0, 4), 16) % 5 === 0;
}

function prepareCategory(
  models: TrainingModel[],
  category: Category,
  options: Required<Pick<TrainOptions, "seed" | "maxPairsPerCategory" | "trainingPromptTokens">>,
): CategoryData {
  const eligible = models
    .filter((model) => typeof model.affinity[category] === "number")
    .sort((a, b) => a.id.localeCompare(b.id));
  const needs: RankNeeds = { promptTokens: options.trainingPromptTokens };
  const vectors = eligible.map((model) => featureVector(candidateFor(model, category), needs));
  const utilities = eligible.map((model) =>
    utility({
      affinity: model.affinity[category] ?? 0,
      pricePerMTok: model.pricePerMTok,
      contextFitValue: contextFit(model.contextLength, needs),
      evidence: evidenceValue(model.evidence[category] ?? 0),
    }),
  );

  const rng = createRng((options.seed + Number.parseInt(hashString(category).slice(0, 6), 16)) >>> 0);
  const pairs = new Map<string, Sample>();
  const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

  if (eligible.length > 1) {
    for (let attempt = 0; attempt < options.maxPairsPerCategory * 4; attempt++) {
      if (pairs.size >= options.maxPairsPerCategory) break;
      const first = rng.int(eligible.length);
      const second = rng.int(eligible.length);
      if (first === second) continue;
      const delta = utilities[first]! - utilities[second]!;
      if (Math.abs(delta) < 0.01) continue;
      const better = delta > 0 ? first : second;
      const worse = delta > 0 ? second : first;
      const key = pairKey(eligible[better]!.id, eligible[worse]!.id);
      if (pairs.has(key)) continue;
      pairs.set(key, {
        x: vectors[better]!,
        y: vectors[worse]!,
        betterId: eligible[better]!.id,
        worseId: eligible[worse]!.id,
        // Normalise so a typical pair has weight ~1 while a cross-tier pair
        // (delta ~0.2) counts several times more. Without this, within-tier
        // price ties drown out the quality signal.
        weight: Math.min(4, Math.max(0.25, Math.abs(delta) * 12)),
      });
    }
  }

  const all = [...pairs.values()].sort(
    (a, b) => a.betterId.localeCompare(b.betterId) || a.worseId.localeCompare(b.worseId),
  );
  const trainPairs = all.filter((pair) => !isHoldout(pair.betterId) && !isHoldout(pair.worseId));
  const holdoutPairs = all.filter((pair) => isHoldout(pair.betterId) && isHoldout(pair.worseId));

  return { models: eligible, vectors, utilities, trainPairs, holdoutPairs };
}

function sigmoid(value: number): number {
  if (value >= 0) return 1 / (1 + Math.exp(-value));
  const exp = Math.exp(value);
  return exp / (1 + exp);
}

function dot(a: readonly number[], b: readonly number[]): number {
  let sum = 0;
  for (let index = 0; index < a.length; index++) sum += (a[index] ?? 0) * (b[index] ?? 0);
  return sum;
}

const DEFAULT_BOUNDS = new Map<string, [number, number]>([
  // Quality signals may only ever add value.
  ["affinity", [0, 10]],
  ["evidence", [0, 5]],
  ["tier", [0, 5]],
  ["measuredAffinity", [0, 5]],
  // Price may only ever subtract, and only by a bounded amount: a cheaper
  // model must not outrank one with a materially better evidenced score.
  ["logPrice", [-0.35, 0]],
  ["pricePerAffinity", [-0.35, 0]],
]);

function clampWeight(feature: string, value: number): number {
  const bounds = DEFAULT_BOUNDS.get(feature) ?? [-5, 5];
  return Math.max(bounds[0], Math.min(bounds[1], value));
}

function trainWeights(
  pairs: Sample[],
  options: Required<Pick<TrainOptions, "epochs" | "learningRate" | "l2">>,
): number[] {
  const weights = FEATURE_NAMES.map(() => 0);
  if (pairs.length === 0) return weights;

  for (let epoch = 0; epoch < options.epochs; epoch++) {
    let magnitude = 0;
    for (const pair of pairs) {
      const diff = pair.x.map((value, index) => value - (pair.y[index] ?? 0));
      const probability = sigmoid(dot(weights, diff));
      const step = (1 - probability) * options.learningRate * pair.weight;
      for (let index = 0; index < weights.length; index++) {
        const updated = weights[index]! + step * diff[index]! - options.l2 * weights[index]!;
        weights[index] = clampWeight(FEATURE_NAMES[index]!, updated);
      }
      magnitude += Math.abs(1 - probability);
    }
    // Converged: every pair is classified almost perfectly.
    if (magnitude / pairs.length < 0.02) break;
  }
  return weights.map((weight) => Number(weight.toFixed(6)));
}

function accuracy(weights: readonly number[], pairs: readonly Sample[]): number {
  if (pairs.length === 0) return 0;
  let correct = 0;
  for (const pair of pairs) {
    const diff = pair.x.map((value, index) => value - (pair.y[index] ?? 0));
    if (dot(weights, diff) > 0) correct++;
  }
  return round3(correct / pairs.length);
}

function topIndex(weights: readonly number[], data: CategoryData): number {
  if (data.models.length === 0) return -1;
  const scored = data.vectors.map((vector, index) => ({ index, score: dot(weights, vector) }));
  scored.sort((a, b) => b.score - a.score || data.models[a.index]!.id.localeCompare(data.models[b.index]!.id));
  return scored[0]?.index ?? -1;
}

function topK(weights: readonly number[], data: CategoryData, k: number): boolean {
  const bestUtilityIndex = data.utilities.indexOf(Math.max(...data.utilities));
  return topIndex(weights, data) >= 0 && topKIncludes(weights, data, k, bestUtilityIndex);
}

function topKIncludes(weights: readonly number[], data: CategoryData, k: number, index: number): boolean {
  const scored = data.vectors.map((vector, position) => ({ position, score: dot(weights, vector) }));
  scored.sort((a, b) => b.score - a.score || data.models[a.position]!.id.localeCompare(data.models[b.position]!.id));
  return scored.slice(0, k).some((entry) => entry.position === index);
}

export function trainRanker(models: readonly TrainingModel[], options: TrainOptions): RouterModelArtifact {
  const merged = { ...DEFAULTS, ...options } as typeof DEFAULTS & TrainOptions;
  const sortable = [...models].sort((a, b) => a.id.localeCompare(b.id));

  const weights: Record<string, number[]> = {};
  const perCategory: CategoryData[] = [];
  let trainedPairs = 0;
  let heldOutPairs = 0;
  let correct = 0;
  let heldOutCorrect = 0;
  let top1 = 0;
  let top3 = 0;
  let considered = 0;
  let regretSum = 0;
  let withinTolerance = 0;

  for (const category of CATEGORIES) {
    const data = prepareCategory(sortable, category, {
      seed: merged.seed,
      maxPairsPerCategory: merged.maxPairsPerCategory,
      trainingPromptTokens: merged.trainingPromptTokens,
    });
    if (data.models.length === 0) continue;
    const categoryWeights = trainWeights(data.trainPairs, {
      epochs: merged.epochs,
      learningRate: merged.learningRate,
      l2: merged.l2,
    });
    weights[category] = categoryWeights;
    perCategory.push(data);
    trainedPairs += data.trainPairs.length;

    const evaluation = data.holdoutPairs.length > 0 ? data.holdoutPairs : data.trainPairs;
    heldOutPairs += data.holdoutPairs.length;
    correct += Math.round(accuracy(categoryWeights, data.trainPairs) * data.trainPairs.length);
    heldOutCorrect += Math.round(accuracy(categoryWeights, evaluation) * evaluation.length);
    if (topK(categoryWeights, data, 1)) top1++;
    if (topK(categoryWeights, data, 3)) top3++;
    const bestUtility = Math.max(...data.utilities);
    const chosen = topIndex(categoryWeights, data);
    const regret = chosen >= 0 ? Math.max(0, bestUtility - data.utilities[chosen]!) : 0;
    regretSum += regret;
    if (regret <= 0.02) withinTolerance++;
    considered++;
  }

  const pairwiseAccuracy =
    trainedPairs === 0 ? 0 : round3(correct / trainedPairs);
  const heldOutAccuracy = heldOutPairs > 0 ? round3(heldOutCorrect / heldOutPairs) : pairwiseAccuracy;

  const artifact: RouterModelArtifact = routerModelSchema.parse({
    version: 1,
    trainedAt: options.trainedAt,
    datasetHash: hashString(
      sortable
        .map((model) => `${model.id}:${Object.entries(model.affinity).sort().map(([key, value]) => `${key}=${value}`).join(",")}`)
        .join(";"),
    ),
    featureNames: [...FEATURE_NAMES],
    categories: Object.keys(weights).sort(),
    weights,
    metrics: {
      models: sortable.length,
      pairsTrained: trainedPairs,
      heldOutPairs,
      pairwiseAccuracy,
      heldOutAccuracy,
      meanRegret: considered === 0 ? 0 : round3(regretSum / considered),
      top1WithinTolerance: considered === 0 ? 0 : round3(withinTolerance / considered),
      top1Accuracy: considered === 0 ? 0 : round3(top1 / considered),
      top3Recall: considered === 0 ? 0 : round3(top3 / considered),
    },
    notes: [
      "Linear pairwise ranker (Bradley-Terry) trained on evidence-based utility, not production traffic.",
      "Utility = affinity - 0.10*log10(1+pricePerMTok) - 0.05*(1-contextFit); see docs/research-method.md.",
      "Held-out split is deterministic: hash(model id) % 5 == 0.",
      "Categories with no benchmark evidence use the labelled C-level prior, so they teach price and tier more than quality.",
    ],
  });

  if (heldOutPairs > 0 && heldOutAccuracy < 0.6) {
    artifact.notes.push(
      `WARNING: held-out pairwise accuracy is ${heldOutAccuracy}; the learned ordering should not be trusted over an explicit provider.sort.`,
    );
  }
  return artifact;
}
