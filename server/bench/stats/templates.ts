/**
 * Deterministic summary sentences. No LLM writes these, and no sentence may
 * claim a difference is clear unless the adjusted p-value supports it.
 */

export function isClearDifference(adjustedP: number | undefined): boolean {
  return typeof adjustedP === "number" && adjustedP < 0.05;
}

export function comparisonSentence(input: {
  first: string;
  second: string;
  /** Score difference in percentage points. */
  scoreDiffPoints: number;
  /** Positive means the first is cheaper. */
  costSavingPct: number;
  adjustedP?: number;
  tasks: number;
}): string {
  const { first, second, scoreDiffPoints, costSavingPct, adjustedP, tasks } = input;
  const points = Math.abs(scoreDiffPoints).toFixed(1);
  const cost = Math.abs(costSavingPct).toFixed(0);

  if (isClearDifference(adjustedP) && scoreDiffPoints > 0) {
    return `${first} was clearly better: ${points} points higher and ${cost}% ${costSavingPct >= 0 ? "cheaper" : "more expensive"} than ${second}.`;
  }
  if (isClearDifference(adjustedP) && scoreDiffPoints < 0) {
    return `${first} scored ${points} points lower than ${second} and was ${cost}% ${costSavingPct >= 0 ? "cheaper" : "more expensive"}.`;
  }

  const base =
    Math.abs(scoreDiffPoints) < 0.05
      ? `${first} and ${second} scored the same within this sample`
      : `${first} scored ${points} points ${scoreDiffPoints > 0 ? "higher" : "lower"} than ${second}`;
  const costClause = `${cost}% ${costSavingPct >= 0 ? "cheaper" : "more expensive"}`;
  const caveat = tasks < 50 ? "No clear difference yet; fewer than 50 tasks." : "No clear difference.";
  return `${base} and was ${costClause}. ${caveat}`;
}

export function routingHeadline(input: {
  routerLabel: string;
  baselineLabel: string;
  qualityRetainedPct: number;
  costPct: number;
  tasks: number;
}): string | null {
  if (input.tasks < 50) return null;
  return `${input.routerLabel} kept ${input.qualityRetainedPct.toFixed(0)}% of ${input.baselineLabel} quality at ${input.costPct.toFixed(0)}% of the cost.`;
}

export function sampleSizeNote(tasks: number): string {
  return tasks < 50
    ? "Fewer than 50 tasks: the intervals are wide, so this is a rough check."
    : `Based on ${tasks} tasks.`;
}
