import { createRng, hashString } from "../../server/core/rng";
import { sha256 } from "../data/curation";

type FitProtocol = { labelClass: "objective" | "judge-score"; protocol: string };
type FitPrompt = {
  promptHash: string;
  cluster: string;
  split: string;
  text: string;
  references: readonly { dataset: string; use: string }[];
};
type FitOutcome = {
  promptHash: string;
  dataset: string;
  modelId: string;
  score: number;
  labelClass: FitProtocol["labelClass"] | "weak-affinity";
  protocol: string;
};
type ModelFeatures = {
  id: string;
  family?: string;
  sizeClass?: string;
  contextLength?: number;
  openWeights?: boolean;
  modalities?: { input: readonly string[]; output: readonly string[] };
};
type FitInput = {
  prompts: readonly FitPrompt[];
  outcomes: readonly FitOutcome[];
  sources: readonly { dataset: string; status: string; license?: string | null }[];
  modelFeatures: readonly ModelFeatures[];
  fitProtocol?: FitProtocol;
  heldOutFamilies?: ReadonlySet<string>;
};
type Query = { text: string; promptHash?: string; cluster?: string };
type Pick = { modelId: string; reason: null } | { modelId: null; reason: string };
type Predictions = { popularity: Pick; matrixFactorization: Pick; knn: Pick };
type Features<K> = ReadonlyMap<K, number>;
type LatentTable<K> = Map<K, Float64Array>;
type TrainRow = { id: string; cluster: string; features: Features<number>; scores: Map<string, number> };

const FEATURE_BINS = 4096;
const LATENT_DIMENSIONS = 8;
const FIT_EPOCHS = 35;
const FIT_SEED = 0x8a06e3;
const MIN_SIMILARITY = 0.15;
const MAX_NEIGHBOURS = 8;

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function unavailable(reason: string): Predictions {
  const pick = { modelId: null, reason } as const;
  return { popularity: pick, matrixFactorization: pick, knn: pick };
}

function pickBest(ids: readonly string[], score: (id: string) => number | undefined, reason: string): Pick {
  let best: string | null = null;
  let bestScore = -Infinity;
  for (const id of ids) {
    const value = score(id);
    if (value === undefined || !Number.isFinite(value) || value <= bestScore) continue;
    best = id;
    bestScore = value;
  }
  return best === null ? { modelId: null, reason } : { modelId: best, reason: null };
}

function unitVector<K>(values: Map<K, number>): Features<K> {
  let lengthSquared = 0;
  for (const value of values.values()) lengthSquared += value ** 2;
  const length = Math.sqrt(lengthSquared);
  for (const [key, value] of values) {
    if (value === 0) values.delete(key);
    else values.set(key, value / length);
  }
  return values;
}

/** Feature hashing keeps raw text and the token vocabulary out of the fitted predictor. */
function promptFeatures(text: string): Features<number> {
  const bounded = text.length <= 4096 ? text : `${text.slice(0, 2048)}\n${text.slice(-2048)}`;
  const normalized = bounded.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
  const terms = new Map<string, number>();
  const addTerm = (term: string, weight: number) => terms.set(term, (terms.get(term) ?? 0) + weight);
  const words = normalized.match(/[\p{L}\p{M}\p{N}_]+/gu) ?? [];
  for (const [index, word] of words.entries()) {
    addTerm(`word:${word}`, 1);
    if (index > 0) addTerm(`bigram:${words[index - 1]} ${word}`, 0.75);
  }
  const chars = [...normalized];
  for (let i = 2; i < chars.length; i++) addTerm(`chars:${chars[i - 2]}${chars[i - 1]}${chars[i]}`, 0.3);
  if (/```/u.test(bounded)) addTerm("feature:fence", 0.6);
  if (/[\[{]\s*"[^"\n]+"\s*:/u.test(bounded)) addTerm("feature:json", 0.6);
  const hashed = new Map<number, number>();
  for (const [term, weight] of terms) {
    const hash = Number.parseInt(hashString(term), 16);
    const index = hash % FEATURE_BINS;
    const sign = hash >= 0x80000000 ? -1 : 1;
    hashed.set(index, (hashed.get(index) ?? 0) + sign * Math.log1p(weight));
  }
  return unitVector(hashed);
}

function modelFeatures(model: ModelFeatures): Features<string> {
  // No price, latency, self-description, catalog affinity, or judged test scores.
  const values = new Map<string, number>([["intercept", 0.6], [`id:${model.id}`, 1]]);
  if (model.family) values.set(`family:${model.family.toLowerCase()}`, 0.7);
  if (model.sizeClass) values.set(`size:${model.sizeClass}`, 0.6);
  if (model.contextLength !== undefined && model.contextLength > 0 && Number.isFinite(model.contextLength)) {
    values.set(`context:${Math.floor(Math.log2(model.contextLength) / 2)}`, 0.4);
  }
  if (model.openWeights !== undefined) values.set(`open:${model.openWeights}`, 0.4);
  for (const kind of [...(model.modalities?.input ?? [])].sort(compareIds)) values.set(`input:${kind}`, 0.4);
  for (const kind of [...(model.modalities?.output ?? [])].sort(compareIds)) values.set(`output:${kind}`, 0.4);
  return unitVector(values);
}

function project<K>(features: Features<K>, table: LatentTable<K>): Float64Array {
  const output = new Float64Array(LATENT_DIMENSIONS);
  for (const [key, weight] of features) {
    const factor = table.get(key);
    if (!factor) continue;
    for (let i = 0; i < output.length; i++) output[i] += weight * factor[i];
  }
  return output;
}

function dot(left: Float64Array, right: Float64Array): number {
  return left.reduce((sum, value, index) => sum + value * right[index], 0);
}

/** Low-rank model y(q,m) ≈ mean + (U q) · (V m) over observed cells only. */
function fitFactorization(rows: readonly TrainRow[], models: ReadonlyMap<string, Features<string>>) {
  const rng = createRng(FIT_SEED);
  const queryFactors: LatentTable<number> = new Map();
  const modelFactors: LatentTable<string> = new Map();
  const init = <K>(features: Features<K>, table: LatentTable<K>) => {
    for (const key of features.keys()) {
      if (!table.has(key)) table.set(key, Float64Array.from({ length: LATENT_DIMENSIONS }, () => (rng.next() - 0.5) * 0.5));
    }
  };
  const cells = rows.flatMap((row) => [...row.scores].map(([modelId, score]) => ({
    query: row.features, model: models.get(modelId)!, score,
  })));
  for (const { query, model } of cells) {
    init(query, queryFactors);
    init(model, modelFactors);
  }
  const mean = cells.reduce((sum, cell) => sum + cell.score, 0) / cells.length;
  const update = <K>(features: Features<K>, table: LatentTable<K>, other: Float64Array, error: number, rate: number) => {
    for (const [key, weight] of features) {
      const factor = table.get(key)!;
      for (let i = 0; i < factor.length; i++) factor[i] += rate * (error * weight * other[i] - 0.005 * factor[i]);
    }
  };
  for (let epoch = 0; epoch < FIT_EPOCHS; epoch++) {
    const rate = 0.09 / (1 + epoch / 30);
    for (const { query, model, score } of rng.shuffle(cells)) {
      const left = project(query, queryFactors);
      const right = project(model, modelFactors);
      const error = score - mean - dot(left, right);
      update(query, queryFactors, right, error, rate);
      update(model, modelFactors, left, error, rate);
    }
  }
  // For unobserved IDs, require at least one learned catalog feature beyond the global intercept.
  const modelsProjected = new Map<string, Float64Array>();
  for (const [id, features] of models) {
    if ([...features.keys()].some((key) => key !== "intercept" && modelFactors.has(key))) {
      modelsProjected.set(id, project(features, modelFactors));
    }
  }
  return (query: Features<number>, ids: readonly string[]): Pick => {
    if (![...query.keys()].some((key) => queryFactors.has(key))) {
      return { modelId: null, reason: "No learned prompt features for factorization." };
    }
    const left = project(query, queryFactors);
    return pickBest(ids, (id) => {
      const right = modelsProjected.get(id);
      return right && mean + dot(left, right);
    }, "No candidate has fitted model features for factorization.");
  };
}

function neighbourScores(query: Features<number>, rows: readonly TrainRow[], ids: readonly string[]) {
  const candidateIds = new Set(ids);
  const closest = rows.map((row) => {
    let cosine = 0;
    for (const [key, weight] of query) cosine += weight * (row.features.get(key) ?? 0);
    return { row, cosine };
  }).filter(({ cosine }) => cosine >= MIN_SIMILARITY)
    .sort((a, b) => b.cosine - a.cosine || compareIds(a.row.id, b.row.id));
  const scores = new Map<string, { sum: number; weight: number; clusters: Set<string> }>();
  for (const { row, cosine } of closest) {
    for (const [id, score] of row.scores) {
      if (!candidateIds.has(id)) continue;
      const prior = scores.get(id) ?? { sum: 0, weight: 0, clusters: new Set<string>() };
      if (prior.clusters.size >= MAX_NEIGHBOURS || prior.clusters.has(row.cluster)) continue;
      prior.clusters.add(row.cluster);
      prior.weight += cosine;
      prior.sum += cosine * score;
      scores.set(id, prior);
    }
  }
  return new Map([...scores].map(([id, { sum, weight }]) => [id, sum / weight]));
}

/** A baseline fit from reviewed sources and the frozen train split; never from evaluation rows. */
export function fitEmpiricalBaselines(input: FitInput) {
  const blockedDatasets = new Set(input.sources.filter((source) => source.status !== "training" || !source.license?.trim())
    .map((source) => source.dataset));
  const approvedDatasets = new Set(input.sources.filter((source) => !blockedDatasets.has(source.dataset)).map((source) => source.dataset));
  const heldOutClusters = new Set(input.prompts.filter((prompt) => prompt.split !== "train" ||
    prompt.references.some((ref) => ref.use !== "training" || !approvedDatasets.has(ref.dataset)))
    .map((prompt) => prompt.cluster));
  const fitPrompts = new Map(input.prompts.filter((prompt) => !heldOutClusters.has(prompt.cluster))
    .map((prompt) => [prompt.promptHash, prompt]));
  const models = new Map(input.modelFeatures.map((model) => [model.id, modelFeatures(model)]));
  const heldOutFamilies = new Set([...(input.heldOutFamilies ?? [])].map((family) => family.toLowerCase()));
  const heldOutModels = new Set(input.modelFeatures.filter((model) => model.family && heldOutFamilies.has(model.family.toLowerCase()))
    .map((model) => model.id));
  const eligible = input.outcomes.filter((item) => approvedDatasets.has(item.dataset) && models.has(item.modelId) &&
    !heldOutModels.has(item.modelId) && Number.isFinite(item.score) && item.score >= 0 && item.score <= 1 &&
    fitPrompts.get(item.promptHash)?.references.some((ref) => ref.dataset === item.dataset && ref.use === "training"));
  const objectiveProtocols = [...new Set(eligible.filter((item) => item.labelClass === "objective").map((item) => item.protocol))];
  const fitProtocol: FitProtocol | null = input.fitProtocol ?? (objectiveProtocols.length === 1
    ? { labelClass: "objective", protocol: objectiveProtocols[0] } : null);
  const distinctCells = new Map<string, FitOutcome | null>();
  for (const item of eligible) {
    if (item.labelClass !== fitProtocol?.labelClass || item.protocol !== fitProtocol.protocol) continue;
    const key = JSON.stringify([item.promptHash, item.modelId]);
    const prior = distinctCells.get(key);
    if (prior === null || (prior && prior.score !== item.score)) distinctCells.set(key, null);
    else distinctCells.set(key, item);
  }
  const rows = new Map<string, TrainRow>();
  const counts = new Map<string, number>();
  let trainingOutcomes = 0;
  for (const [, item] of [...distinctCells].sort(([a], [b]) => compareIds(a, b))) {
    if (!item) continue;
    const prompt = fitPrompts.get(item.promptHash)!;
    const row = rows.get(item.promptHash) ?? {
      id: item.promptHash, cluster: prompt.cluster, features: promptFeatures(prompt.text), scores: new Map<string, number>(),
    };
    row.scores.set(item.modelId, item.score);
    rows.set(item.promptHash, row);
    counts.set(item.modelId, (counts.get(item.modelId) ?? 0) + 1);
    trainingOutcomes++;
  }
  const trainRows = [...rows.values()];
  const trainClusters = new Set(trainRows.map((row) => row.cluster));
  const unavailableReason = trainingOutcomes > 0 ? null : objectiveProtocols.length > 1 && !input.fitProtocol
    ? "Multiple approved objective scoring protocols; select a comparable fit protocol."
    : "No distinct, comparable outcomes from approved train data.";
  const factorization = trainClusters.size >= 2 && counts.size >= 2 ? fitFactorization(trainRows, models) : null;
  return {
    trainingPrompts: rows.size,
    trainingModels: counts.size,
    trainingOutcomes,
    fitProtocol: trainingOutcomes ? fitProtocol : null,
    unavailableReason,
    predict(query: Query, candidateIds: readonly string[]): Predictions {
      if (unavailableReason) return unavailable(unavailableReason);
      const contentHash = sha256(query.text.normalize("NFC").replace(/\r\n/g, "\n"));
      if (rows.has(contentHash) || (query.promptHash && rows.has(query.promptHash)) ||
        (query.cluster && trainClusters.has(query.cluster))) {
        return unavailable("This prompt or its cluster was used for fitting.");
      }
      const ids = [...new Set(candidateIds)].sort(compareIds);
      const popularity = pickBest(ids, (id) => counts.get(id), "No candidate has an approved train outcome.");
      const queryFeatures = promptFeatures(query.text);
      const knn = neighbourScores(queryFeatures, trainRows, ids);
      return {
        popularity,
        matrixFactorization: factorization?.(queryFeatures, ids) ?? {
          modelId: null, reason: "Factorization needs fit outcomes across at least two models and two prompt clusters.",
        },
        knn: pickBest(ids, (id) => knn.get(id), "No comparable candidate outcomes among similar approved train prompts."),
      };
    },
  };
}
