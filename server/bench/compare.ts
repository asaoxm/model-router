import type { BenchItem, BenchTask } from "./core/schemas";
import { pairedBootstrapCI, median } from "./stats/bootstrap";
import { mcnemarExact } from "./stats/mcnemar";
import { comparisonSentence } from "./stats/templates";

/**
 * Paired comparison of two candidates. Only tasks both sides completed are
 * used, so a run that stopped at its budget still compares honestly. Holm is
 * the identity for one pair; a family correction belongs to a multi-comparison
 * endpoint, not here.
 */

export interface Comparison {
  a: string;
  b: string;
  tasks: number;
  scoreA: number;
  scoreB: number;
  difference: number;
  interval: { low: number; high: number } | null;
  pValue: number;
  adjustedPValue: number;
  clear: boolean;
  discordant: { aOnly: number; bOnly: number };
  judged: boolean;
  sentence: string;
}

export function normalizeCandidateKey(value: string): string {
  if (value.includes(":")) return value;
  return value.startsWith("router/") ? `router:${value}` : `model:${value}`;
}

export function compareCandidates(input: {
  items: readonly BenchItem[];
  tasks: readonly BenchTask[];
  a: string;
  b: string;
  seed?: number;
}): Comparison | null {
  const aKey = normalizeCandidateKey(input.a);
  const bKey = normalizeCandidateKey(input.b);
  const byTask = (key: string) => {
    const grouped = new Map<string, BenchItem[]>();
    for (const item of input.items) {
      if (item.candidateKey !== key || item.state !== "done" || typeof item.score !== "number") continue;
      const bucket = grouped.get(item.taskId) ?? [];
      bucket.push(item);
      grouped.set(item.taskId, bucket);
    }
    return new Map(
      [...grouped].map(([taskId, bucket]) => [taskId, bucket.reduce((sum, item) => sum + (item.score ?? 0), 0) / bucket.length]),
    );
  };

  const a = byTask(aKey);
  const b = byTask(bKey);
  const paired = [...a.keys()].filter((taskId) => b.has(taskId));
  if (paired.length === 0) return null;

  const pairs = paired.map((taskId) => ({ a: a.get(taskId)!, b: b.get(taskId)! }));
  const aOnly = pairs.filter((pair) => pair.a === 1 && pair.b < 1).length;
  const bOnly = pairs.filter((pair) => pair.b === 1 && pair.a < 1).length;
  const pValue = mcnemarExact(aOnly, bOnly);
  const bootstrap = pairedBootstrapCI(pairs, { seed: input.seed ?? 1 });
  const meanA = pairs.reduce((sum, pair) => sum + pair.a, 0) / pairs.length;
  const meanB = pairs.reduce((sum, pair) => sum + pair.b, 0) / pairs.length;
  const costA = median(input.items.filter((i) => i.candidateKey === aKey).map((i) => i.costPico + i.judgeCostPico)) ?? 0;
  const costB = median(input.items.filter((i) => i.candidateKey === bKey).map((i) => i.costPico + i.judgeCostPico)) ?? 0;

  return {
    a: aKey,
    b: bKey,
    tasks: pairs.length,
    scoreA: meanA,
    scoreB: meanB,
    difference: meanA - meanB,
    interval: bootstrap?.interval ?? null,
    pValue,
    adjustedPValue: pValue,
    clear: pValue < 0.05,
    discordant: { aOnly, bOnly },
    judged: input.tasks.some((task) => task.scorer.kind === "judge"),
    sentence: comparisonSentence({
      first: aKey,
      second: bKey,
      scoreDiffPoints: (meanA - meanB) * 100,
      costSavingPct: costB === 0 ? 0 : (1 - costA / costB) * 100,
      adjustedP: pValue,
      tasks: pairs.length,
    }),
  };
}
