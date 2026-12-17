/**
 * Holm-Bonferroni step-down correction. Returns adjusted p-values aligned with
 * the input order; monotonicity is enforced so a later, smaller raw p-value can
 * never get a smaller adjusted value than an earlier one.
 */
export function holm(pValues: readonly number[]): number[] {
  const indexed = pValues.map((p, index) => ({ p: clamp(p), index })).sort((a, b) => a.p - b.p);
  const adjusted = new Array<number>(pValues.length);
  let running = 0;
  indexed.forEach((entry, rank) => {
    const factor = pValues.length - rank;
    running = Math.max(running, Math.min(1, entry.p * factor));
    adjusted[entry.index] = running;
  });
  return adjusted;
}

function clamp(p: number): number {
  if (!Number.isFinite(p) || p < 0) return 0;
  if (p > 1) return 1;
  return p;
}
