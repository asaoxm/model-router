export interface Interval {
  low: number;
  high: number;
}

const Z_95 = 1.959963984540054;

/**
 * Wilson score interval for a binomial proportion. It behaves sensibly at 0
 * and 1, where the textbook normal interval collapses to a point.
 */
export function wilsonInterval(successes: number, n: number, z = Z_95): Interval | null {
  if (n <= 0) return null;
  if (successes < 0 || successes > n) throw new RangeError("successes must be between 0 and n");
  const p = successes / n;
  const z2 = z * z;
  const denominator = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denominator;
  const half = (z / denominator) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return { low: Math.max(0, center - half), high: Math.min(1, center + half) };
}

/** True when there are too few samples for a useful interval. */
export function isLowSample(n: number, minimum = 10): boolean {
  return n < minimum;
}
