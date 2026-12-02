import { CATEGORIES, type Category } from "../../research/types";
import { FEATURE_NAMES } from "../learned/features";
import { buildPriorArtifact } from "./artifact";
import type { PriorLabelClass, PriorPair } from "./dataset";
import { QUERY_FEATURE_NAMES } from "./query";
import { DEFAULT_OOD, type DatasetRef, type PriorArtifact } from "./types";

/**
 * Deterministic pairwise logistic trainer with Platt calibration.
 *
 * Determinism rules: pairs arrive sorted by the builder, weights start at zero,
 * the epoch order is fixed, the calibration grid is fixed, and every stored
 * number is rounded. The same dataset therefore produces the same contentHash.
 *
 * Weights are bounded by the same monotone policy the learned ranker uses:
 * quality signals (affinity, evidence, tier, measured affinity) may only add,
 * and price may only subtract by a bounded amount. Without those bounds a thin
 * category fits a negative affinity weight, which is memorisation, not a prior.
 */

export const PRIOR_FEATURE_NAMES = ["bias", ...QUERY_FEATURE_NAMES, ...FEATURE_NAMES.slice(1)] as const;

const NGRAM_START = 1 + 12;
const NGRAM_END = NGRAM_START + 12;

function isNgramIndex(index: number): boolean {
  return index >= NGRAM_START && index < NGRAM_END;
}

const WEIGHT_BOUNDS: Record<string, readonly [number, number]> = {
  affinity: [0, 10],
  evidence: [0, 5],
  tier: [0, 5],
  measuredAffinity: [0, 5],
  logPrice: [-0.35, 0],
  pricePerAffinity: [-0.35, 0],
};

function boundsFor(index: number): readonly [number, number] {
  return WEIGHT_BOUNDS[PRIOR_FEATURE_NAMES[index] ?? ""] ?? [-5, 5];
}

export interface TrainInput {
  pairs: PriorPair[];
  labelCounts: Record<string, number>;
  datasets: DatasetRef[];
  trainedAt: string;
  notes?: string[];
}

interface TrainParams {
  epochs: number;
  learningRate: number;
  l2: number;
}

const DEFAULT_PARAMS: TrainParams = { epochs: 80, learningRate: 0.2, l2: 0.01 };

const A_GRID = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 5, 7.5, 10];
const B_GRID = [-2, -1.5, -1, -0.5, 0, 0.5, 1, 1.5, 2];

function sigmoid(value: number): number {
  if (value >= 0) return 1 / (1 + Math.exp(-value));
  const exp = Math.exp(value);
  return exp / (1 + exp);
}

function dot(weights: readonly number[], diff: readonly number[]): number {
  let sum = 0;
  for (let index = 0; index < weights.length; index++) sum += (weights[index] ?? 0) * (diff[index] ?? 0);
  return sum;
}

function round(value: number, digits = 6): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function trainWeights(pairs: readonly PriorPair[], params: TrainParams, maskNgrams: boolean): number[] {
  const weights = new Array<number>(PRIOR_FEATURE_NAMES.length).fill(0);
  if (pairs.length === 0) return weights;

  for (let epoch = 0; epoch < params.epochs; epoch++) {
    for (const pair of pairs) {
      const diff = pair.x.map((value, index) => {
        if (maskNgrams && isNgramIndex(index)) return 0;
        return value - (pair.y[index] ?? 0);
      });
      const probability = sigmoid(dot(weights, diff));
      const step = (1 - probability) * params.learningRate;
      for (let index = 0; index < weights.length; index++) {
        const updated = weights[index]! + step * (diff[index] ?? 0) - params.l2 * weights[index]!;
        const [lower, upper] = boundsFor(index);
        weights[index] = Math.max(lower, Math.min(upper, updated));
      }
    }
  }
  return weights.map((weight) => round(weight));
}

interface Calibration {
  a: number;
  b: number;
}

function fitCalibration(weights: readonly number[], pairs: readonly PriorPair[]): Calibration {
  if (pairs.length === 0) return { a: 1, b: 0 };
  let best: Calibration & { loss: number } = { a: 1, b: 0, loss: Number.POSITIVE_INFINITY };

  for (const a of A_GRID) {
    for (const b of B_GRID) {
      let loss = 0;
      for (const pair of pairs) {
        const score = dot(weights, pair.x.map((value, index) => value - (pair.y[index] ?? 0)));
        const probability = Math.min(1 - 1e-9, Math.max(1e-9, sigmoid(a * score + b)));
        loss -= Math.log(probability);
      }
      if (loss < best.loss - 1e-12) best = { a, b, loss };
    }
  }

  return { a: round(best.a, 4), b: round(best.b, 4) };
}

function probabilityOf(weights: readonly number[], calibration: Calibration, pair: PriorPair): number {
  const score = dot(weights, pair.x.map((value, index) => value - (pair.y[index] ?? 0)));
  return Math.min(1, Math.max(0, sigmoid(calibration.a * score + calibration.b)));
}

function accuracy(weights: readonly number[], calibration: Calibration, pairs: readonly PriorPair[]): number {
  if (pairs.length === 0) return 0;
  let correct = 0;
  // Strictly above 0.5: an uninformative p == 0.5 is a miss, not a hit.
  for (const pair of pairs) if (probabilityOf(weights, calibration, pair) > 0.5) correct++;
  return round(correct / pairs.length, 4);
}

/** Brier and ECE pooled across categories, each pair scored by its own model. */
function pooledCalibrationMetrics(
  pairs: readonly PriorPair[],
  weightsByCategory: Record<string, number[]>,
  calibrationByCategory: Record<string, Calibration>,
  bins = 10,
): { brier: number; ece: number; bins: number } {
  const scored: number[] = [];
  for (const pair of pairs) {
    const weights = weightsByCategory[pair.category];
    const calibration = calibrationByCategory[pair.category];
    if (!weights || !calibration) continue;
    scored.push(probabilityOf(weights, calibration, pair));
  }
  if (scored.length === 0) return { brier: 0, ece: 0, bins };

  const sums = Array.from({ length: bins }, () => ({ count: 0, probability: 0 }));
  let brier = 0;
  for (const probability of scored) {
    brier += (probability - 1) ** 2;
    const index = Math.min(bins - 1, Math.floor(probability * bins));
    const bin = sums[index]!;
    bin.count++;
    bin.probability += probability;
  }

  let ece = 0;
  for (const bin of sums) {
    if (bin.count === 0) continue;
    ece += (bin.count / scored.length) * Math.abs(bin.probability / bin.count - 1);
  }

  return { brier: round(brier / scored.length, 4), ece: round(ece, 4), bins };
}

interface SplitResult {
  weights: number[];
  calibration: Calibration;
  trainPairs: number;
  heldOutPairs: number;
  accuracy: number;
}

function evaluateSplit(
  pairs: readonly PriorPair[],
  flag: (pair: PriorPair) => boolean,
  params: TrainParams,
  maskNgrams: boolean,
): SplitResult {
  const train = pairs.filter((pair) => !flag(pair));
  const heldOut = pairs.filter(flag);
  const weights = trainWeights(train, params, maskNgrams);
  const calibration = fitCalibration(weights, train);
  return {
    weights,
    calibration,
    trainPairs: train.length,
    heldOutPairs: heldOut.length,
    accuracy: accuracy(weights, calibration, heldOut),
  };
}

export function trainPrior(input: TrainInput): PriorArtifact {
  const pairs = [...input.pairs].sort(
    (a, b) =>
      a.category.localeCompare(b.category) ||
      a.promptId.localeCompare(b.promptId) ||
      a.betterId.localeCompare(b.betterId) ||
      a.worseId.localeCompare(b.worseId),
  );

  const byCategory = new Map<Category, PriorPair[]>();
  for (const pair of pairs) {
    const bucket = byCategory.get(pair.category) ?? [];
    bucket.push(pair);
    byCategory.set(pair.category, bucket);
  }

  const categories = CATEGORIES.filter((category) => (byCategory.get(category)?.length ?? 0) > 0);
  const flagFor = (key: "model-out" | "family-out" | "cluster-out") => (pair: PriorPair) =>
    key === "model-out" ? pair.modelHoldout : key === "family-out" ? pair.familyHoldout : pair.clusterHoldout;

  // Ablation first: train with and without the hashed n-gram block on the same
  // model-out split, then ship only the variant that earned its place.
  let withNgrams = 0;
  let withoutNgrams = 0;
  let ablationPairs = 0;
  for (const category of categories) {
    const categoryPairs = byCategory.get(category) ?? [];
    const heldOut = categoryPairs.filter((pair) => pair.modelHoldout);
    if (heldOut.length === 0) continue;
    const train = categoryPairs.filter((pair) => !pair.modelHoldout);
    const plain = trainWeights(train, DEFAULT_PARAMS, false);
    const plainCalibration = fitCalibration(plain, train);
    const masked = trainWeights(train, DEFAULT_PARAMS, true);
    const maskedCalibration = fitCalibration(masked, train);
    withNgrams += accuracy(plain, plainCalibration, heldOut) * heldOut.length;
    withoutNgrams += accuracy(masked, maskedCalibration, heldOut) * heldOut.length;
    ablationPairs += heldOut.length;
  }
  const ngramHelped = ablationPairs > 0 && withNgrams > withoutNgrams;
  const maskNgrams = !ngramHelped;

  const weights: Record<string, number[]> = {};
  const bias: Record<string, number> = {};
  const calibration: Record<string, Calibration> = {};
  const bySplit: Record<string, { pairs: number; accuracy: number }> = {};
  const splitHeldOut: Record<string, number> = { "model-out": 0, "family-out": 0, "cluster-out": 0 };
  const splitResults: Record<string, SplitResult[]> = { "model-out": [], "family-out": [], "cluster-out": [] };
  const modelOutWeights: Record<string, number[]> = {};
  const modelOutCalibration: Record<string, Calibration> = {};
  const perCategory: Record<string, { pairs: number; trainPairs: number; heldOutPairs: number; accuracy: number }> = {};

  for (const category of categories) {
    const categoryPairs = byCategory.get(category) ?? [];

    const finalWeights = trainWeights(categoryPairs, DEFAULT_PARAMS, maskNgrams);
    weights[category] = finalWeights;
    bias[category] = finalWeights[0] ?? 0;
    calibration[category] = fitCalibration(finalWeights, categoryPairs);

    for (const key of ["model-out", "family-out", "cluster-out"] as const) {
      const result = evaluateSplit(categoryPairs, flagFor(key), DEFAULT_PARAMS, maskNgrams);
      splitResults[key]!.push(result);
      splitHeldOut[key] = (splitHeldOut[key] ?? 0) + result.heldOutPairs;
      if (key === "model-out") {
        modelOutWeights[category] = result.weights;
        modelOutCalibration[category] = result.calibration;
        perCategory[category] = {
          pairs: categoryPairs.length,
          trainPairs: result.trainPairs,
          heldOutPairs: result.heldOutPairs,
          accuracy: result.accuracy,
        };
      }
    }
  }

  for (const key of ["model-out", "family-out", "cluster-out"] as const) {
    const results = splitResults[key]!;
    const totalPairs = results.reduce((sum, result) => sum + result.heldOutPairs, 0);
    const weighted = results.reduce((sum, result) => sum + result.accuracy * result.heldOutPairs, 0);
    bySplit[key] = { pairs: totalPairs, accuracy: totalPairs > 0 ? round(weighted / totalPairs, 4) : 0 };
  }

  // Label-class metrics are measured on the model-out held-out set with the
  // model-out weights, so they are not training accuracy.
  const evalPairsAll = pairs.filter((pair) => pair.modelHoldout);
  const byLabelClass: Record<string, { pairs: number; accuracy: number }> = {};
  for (const labelClass of ["measured", "weak-affinity"] as PriorLabelClass[]) {
    const classPairs = evalPairsAll.filter((pair) => pair.labelClass === labelClass);
    let correct = 0;
    for (const pair of classPairs) {
      const categoryWeights = modelOutWeights[pair.category];
      const categoryCalibration = modelOutCalibration[pair.category];
      if (!categoryWeights || !categoryCalibration) continue;
      if (probabilityOf(categoryWeights, categoryCalibration, pair) > 0.5) correct++;
    }
    byLabelClass[labelClass] = {
      pairs: classPairs.length,
      accuracy: classPairs.length > 0 ? round(correct / classPairs.length, 4) : 0,
    };
  }

  const calibrationMetrics = pooledCalibrationMetrics(evalPairsAll, modelOutWeights, modelOutCalibration);

  const meanRegretValue = (() => {
    let regret = 0;
    let count = 0;
    for (const category of categories) {
      const categoryPairs = (byCategory.get(category) ?? []).filter((pair) => pair.modelHoldout);
      const w = modelOutWeights[category];
      const c = modelOutCalibration[category];
      if (!w || !c) continue;
      for (const pair of categoryPairs) {
        count++;
        if (probabilityOf(w, c, pair) < 0.5) regret += pair.gap;
      }
    }
    return count > 0 ? round(regret / count, 4) : 0;
  })();

  const omittedCategories = CATEGORIES.filter((category) => !categories.includes(category));

  const payload = {
    version: "router-prior.v1" as const,
    trainedAt: input.trainedAt,
    featureVersion: "prior-features-v1" as const,
    featureNames: [...PRIOR_FEATURE_NAMES],
    categories,
    model: { kind: "logistic" as const, weights, bias },
    calibration,
    ood: { ...DEFAULT_OOD },
    metrics: {
      pairs: pairs.length,
      pairwiseAccuracy: bySplit["model-out"]?.accuracy ?? 0,
      bySplit,
      byCategory: perCategory,
      byLabelClass,
      calibration: calibrationMetrics,
      ngramAblation: {
        withNgrams: ablationPairs > 0 ? round(withNgrams / ablationPairs, 4) : 0,
        withoutNgrams: ablationPairs > 0 ? round(withoutNgrams / ablationPairs, 4) : 0,
      },
      meanRegret: meanRegretValue,
    },
    manifest: {
      datasets: input.datasets,
      labelCounts: input.labelCounts,
      splits: {
        "model-out": {
          heldOutPairs: splitHeldOut["model-out"] ?? 0,
          description: "Pairs whose two models both hash to fold 0 (hash(model id) % 5 == 0).",
        },
        "family-out": {
          heldOutPairs: splitHeldOut["family-out"] ?? 0,
          description: "Pairs whose two models both belong to a held-out family, so a sibling cannot leak.",
        },
        "cluster-out": {
          heldOutPairs: splitHeldOut["cluster-out"] ?? 0,
          description: "Pairs from prompt clusters with sketch id 0, so a near-duplicate prompt cannot leak.",
        },
      },
      omittedCategories,
      notes: [
        "Labels are the documented evidence-based utility, not observed user preference and not benchmark outcomes.",
        "Split accuracy measures how well the prior reproduces that documented utility from the same feature set; it is not an independent test of model quality. The ship gate compares the prior with the rules policy on held-out data.",
        "Measured labels (A/B) and weak-affinity labels (C tier/family priors) are reported separately and never merged in the headline.",
        "No Hugging Face preference pairs and no local benchmark results are present; both label classes are empty in this build.",
        "Quality weights are bounded to be non-negative and price weights to be non-positive, so a thin category cannot fit an inverted signal.",
        "Hashed n-grams are folded from 4096 buckets into 12 dimensions; the ablation above shows whether they help.",
        ngramHelped
          ? "The n-gram block stayed in the model because it improved held-out pairwise accuracy."
          : "The n-gram block was zeroed for shipping because the ablation showed no held-out gain; only handcrafted query features are weighted.",
        "Prompt text is never stored: features are numbers and cluster ids only.",
        ...(input.notes ?? []),
      ],
    },
  };

  return buildPriorArtifact(payload);
}
