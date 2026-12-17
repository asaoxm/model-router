import { hashString } from "../../server/core/rng";
import { sha256 } from "../data/curation";
import { profileTowerRequest, REQUEST_FEATURE_NAMES } from "./features";

export interface LearnedBaselineQuery {
  id: string;
  cluster: string;
  prompt: string;
  category: string;
}

export interface LearnedBaselineRow extends LearnedBaselineQuery {
  split: "train";
  /** Missing scores are unobserved, and an explicit zero is a failed answer. */
  scores: Readonly<Record<string, number>>;
}

interface ScoreTotal {
  sum: number;
  count: number;
}

type SparseFeature = readonly [index: number, value: number];

interface CandidateFit {
  prior: number;
  categories: ReadonlyMap<string, ScoreTotal>;
  intercept: number;
  weights: Float64Array;
}

const HASH_BINS = 1_024;
const FEATURE_COUNT = HASH_BINS + REQUEST_FEATURE_NAMES.length;
const CATEGORY_PSEUDOCOUNT = 8;
const LOGISTIC_ITERATIONS = 64;
const LOGISTIC_RATE = 0.7;
const LOGISTIC_PENALTY = 0.04;

function compareId(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function normalizedText(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
}

function textFeatures(prompt: string): SparseFeature[] {
  const profile = profileTowerRequest({ messages: [{ role: "user", content: prompt }] });
  const terms = new Map<string, number>();
  const add = (term: string, weight: number) => terms.set(term, (terms.get(term) ?? 0) + weight);
  for (const window of [profile.headText, profile.tailText]) {
    const text = normalizedText(window);
    const words = text.match(/[\p{L}\p{M}\p{N}_]+/gu) ?? [];
    for (const [index, word] of words.entries()) {
      add(`word:${word}`, 1);
      if (index > 0) add(`bigram:${words[index - 1]} ${word}`, 0.7);
    }
    const chars = [...text];
    for (let index = 2; index < chars.length; index++) {
      add(`char:${chars[index - 2]}${chars[index - 1]}${chars[index]}`, 0.25);
    }
  }
  const bins = new Map<number, number>();
  for (const [term, count] of terms) {
    const hash = Number.parseInt(hashString(term), 16);
    const bin = hash % HASH_BINS;
    const sign = hash < 0x8000_0000 ? 1 : -1;
    bins.set(bin, (bins.get(bin) ?? 0) + sign * Math.log1p(count));
  }
  const norm = Math.hypot(...bins.values());
  const features: SparseFeature[] = [];
  for (const [bin, value] of bins) {
    if (value !== 0) features.push([bin, value / norm]);
  }
  for (const [index, value] of profile.features.entries()) {
    if (value !== 0) features.push([HASH_BINS + index, 0.35 * value]);
  }
  return features;
}

function linearScore(intercept: number, weights: Float64Array, features: readonly SparseFeature[]): number {
  let score = intercept;
  for (const [index, value] of features) score += weights[index]! * value;
  return score;
}

function sigmoid(logit: number): number {
  return 1 / (1 + Math.exp(-logit));
}

function fitCandidate(observations: readonly { category: string; features: readonly SparseFeature[]; score: number }[]): CandidateFit {
  const categories = new Map<string, ScoreTotal>();
  let sum = 0;
  for (const { category, score } of observations) {
    const total = categories.get(category) ?? { sum: 0, count: 0 };
    total.sum += score;
    total.count++;
    categories.set(category, total);
    sum += score;
  }
  const prior = (sum + 0.5) / (observations.length + 1);
  const interceptPrior = Math.log(prior / (1 - prior));
  let intercept = interceptPrior;
  const weights = new Float64Array(FEATURE_COUNT);
  const gradient = new Float64Array(FEATURE_COUNT);
  for (let epoch = 0; epoch < LOGISTIC_ITERATIONS; epoch++) {
    let interceptGradient = 0;
    gradient.fill(0);
    for (const { features, score } of observations) {
      const error = sigmoid(linearScore(intercept, weights, features)) - score;
      interceptGradient += error;
      for (const [index, value] of features) gradient[index] += error * value;
    }
    const rate = LOGISTIC_RATE / (1 + epoch / LOGISTIC_ITERATIONS);
    intercept -= rate * (interceptGradient / observations.length + LOGISTIC_PENALTY * (intercept - interceptPrior));
    for (let index = 0; index < weights.length; index++) {
      weights[index] -= rate * (gradient[index]! / observations.length + LOGISTIC_PENALTY * weights[index]!);
    }
  }
  return { prior, categories, intercept, weights };
}

/** Fits three comparisons on one frozen, comparable training protocol. */
export function fitLearnedBaselines(rows: readonly LearnedBaselineRow[]) {
  if (rows.length === 0) throw new RangeError("Offline baselines need scored training prompts.");
  const trainIds = new Set<string>();
  const trainClusters = new Set<string>();
  const trainContent = new Set<string>();
  const fitData = new Map<string, { category: string; features: SparseFeature[]; score: number }[]>();
  for (const row of [...rows].sort((a, b) => compareId(a.id, b.id))) {
    if (row.split !== "train") throw new Error("Offline baselines may only fit train rows.");
    if (!row.id.trim() || !row.cluster.trim() || !row.category.trim() || !row.prompt.trim()) {
      throw new Error("Training rows need an ID, cluster, category, and prompt.");
    }
    const content = sha256(normalizedText(row.prompt));
    if (trainIds.has(row.id) || trainContent.has(content)) throw new Error("Duplicate prompt in offline training data.");
    trainIds.add(row.id);
    trainClusters.add(row.cluster);
    trainContent.add(content);
    const scores = Object.entries(row.scores);
    if (scores.length === 0) throw new Error("Training prompts need at least one observed score.");
    const features = textFeatures(row.prompt);
    for (const [id, score] of scores) {
      if (!id.trim() || !Number.isFinite(score) || score < 0 || score > 1) {
        throw new RangeError("Offline training scores must be finite values from zero to one.");
      }
      const observations = fitData.get(id) ?? [];
      observations.push({ category: row.category, features, score });
      fitData.set(id, observations);
    }
  }
  const fitted = new Map([...fitData].map(([id, observations]) => [id, fitCandidate(observations)]));
  return {
    rank(query: LearnedBaselineQuery, eligibleIds: readonly string[]) {
      if (!query.id.trim() || !query.cluster.trim() || !query.category.trim() || !query.prompt.trim()) {
        throw new Error("Evaluation queries need an ID, cluster, category, and prompt.");
      }
      if (trainIds.has(query.id) || trainClusters.has(query.cluster) || trainContent.has(sha256(normalizedText(query.prompt)))) {
        throw new Error("Evaluation prompt or its cluster appears in offline baseline training.");
      }
      const features = textFeatures(query.prompt);
      const candidates = [...new Set(eligibleIds)].flatMap((id) => {
        const model = fitted.get(id);
        if (!model) return [];
        const category = model.categories.get(query.category);
        const specialist = category ? (category.sum + CATEGORY_PSEUDOCOUNT * model.prior)
          / (category.count + CATEGORY_PSEUDOCOUNT) : model.prior;
        return [{ id, fixed: model.prior, specialist, logistic: linearScore(model.intercept, model.weights, features) }];
      });
      const rankBy = (metric: "fixed" | "specialist" | "logistic") => [...candidates]
        .sort((a, b) => b[metric] - a[metric] || compareId(a.id, b.id)).map(({ id }) => id);
      return { fixed: rankBy("fixed"), specialist: rankBy("specialist"), logistic: rankBy("logistic") };
    },
  };
}
