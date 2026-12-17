import { createRng, type Rng } from "../../server/core/rng";
import { centerModelResiduals, type DenseWeights, type TowerHeadWeights } from "./head";
import { towerLosses } from "./losses";

export interface PilotObservation {
  promptId: string;
  modelId: string;
  query: readonly number[];
  model: readonly number[];
  target: number;
}

export interface PilotFitOptions {
  seed: number;
  epochs: number;
  latentWidth: number;
  batchPrompts: number;
  learningRate: number;
  pointwiseWeight: number;
  pairwiseWeight: number;
}

interface Objectives {
  pointwise: number;
  pairwise: number | null;
  combined: number;
}

export interface PilotCheckpoint {
  weights: TowerHeadWeights;
  /** Centered over the observed training candidates. */
  residuals: Readonly<Record<string, readonly number[]>>;
  config: PilotFitOptions;
  audit: {
    prompts: number;
    models: number;
    observations: number;
    comparablePairs: number;
    initial: Objectives;
    final: Objectives;
  };
}

const DEFAULT_OPTIONS: PilotFitOptions = {
  seed: 20261129, epochs: 60, latentWidth: 12, batchPrompts: 8, learningRate: 0.01,
  pointwiseWeight: 0.35, pairwiseWeight: 1,
};

interface Param {
  values: number[];
  gradient: Float64Array;
  mean: Float64Array;
  variance: Float64Array;
}

type Dense = { kernel: Param[]; bias: Param };
type Observation = { modelIndex: number; target: number };
type Pair = { better: number; worse: number };
type Group = { query: readonly number[]; observations: Observation[]; pairs: Pair[] };
type Model = { id: string; features: readonly number[] };

function validateOptions(options: PilotFitOptions): void {
  const { seed, epochs, latentWidth, batchPrompts, learningRate, pointwiseWeight, pairwiseWeight } = options;
  if (!Number.isSafeInteger(seed) || ![epochs, latentWidth, batchPrompts].every((value) => Number.isSafeInteger(value) && value > 0)) {
    throw new RangeError("Pilot seed and training dimensions must be valid integers.");
  }
  if (!Number.isFinite(learningRate) || learningRate <= 0 ||
      ![pointwiseWeight, pairwiseWeight].every((value) => Number.isFinite(value) && value >= 0) ||
      pointwiseWeight + pairwiseWeight === 0) {
    throw new RangeError("Pilot objective weights and learning rate must be valid.");
  }
}

function sameVector(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function collect(observations: readonly PilotObservation[]) {
  const queryWidth = observations[0]?.query.length;
  const modelWidth = observations[0]?.model.length;
  if (!queryWidth || !modelWidth) throw new RangeError("Pilot training requires nonempty observations and feature vectors.");

  const modelFeatures = new Map<string, readonly number[]>();
  const prompts = new Map<string, { query: readonly number[]; targets: Map<string, number> }>();
  for (const { promptId, modelId, query, model, target } of observations) {
    if (!promptId.trim() || !modelId.trim() || query.length !== queryWidth || model.length !== modelWidth ||
        !query.every(Number.isFinite) || !model.every(Number.isFinite) || !Number.isFinite(target) || target < 0 || target > 1) {
      throw new RangeError("Invalid observed pilot label or feature vector.");
    }
    const existing = modelFeatures.get(modelId);
    if (existing && !sameVector(existing, model)) throw new Error("Pilot model features vary for one model ID.");
    modelFeatures.set(modelId, model);
    const group = prompts.get(promptId) ?? { query, targets: new Map<string, number>() };
    if (!sameVector(group.query, query)) throw new Error("Pilot query features vary for one prompt ID.");
    if (group.targets.has(modelId)) throw new Error("Duplicate observed pilot score for one prompt and model.");
    group.targets.set(modelId, target);
    prompts.set(promptId, group);
  }

  const models: Model[] = [...modelFeatures.keys()].sort().map((id) => ({ id, features: modelFeatures.get(id)! }));
  const modelIndices = new Map(models.map(({ id }, index) => [id, index]));
  const groups: Group[] = [...prompts.keys()].sort().map((id) => {
    const { query, targets } = prompts.get(id)!;
    const observed = [...targets.keys()].sort().map((modelId) => ({ modelIndex: modelIndices.get(modelId)!, target: targets.get(modelId)! }));
    const pairs: Pair[] = [];
    for (let left = 0; left < observed.length; left++) {
      for (let right = left + 1; right < observed.length; right++) {
        const difference = observed[left]!.target - observed[right]!.target;
        if (difference === 0) continue;
        pairs.push(difference > 0 ? { better: left, worse: right } : { better: right, worse: left });
      }
    }
    return { query, observations: observed, pairs };
  });
  return { groups, models, queryWidth, modelWidth };
}

function param(values: number[]): Param {
  const length = values.length;
  return { values, gradient: new Float64Array(length), mean: new Float64Array(length), variance: new Float64Array(length) };
}

function dense(inputWidth: number, latentWidth: number, rng: Rng): Dense {
  const scale = Math.sqrt(6 / (inputWidth + latentWidth));
  return {
    kernel: Array.from({ length: inputWidth }, () => param(
      Array.from({ length: latentWidth }, () => (2 * rng.next() - 1) * scale),
    )),
    bias: param(Array<number>(latentWidth).fill(0.1)),
  };
}

function denseWeights({ kernel, bias }: Dense): DenseWeights {
  return { kernel: kernel.map(({ values }) => values), bias: bias.values };
}

function relu(input: readonly number[], dense: Dense): number[] {
  const hidden = [...dense.bias.values];
  for (const [row, value] of input.entries()) {
    const weights = dense.kernel[row]!.values;
    for (let unit = 0; unit < hidden.length; unit++) hidden[unit] = hidden[unit]! + value * weights[unit]!;
  }
  return hidden.map((value) => Math.max(0, value));
}

function backpropagate(input: readonly number[], hidden: readonly number[], derivative: readonly number[], dense: Dense): void {
  for (let unit = 0; unit < hidden.length; unit++) {
    if (hidden[unit]! <= 0) continue;
    const grad = derivative[unit]!;
    dense.bias.gradient[unit] = dense.bias.gradient[unit]! + grad;
    for (const [row, value] of input.entries()) {
      const { gradient } = dense.kernel[row]!;
      gradient[unit] = gradient[unit]! + value * grad;
    }
  }
}

function sigmoid(logit: number): number {
  // Using a branch avoids overflow without clipping valid gradients.
  return logit >= 0 ? 1 / (1 + Math.exp(-logit)) : Math.exp(logit) / (1 + Math.exp(logit));
}

function groupLogits(
  group: Group, query: readonly number[], model: readonly (readonly number[])[], centered: readonly (readonly number[])[],
) {
  return group.observations.map(({ modelIndex }) => query.reduce((score, value, unit) =>
    score + value * (model[modelIndex]![unit]! + centered[modelIndex]![unit]!), 0));
}

function applyAdam(parameters: readonly Param[], count: number, step: number, rate: number): void {
  const firstCorrection = 1 - 0.9 ** step;
  const secondCorrection = 1 - 0.999 ** step;
  for (const { values, mean, variance, gradient } of parameters) {
    for (let index = 0; index < values.length; index++) {
      const value = gradient[index]! / count;
      mean[index] = 0.9 * mean[index]! + 0.1 * value;
      variance[index] = 0.999 * variance[index]! + 0.001 * value * value;
      values[index] = values[index]! - rate * (mean[index]! / firstCorrection) / (Math.sqrt(variance[index]! / secondCorrection) + 1e-8);
      gradient[index] = 0;
    }
  }
}

function centeredGradients(residual: readonly Param[], width: number): void {
  for (let unit = 0; unit < width; unit++) {
    const mean = residual.reduce((sum, parameter) => sum + parameter.gradient[unit]!, 0) / residual.length;
    for (const { gradient } of residual) gradient[unit] = gradient[unit]! - mean;
  }
}

export function fitPilotTower(observations: readonly PilotObservation[], options: Partial<PilotFitOptions> = {}): PilotCheckpoint {
  const config = { ...DEFAULT_OPTIONS, ...options };
  validateOptions(config);
  const { groups, models, queryWidth, modelWidth } = collect(observations);
  const pairedGroups = groups.filter(({ pairs }) => pairs.length > 0).length;
  if (config.pairwiseWeight > 0 && pairedGroups === 0) throw new Error("Pilot training requires observed within-prompt ranking pairs.");
  const pairGroupWeight = pairedGroups ? config.pairwiseWeight * groups.length / pairedGroups : 0;
  const rng = createRng(config.seed);
  const query = dense(queryWidth, config.latentWidth, rng);
  const model = dense(modelWidth, config.latentWidth, rng);
  const residual = models.map(() => param(Array<number>(config.latentWidth).fill(0)));
  const parameters = [...query.kernel, query.bias, ...model.kernel, model.bias, ...residual];
  const center = () => centerModelResiduals(residual.map(({ values }) => values));
  const modelHidden = () => models.map(({ features }) => relu(features, model));

  function measure(): Objectives {
    const centered = center();
    const hidden = modelHidden();
    let pointwise = 0;
    let pairwise = 0;
    for (const group of groups) {
      const logits = groupLogits(group, relu(group.query, query), hidden, centered);
      const losses = towerLosses({
        pointwise: group.observations.map(({ target }, index) => ({ logit: logits[index]!, target })),
        pairwise: group.pairs.map(({ better, worse }) => ({ better: logits[better]!, worse: logits[worse]! })),
        task: [], difficulty: [], format: [],
      }, { pointwise: 1, pairwise: 1, task: 0, difficulty: 0, format: 0 });
      pointwise += losses.pointwise! / groups.length;
      pairwise += (losses.pairwise ?? 0) / Math.max(1, pairedGroups);
    }
    return {
      pointwise, pairwise: pairedGroups ? pairwise : null,
      combined: config.pointwiseWeight * pointwise + config.pairwiseWeight * pairwise,
    };
  }

  const initial = measure();
  let step = 0;
  for (let epoch = 0; epoch < config.epochs; epoch++) {
    const shuffled = rng.shuffle(groups);
    for (let start = 0; start < shuffled.length; start += config.batchPrompts) {
      const batch = shuffled.slice(start, start + config.batchPrompts);
      const hidden = modelHidden();
      const centered = center();
      for (const group of batch) {
        const queryHidden = relu(group.query, query);
        const logits = groupLogits(group, queryHidden, hidden, centered);
        const scoreGradient = group.observations.map(({ target }, index) =>
          config.pointwiseWeight * (sigmoid(logits[index]!) - target) / group.observations.length);
        for (const { better, worse } of group.pairs) {
          const pairGradient = pairGroupWeight * sigmoid(logits[worse]! - logits[better]!) / group.pairs.length;
          scoreGradient[better] = scoreGradient[better]! - pairGradient;
          scoreGradient[worse] = scoreGradient[worse]! + pairGradient;
        }
        const queryGradient = Array<number>(config.latentWidth).fill(0);
        for (const [index, { modelIndex }] of group.observations.entries()) {
          const score = scoreGradient[index]!;
          const modelVector = hidden[modelIndex]!;
          const modelResidual = centered[modelIndex]!;
          const modelGradient = queryHidden.map((value, unit) => {
            queryGradient[unit] = queryGradient[unit]! + score * (modelVector[unit]! + modelResidual[unit]!);
            const gradient = residual[modelIndex]!.gradient;
            gradient[unit] = gradient[unit]! + score * value;
            return score * value;
          });
          backpropagate(models[modelIndex]!.features, modelVector, modelGradient, model);
        }
        backpropagate(group.query, queryHidden, queryGradient, query);
      }
      centeredGradients(residual, config.latentWidth);
      applyAdam(parameters, batch.length, ++step, config.learningRate);
    }
  }

  // Auxiliary heads retain the reference scorer's shape. This pilot has no auxiliary targets.
  const auxiliary = (): DenseWeights => ({
    kernel: Array.from({ length: config.latentWidth }, () => [0]),
    bias: [0],
  });
  const centered = center();
  return {
    weights: { query: denseWeights(query), model: denseWeights(model), task: auxiliary(), difficulty: auxiliary(), format: auxiliary() },
    residuals: Object.fromEntries(models.map(({ id }, index) => [id, centered[index]!])),
    config,
    audit: {
      prompts: groups.length, models: models.length, observations: observations.length,
      comparablePairs: groups.reduce((sum, { pairs }) => sum + pairs.length, 0),
      initial, final: measure(),
    },
  };
}

export function residualForModel(checkpoint: PilotCheckpoint, modelId: string): readonly number[] {
  return Object.hasOwn(checkpoint.residuals, modelId)
    ? checkpoint.residuals[modelId]!
    : Array<number>(checkpoint.config.latentWidth).fill(0);
}
