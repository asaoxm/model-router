import { quantile } from "../../server/bench/stats/bootstrap";
import type { Interval } from "../../server/bench/stats/wilson";
import { createRng } from "../../server/core/rng";

export interface EvaluationRow {
  promptHash: string;
  cluster: string;
  /** Comparable scores in [0, 1]. An absent cell has no ground truth. */
  scores: Readonly<Partial<Record<string, number>>>;
  eligible: readonly string[];
  picks: Readonly<Partial<Record<string, readonly string[] | null>>>;
  strata?: Readonly<Record<string, string>>;
}

export interface EvaluationOptions {
  seed?: number;
  bootstrapIterations?: number;
  /** Use this predeclared set to choose the strongest baseline on common support. */
  comparisonBaselines?: readonly string[];
  stratifiedIntervals?: boolean;
}

export interface PairedEstimate {
  rows: number;
  clusters: number;
  meanDifference: number | null;
  /** Whole-cluster percentile interval for the paired mean. */
  interval: Interval | null;
}

interface BaselineSummary {
  top1: {
    returned: number;
    eligible: number;
    scored: number;
    meanScore: number | null;
    meanRegret: number | null;
    oracleHitRate: number | null;
  };
  top3: {
    returned: number;
    eligible: number;
    complete: number;
    scored: number;
    oracleHitRate: number | null;
    ndcg: number | null;
    ndcgRows: number;
  };
}

interface ScopeSummary {
  rows: number;
  oracle: {
    eligibleRows: number;
    scoredRows: number;
    eligibleModels: number;
    scoredModels: number;
    eligibleCells: number;
    scoredCells: number;
    meanScore: number | null;
  };
  baselines: Record<string, BaselineSummary>;
  /** Observed oracle minus baseline, matched to that baseline's scored top-1 picks. */
  gaps: Record<string, PairedEstimate>;
  strongestBaseline: {
    name: string;
    rows: number;
    clusters: number;
    meanScore: number;
    comparedBaselines: readonly string[];
  } | null;
  /** Observed oracle minus strongest, restricted to support shared by all comparators. */
  strongestOracleGap: PairedEstimate | null;
  /** Strongest minus each comparator, on the same common cohort used to select it. */
  pairs: Record<string, PairedEstimate>;
}

export interface EvaluationSummary extends ScopeSummary {
  strata: Array<ScopeSummary & { dimension: string; value: string }>;
}

interface Ranking {
  top1Returned: boolean;
  top1Eligible: boolean;
  top1Score: number | null;
  top3Returned: boolean;
  top3Eligible: boolean;
  top3Complete: boolean;
  top3Scores: number[] | null;
}

interface PreparedRow {
  cluster: string;
  eligible: Set<string>;
  scores: Map<string, number>;
  ideal: number[];
  oracleScore: number | null;
  rankings: Map<string, Ranking>;
  strata: Readonly<Record<string, string>>;
}

function prepareRow(row: EvaluationRow, baselineNames: readonly string[]): PreparedRow {
  const eligible = new Set(row.eligible);
  const scores = new Map<string, number>();
  for (const modelId of eligible) {
    const score = Object.hasOwn(row.scores, modelId) ? row.scores[modelId] : undefined;
    if (score === undefined) continue;
    if (!Number.isFinite(score) || score < 0 || score > 1) {
      throw new Error("Observed evaluation scores must be in [0, 1].");
    }
    scores.set(modelId, score);
  }
  const ideal = [...scores.values()].sort((a, b) => b - a).slice(0, 3);
  const rankings = new Map(baselineNames.map((name) => {
    const picks = Object.hasOwn(row.picks, name) ? row.picks[name]?.slice(0, 3) ?? [] : [];
    const first = picks[0];
    const top3Eligible = picks.length > 0 && new Set(picks).size === picks.length
      && picks.every((modelId) => eligible.has(modelId));
    const top3Scores = top3Eligible && picks.every((modelId) => scores.has(modelId))
      ? picks.map((modelId) => scores.get(modelId)!) : null;
    return [name, {
      top1Returned: first !== undefined,
      top1Eligible: first !== undefined && eligible.has(first),
      top1Score: first === undefined ? null : scores.get(first) ?? null,
      top3Returned: picks.length > 0,
      top3Eligible,
      top3Complete: top3Eligible && picks.length === Math.min(3, eligible.size),
      top3Scores,
    }];
  }));
  return { cluster: row.cluster, eligible, scores, ideal, oracleScore: ideal[0] ?? null, rankings, strata: row.strata ?? {} };
}

function mean(values: readonly number[]): number | null {
  return values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function discountedGain(scores: readonly number[]): number {
  return scores.reduce((sum, score, index) => sum + score / Math.log2(index + 2), 0);
}

function summarizeBaseline(rows: readonly PreparedRow[], name: string): BaselineSummary {
  const top1 = { returned: 0, eligible: 0, scores: [] as number[], regrets: [] as number[], hits: 0 };
  const top3 = { returned: 0, eligible: 0, complete: 0, scored: 0, hits: 0, ndcgs: [] as number[] };
  for (const row of rows) {
    const pick = row.rankings.get(name)!;
    if (pick.top1Returned) top1.returned++;
    if (pick.top1Eligible) top1.eligible++;
    if (pick.top3Returned) top3.returned++;
    if (pick.top3Eligible) top3.eligible++;
    if (pick.top3Complete) top3.complete++;
    if (row.oracleScore === null) continue;
    if (pick.top1Score !== null) {
      top1.scores.push(pick.top1Score);
      top1.regrets.push(row.oracleScore - pick.top1Score);
      if (pick.top1Score === row.oracleScore) top1.hits++;
    }
    if (pick.top3Scores !== null) {
      top3.scored++;
      if (pick.top3Scores.includes(row.oracleScore)) top3.hits++;
      const idealGain = discountedGain(row.ideal);
      if (idealGain > 0) top3.ndcgs.push(discountedGain(pick.top3Scores) / idealGain);
    }
  }
  return {
    top1: {
      returned: top1.returned,
      eligible: top1.eligible,
      scored: top1.scores.length,
      meanScore: mean(top1.scores),
      meanRegret: mean(top1.regrets),
      oracleHitRate: top1.scores.length ? top1.hits / top1.scores.length : null,
    },
    top3: {
      returned: top3.returned,
      eligible: top3.eligible,
      complete: top3.complete,
      scored: top3.scored,
      oracleHitRate: top3.scored ? top3.hits / top3.scored : null,
      ndcg: mean(top3.ndcgs),
      ndcgRows: top3.ndcgs.length,
    },
  };
}

function pairEstimate(
  rows: readonly PreparedRow[],
  difference: (row: PreparedRow) => number | null,
  seed: number,
  iterations: number,
): PairedEstimate {
  const clusters = new Map<string, { rows: number; sum: number }>();
  let count = 0;
  let sum = 0;
  for (const row of rows) {
    const delta = difference(row);
    if (delta === null) continue;
    const cluster = clusters.get(row.cluster) ?? { rows: 0, sum: 0 };
    cluster.rows++;
    cluster.sum += delta;
    clusters.set(row.cluster, cluster);
    count++;
    sum += delta;
  }
  const result: PairedEstimate = {
    rows: count,
    clusters: clusters.size,
    meanDifference: count > 0 ? sum / count : null,
    interval: null,
  };
  if (clusters.size < 2 || iterations < 2) return result;

  const groups = [...clusters.keys()].sort().map((key) => clusters.get(key)!);
  const rng = createRng(seed);
  const estimates = Array.from({ length: iterations }, () => {
    let sampledRows = 0;
    let sampledSum = 0;
    for (let index = 0; index < groups.length; index++) {
      const group = groups[rng.int(groups.length)]!;
      sampledRows += group.rows;
      sampledSum += group.sum;
    }
    return sampledSum / sampledRows;
  }).sort((a, b) => a - b);
  return { ...result, interval: { low: quantile(estimates, 0.025), high: quantile(estimates, 0.975) } };
}

function oracleGap(row: PreparedRow, name: string): number | null {
  const baselineScore = row.rankings.get(name)!.top1Score;
  return row.oracleScore !== null && baselineScore !== null ? row.oracleScore - baselineScore : null;
}

function summarizeScope(
  rows: readonly PreparedRow[],
  baselineNames: readonly string[],
  comparisonBaselines: readonly string[] | undefined,
  seed: number,
  iterations: number,
): ScopeSummary {
  const eligibleModels = new Set(rows.flatMap((row) => [...row.eligible]));
  const scoredModels = new Set(rows.flatMap((row) => [...row.scores.keys()]));
  const oracleScores = rows.flatMap((row) => row.oracleScore === null ? [] : [row.oracleScore]);
  const baselines = Object.fromEntries(baselineNames.map((name) => [name, summarizeBaseline(rows, name)]));
  const gaps = Object.fromEntries(baselineNames.map((name) => [
    name, pairEstimate(rows, (row) => oracleGap(row, name), seed, iterations),
  ]));
  const comparedBaselines = comparisonBaselines ?? baselineNames.filter((name) => baselines[name]!.top1.scored > 0);
  const commonRows = rows.filter((row) => comparedBaselines.every((name) => row.rankings.get(name)!.top1Score !== null));
  const comparison = comparedBaselines.flatMap((name) => {
    const meanScore = mean(commonRows.map((row) => row.rankings.get(name)!.top1Score!));
    return meanScore === null ? [] : [{ name, meanScore }];
  }).sort((a, b) => b.meanScore - a.meanScore);
  const strongest = comparison[0];
  const strongestOracleGap = strongest
    ? pairEstimate(commonRows, (row) => oracleGap(row, strongest.name), seed, iterations) : null;
  const strongestBaseline = strongest && strongestOracleGap
    ? { ...strongest, rows: strongestOracleGap.rows, clusters: strongestOracleGap.clusters, comparedBaselines } : null;
  const pairs = strongest ? Object.fromEntries(comparedBaselines
    .filter((name) => name !== strongest.name)
    .map((name) => [name, pairEstimate(commonRows, (row) => {
      return row.rankings.get(strongest.name)!.top1Score! - row.rankings.get(name)!.top1Score!;
    }, seed, iterations)])) : {};
  return {
    rows: rows.length,
    oracle: {
      eligibleRows: rows.filter((row) => row.eligible.size > 0).length,
      scoredRows: oracleScores.length,
      eligibleModels: eligibleModels.size,
      scoredModels: scoredModels.size,
      eligibleCells: rows.reduce((sum, row) => sum + row.eligible.size, 0),
      scoredCells: rows.reduce((sum, row) => sum + row.scores.size, 0),
      meanScore: mean(oracleScores),
    },
    baselines,
    gaps,
    strongestBaseline,
    strongestOracleGap,
    pairs,
  };
}

export function summarizeEvaluation(
  rows: readonly EvaluationRow[],
  baselineNames: readonly string[],
  options: EvaluationOptions = {},
): EvaluationSummary {
  const { seed = 20261129, bootstrapIterations = 2_000, comparisonBaselines, stratifiedIntervals = false } = options;
  if (!Number.isSafeInteger(seed) || !Number.isSafeInteger(bootstrapIterations) || bootstrapIterations < 2) {
    throw new Error("Evaluation requires an integer seed and at least two bootstrap resamples.");
  }
  if (new Set(rows.map((row) => row.promptHash)).size !== rows.length) {
    throw new Error("Evaluation rows must have unique prompt hashes within a scoring cohort.");
  }
  if (rows.some((row) => !row.promptHash || !row.cluster)) {
    throw new Error("Evaluation rows require a prompt hash and cluster ID.");
  }
  if (new Set(baselineNames).size !== baselineNames.length || (comparisonBaselines
    && (new Set(comparisonBaselines).size !== comparisonBaselines.length
      || comparisonBaselines.some((name) => !baselineNames.includes(name))))) {
    throw new Error("Evaluation comparison baselines must be unique and declared.");
  }
  const prepared = [...rows].sort((a, b) => a.promptHash < b.promptHash ? -1 : a.promptHash > b.promptHash ? 1 : 0)
    .map((row) => prepareRow(row, baselineNames));
  const dimensions = [...new Set(prepared.flatMap((row) => Object.keys(row.strata)))].sort();
  const strata = dimensions.flatMap((dimension) => {
    const groups = new Map<string, PreparedRow[]>();
    for (const row of prepared) {
      const value = Object.hasOwn(row.strata, dimension) ? row.strata[dimension]! : "unknown";
      const group = groups.get(value) ?? [];
      group.push(row);
      groups.set(value, group);
    }
    return [...groups.keys()].sort().map((value) => ({ dimension, value, ...summarizeScope(
      groups.get(value)!, baselineNames, comparisonBaselines, seed, stratifiedIntervals ? bootstrapIterations : 0,
    ) }));
  });
  return { ...summarizeScope(prepared, baselineNames, comparisonBaselines, seed, bootstrapIterations), strata };
}
