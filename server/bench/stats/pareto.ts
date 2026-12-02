export interface FrontierPoint {
  id: string;
  /** Higher is better. */
  score: number;
  /** Lower is better, in pico-USD. */
  costPico: number;
}

/**
 * Points not dominated by another point: no other candidate has at least as
 * much quality for at most as much cost, with one strict improvement. Sorted by
 * cost ascending.
 */
export function paretoFrontier(points: readonly FrontierPoint[]): FrontierPoint[] {
  return points
    .filter((point) => !points.some((other) => dominates(other, point)))
    .sort((a, b) => a.costPico - b.costPico || b.score - a.score);
}

function dominates(a: FrontierPoint, b: FrontierPoint): boolean {
  if (a.id === b.id) return false;
  const noWorse = a.score >= b.score && a.costPico <= b.costPico;
  const better = a.score > b.score || a.costPico < b.costPico;
  return noWorse && better;
}
