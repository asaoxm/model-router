/**
 * A router that describes a model by its answers, not its name. Every input is something a
 * brand-new model can supply after a short probe run, so no per-model parameter is trained.
 */
export interface ProfileModel {
  paramsB: number;
  family: string;
}

/** Everything the router may know: outcomes on training prompts, by [model][prompt]. */
export interface ProfileWorld {
  models: readonly ProfileModel[];
  outcomes: readonly (readonly number[])[];
  /** Training prompts whose outcomes form a model's profile, in the order they are probed. */
  probe: readonly number[];
}

export const PROFILE_FEATURES = ["bias", "probe pass rate", "pass rate on similar probes", "log size", "similar prompts, all known models", "similar prompts, look-alike models"] as const;

const logit = (p: number) => Math.log(p / (1 - p));
const sigmoid = (z: number) => z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z));

/** Softmax weights over training prompts for one prompt. `exclude` removes the prompt itself. */
export function similarityWeights(similarity: readonly number[], temperature: number, exclude = -1): number[] {
  const top = Math.max(...similarity.filter((_, index) => index !== exclude));
  return similarity.map((value, index) => index === exclude ? 0 : Math.exp((value - top) / temperature));
}

/** Weighted pass rate, pulled towards `prior` by two pseudo-answers. */
export function smoothedRate(outcomes: readonly number[], prompts: readonly number[], prior: number, weights?: readonly number[]): number {
  let passed = 2 * prior;
  let total = 2;
  // Weights are rescaled to sum to the number of similar prompts they effectively cover.
  let sum = 0;
  let squares = 0;
  for (const index of prompts) {
    const weight = weights?.[index] ?? 1;
    sum += weight;
    squares += weight * weight;
  }
  const scale = squares > 0 ? sum / squares : 0;
  for (const index of prompts) {
    const weight = (weights?.[index] ?? 1) * scale;
    passed += weight * outcomes[index]!;
    total += weight;
  }
  return passed / total;
}

/**
 * How much each known model resembles `model`: agreement on the probes both answered, plus
 * family and size. With no probes only the catalog facts count.
 */
export function lookAlikeWeights(world: ProfileWorld, model: number, known: readonly number[], probes: number): number[] {
  const own = world.models[model]!;
  return known.map((other) => {
    const facts = world.models[other]!;
    const catalog = 0.5 * Number(facts.family === own.family) + 0.5 * Math.exp(-Math.abs(Math.log(facts.paramsB / own.paramsB)));
    let agree = 2 * catalog;
    for (const prompt of world.probe.slice(0, probes)) agree += Number(world.outcomes[model]![prompt] === world.outcomes[other]![prompt]);
    return Math.exp(6 * agree / (2 + probes));
  });
}

export interface PromptView {
  weights: readonly number[];
  /** Per known model: pass rate on training prompts like this one, this prompt excluded. */
  local: readonly number[];
}

/** Features of one model on one prompt. Reads the model's own outcomes only on its first `probes` probes. */
export function profileFeatures(
  world: ProfileWorld, model: number, known: readonly number[], probes: number, prior: number,
  lookAlike: readonly number[], view: PromptView,
): number[] {
  const probe = world.probe.slice(0, probes);
  const own = world.outcomes[model]!;
  const overall = smoothedRate(own, probe, prior);
  let crowd = 0;
  let alike = 0;
  let total = 0;
  for (const [index, other] of known.entries()) {
    crowd += view.local[other]! / known.length;
    alike += lookAlike[index]! * view.local[other]!;
    total += lookAlike[index]!;
  }
  return [1, logit(overall), logit(smoothedRate(own, probe, overall, view.weights)), Math.log(world.models[model]!.paramsB),
    logit(crowd), logit(alike / total)];
}

export const predict = (weights: readonly number[], features: readonly number[]) =>
  sigmoid(features.reduce((sum, value, index) => sum + value * weights[index]!, 0));

/** Ridge logistic regression by Newton's method. The bias is not penalized. */
export function fitLogistic(rows: readonly (readonly number[])[], targets: readonly number[], ridge = 1): number[] {
  const width = rows[0]?.length;
  if (!width || rows.length !== targets.length) throw new RangeError("Logistic regression needs one target per nonempty row.");
  let weights = Array<number>(width).fill(0);
  for (let step = 0; step < 25; step++) {
    const system = Array.from({ length: width }, (_, i) => Array.from({ length: width + 1 }, (_, j) =>
      i === 0 ? 0 : j === i ? ridge : j === width ? -ridge * weights[i]! : 0));
    for (const [index, row] of rows.entries()) {
      const p = predict(weights, row);
      const curvature = Math.max(p * (1 - p), 1e-6);
      for (let i = 0; i < width; i++) {
        for (let j = 0; j < width; j++) system[i]![j] = system[i]![j]! + curvature * row[i]! * row[j]!;
        system[i]![width] = system[i]![width]! + (targets[index]! - p) * row[i]!;
      }
    }
    const change = solve(system);
    weights = weights.map((value, index) => value + change[index]!);
    if (Math.max(...change.map(Math.abs)) < 1e-7) break;
  }
  return weights;
}

function solve(system: number[][]): number[] {
  const size = system.length;
  for (let column = 0; column < size; column++) {
    let pivot = column;
    for (let row = column + 1; row < size; row++) if (Math.abs(system[row]![column]!) > Math.abs(system[pivot]![column]!)) pivot = row;
    [system[column], system[pivot]] = [system[pivot]!, system[column]!];
    // A feature that never varies beyond the bias leaves a near-zero pivot only without a ridge.
    const head = system[column]![column]! || 1e-12;
    for (let row = 0; row < size; row++) {
      if (row === column) continue;
      const factor = system[row]![column]! / head;
      for (let j = column; j <= size; j++) system[row]![j] = system[row]![j]! - factor * system[column]![j]!;
    }
  }
  return system.map((row, index) => row[size]! / (row[index]! || 1e-12));
}
