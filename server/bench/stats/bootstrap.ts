import { createRng } from "../../core/rng";
import type { Interval } from "./wilson";

export interface BootstrapOptions {
  seed: number;
  resamples?: number;
  alpha?: number;
}

/** Percentile bootstrap interval for the mean of `values`. */
export function bootstrapMeanCI(values: readonly number[], options: BootstrapOptions): Interval | null {
  if (values.length === 0) return null;
  const { seed, resamples = 2_000, alpha = 0.05 } = options;
  const rng = createRng(seed);
  const means = new Array<number>(resamples);
  for (let r = 0; r < resamples; r++) {
    let sum = 0;
    for (let i = 0; i < values.length; i++) sum += values[rng.int(values.length)]!;
    means[r] = sum / values.length;
  }
  means.sort((a, b) => a - b);
  return { low: quantile(means, alpha / 2), high: quantile(means, 1 - alpha / 2) };
}

/** Paired bootstrap on score differences (a - b), paired by task. */
export function pairedBootstrapCI(
  pairs: readonly { a: number; b: number }[],
  options: BootstrapOptions,
): { mean: number; interval: Interval } | null {
  if (pairs.length === 0) return null;
  const differences = pairs.map((pair) => pair.a - pair.b);
  const mean = differences.reduce((sum, value) => sum + value, 0) / differences.length;
  const interval = bootstrapMeanCI(differences, options);
  return interval ? { mean, interval } : null;
}

/** Linear-interpolation quantile of an ascending array. */
export function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return Number.NaN;
  const position = (sorted.length - 1) * Math.min(1, Math.max(0, q));
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  if (lower === upper) return sorted[lower]!;
  return sorted[lower]! + (sorted[upper]! - sorted[lower]!) * (position - lower);
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return quantile([...values].sort((a, b) => a - b), 0.5);
}

export function p95(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return quantile([...values].sort((a, b) => a - b), 0.95);
}
