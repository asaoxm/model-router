import { holm } from "../../../bench/stats/holm";
import { mcnemarExact } from "../../../bench/stats/mcnemar";

/**
 * Evaluation statistics. Everything is pure and the numbers are reproducible:
 * equal inputs give equal outputs, and the report quotes only these functions.
 */

export interface Prediction {
  probability: number;
  correct: boolean;
}

export interface ReliabilityBin {
  lower: number;
  upper: number;
  count: number;
  meanProbability: number;
  accuracy: number;
}

export interface ReliabilityReport {
  bins: ReliabilityBin[];
  brier: number;
  ece: number;
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

export function reliability(predictions: readonly Prediction[], binCount = 10): ReliabilityReport {
  const bins: ReliabilityBin[] = [];
  if (predictions.length === 0) return { bins, brier: 0, ece: 0 };

  const buckets = Array.from({ length: binCount }, () => ({ count: 0, probability: 0, correct: 0 }));
  let brier = 0;
  for (const prediction of predictions) {
    const probability = Math.max(0, Math.min(1, prediction.probability));
    brier += (probability - (prediction.correct ? 1 : 0)) ** 2;
    const index = Math.min(binCount - 1, Math.floor(probability * binCount));
    const bucket = buckets[index]!;
    bucket.count++;
    bucket.probability += probability;
    if (prediction.correct) bucket.correct++;
  }

  let ece = 0;
  for (let index = 0; index < binCount; index++) {
    const bucket = buckets[index]!;
    const lower = index / binCount;
    const upper = (index + 1) / binCount;
    if (bucket.count === 0) {
      bins.push({ lower, upper, count: 0, meanProbability: 0, accuracy: 0 });
      continue;
    }
    const meanProbability = bucket.probability / bucket.count;
    const accuracy = bucket.correct / bucket.count;
    ece += (bucket.count / predictions.length) * Math.abs(accuracy - meanProbability);
    bins.push({
      lower,
      upper,
      count: bucket.count,
      meanProbability: round4(meanProbability),
      accuracy: round4(accuracy),
    });
  }

  return { bins, brier: round4(brier / predictions.length), ece: round4(ece) };
}

export interface AccuracyReport {
  total: number;
  correct: number;
  accuracy: number;
}

export function pickAccuracy(
  picks: readonly { oracleId: string | null; pickedId: string | null }[],
): AccuracyReport {
  const scored = picks.filter((entry) => entry.oracleId !== null);
  const correct = scored.filter((entry) => entry.pickedId !== null && entry.pickedId === entry.oracleId).length;
  return { total: scored.length, correct, accuracy: scored.length === 0 ? 0 : round4(correct / scored.length) };
}

export interface PairedResult {
  priorOnly: number;
  rulesOnly: number;
  pValue: number;
  adjustedPValue: number;
}

/** McNemar exact on the discordant pairs, then Holm across the category family. */
export function pairedComparison(
  pairs: readonly { priorCorrect: boolean; rulesCorrect: boolean }[],
  categoryPValues: readonly number[] = [],
): PairedResult {
  const priorOnly = pairs.filter((pair) => pair.priorCorrect && !pair.rulesCorrect).length;
  const rulesOnly = pairs.filter((pair) => !pair.priorCorrect && pair.rulesCorrect).length;
  const pValue = round4(mcnemarExact(priorOnly, rulesOnly));
  const adjusted = categoryPValues.length > 0 ? holm([...categoryPValues, pValue]) : [pValue];
  return { priorOnly, rulesOnly, pValue, adjustedPValue: round4(adjusted[adjusted.length - 1] ?? pValue) };
}

export function meanRegret(regrets: readonly number[]): number {
  if (regrets.length === 0) return 0;
  return round4(regrets.reduce((sum, value) => sum + Math.max(0, value), 0) / regrets.length);
}
