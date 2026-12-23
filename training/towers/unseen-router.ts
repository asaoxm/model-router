/**
 * Predicts how a model will do on a prompt when that model may never have been trained on.
 *
 * Difficulty is learned per kind of model (reasoning or not) from models that did answer the training prompts. A new model borrows its kind's difficulty and adds one
 * number of its own, its offset: guessed from catalog facts, then corrected by probe answers.
 */
import type { PanelFacts } from "./cloud-panel-facts";

export const sigmoid = (z: number) => z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z));
export const logit = (p: number) => { const q = Math.min(0.98, Math.max(0.02, p)); return Math.log(q / (1 - q)); };

export type Kind = "direct" | "reasoning";
export const kindOf = (facts: PanelFacts): Kind => facts.reasoning ? "reasoning" : "direct";

/** Bias, local or not, log output price (cloud only) and release date in years after January 2025. */
export function factInputs(facts: PanelFacts): number[] {
  const [year, month] = facts.released.split("-").map(Number) as [number, number];
  return [1, Number(facts.localB !== null), facts.localB === null ? Math.log(Math.max(facts.outputPerMTok, 0.05) / 3) : 0, year - 2025 + (month - 1) / 12];
}

/** Ridge least squares; the first column is the bias and is not penalized. */
export function ridgeFit(rows: readonly (readonly number[])[], targets: readonly number[], ridge: number): number[] {
  const width = rows[0]!.length;
  const system = Array.from({ length: width }, (_, i) => Array.from({ length: width + 1 }, (_, j) => {
    let sum = i === j && i > 0 ? ridge : 0;
    for (const [at, row] of rows.entries()) sum += row[i]! * (j === width ? targets[at]! : row[j]!);
    return sum;
  }));
  for (let c = 0; c < width; c++) {
    const head = system[c]![c]! || 1e-12;
    for (let r = 0; r < width; r++) {
      if (r === c) continue;
      const factor = system[r]![c]! / head;
      for (let j = c; j <= width; j++) system[r]![j]! -= factor * system[c]![j]!;
    }
  }
  return system.map((row, at) => row[width]! / (row[at]! || 1e-12));
}

/**
 * The offset that best explains `outcomes` given each prompt's difficulty, pulled towards
 * `prior` with strength `precision`. No outcomes returns the prior.
 */
export function fitOffset(difficulty: readonly number[], outcomes: readonly number[], prior: number, precision: number): number {
  let offset = prior;
  for (let step = 0; step < 30; step++) {
    let slope = -precision * (offset - prior);
    let curvature = precision;
    for (const [at, base] of difficulty.entries()) {
      const p = sigmoid(base + offset);
      slope += outcomes[at]! - p;
      curvature += p * (1 - p);
    }
    const change = Math.max(-2, Math.min(2, slope / Math.max(curvature, 1e-6)));
    offset += change;
    if (Math.abs(change) < 1e-9) break;
  }
  return offset;
}

/** The option with the highest `chance * valueUsd - costUsd`; ties go to the cheaper, then the earlier. */
export function chooseByValue(options: readonly { chance: number; costUsd: number }[], valueUsd: number): number {
  let best = 0;
  const worth = (at: number) => options[at]!.chance * valueUsd - options[at]!.costUsd;
  for (let at = 1; at < options.length; at++) {
    const gain = worth(at) - worth(best);
    if (gain > 1e-15 || (Math.abs(gain) <= 1e-15 && options[at]!.costUsd < options[best]!.costUsd)) best = at;
  }
  return best;
}

/** Ridge regression in kernel form. One solve serves every target, so hiding a model costs nothing. */
export class KernelSmoother {
  private constructor(private readonly inverse: Float64Array, private readonly size: number) {}

  static fit(kernel: Float64Array, size: number, ridge: number): KernelSmoother {
    const inverse = kernel.slice();
    for (let i = 0; i < size; i++) inverse[i * size + i]! += ridge;
    invertInPlace(inverse, size);
    return new KernelSmoother(inverse, size);
  }

  /** Dual weights and leave-one-out predictions on the training prompts. */
  solve(targets: readonly number[]): { mean: number; dual: Float64Array; held: number[] } {
    const { inverse, size } = this;
    const mean = targets.reduce((sum, value) => sum + value, 0) / size;
    const dual = new Float64Array(size);
    for (let i = 0; i < size; i++) {
      let sum = 0;
      for (let j = 0; j < size; j++) sum += inverse[i * size + j]! * (targets[j]! - mean);
      dual[i] = sum;
    }
    const held = targets.map((target, i) => target - dual[i]! / inverse[i * size + i]!);
    return { mean, dual, held };
  }

  /** The dual weights had the prompts in `hidden` never been seen. Theirs become zero. */
  without(dual: Float64Array, hidden: readonly number[]): Float64Array {
    const { inverse, size } = this;
    const count = hidden.length;
    const block = new Float64Array(count * count);
    hidden.forEach((i, a) => hidden.forEach((j, b) => { block[a * count + b] = inverse[i * size + j]!; }));
    invertInPlace(block, count);
    const pull = hidden.map((_, a) => hidden.reduce((sum, j, b) => sum + block[a * count + b]! * dual[j]!, 0));
    const rest = dual.slice();
    for (let i = 0; i < size; i++) hidden.forEach((j, a) => { rest[i]! -= inverse[i * size + j]! * pull[a]!; });
    for (const i of hidden) rest[i] = 0;
    return rest;
  }
}

/** Gauss-Jordan inverse of a symmetric positive definite matrix. */
function invertInPlace(a: Float64Array, n: number): void {
  for (let k = 0; k < n; k++) {
    const pivot = 1 / a[k * n + k]!;
    a[k * n + k] = 1;
    for (let j = 0; j < n; j++) a[k * n + j]! *= pivot;
    for (let i = 0; i < n; i++) {
      if (i === k) continue;
      const factor = a[i * n + k]!;
      if (factor === 0) continue;
      a[i * n + k] = 0;
      for (let j = 0; j < n; j++) a[i * n + j]! -= factor * a[k * n + j]!;
    }
  }
}
