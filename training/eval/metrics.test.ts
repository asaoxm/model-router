import { describe, expect, it } from "vitest";
import { summarizeEvaluation, type EvaluationRow } from "./metrics";

function row(promptHash: string, values: Partial<EvaluationRow>): EvaluationRow {
  return { promptHash, cluster: promptHash, eligible: ["a", "b", "c"], scores: {}, picks: {}, ...values };
}

describe("RouterLM evaluation metrics", () => {
  it("checks eligibility and distinguishes missing outcomes, zero scores, tied winners and ranked gain", () => {
    const summary = summarizeEvaluation([
      row("a", { scores: { a: 0.4, b: 1, c: 1 }, picks: { rules: ["a", "b", "c"] } }),
      row("b", { scores: { a: 0, b: 0.4 }, picks: { rules: ["c", "a", "b"] } }),
      row("c", { eligible: ["a", "b"], scores: { a: 0, b: 0 }, picks: { rules: ["b", "a"] } }),
      row("d", { scores: { a: 0.3, outside: 1 }, picks: { rules: ["outside", "a"] } }),
      row("e", { eligible: [], scores: { outside: 1 } }),
      row("f", { scores: { a: 0.4, b: 1, c: 1 }, picks: { rules: ["c", "b", "a"] } }),
    ], ["rules", "abstained"]);

    expect(summary.oracle).toMatchObject({
      eligibleRows: 5, scoredRows: 5, eligibleModels: 3, scoredModels: 3, eligibleCells: 14, scoredCells: 11,
    });
    expect(summary.oracle.meanScore).toBeCloseTo(0.54);
    expect(summary.baselines.rules!.top1).toEqual({
      returned: 5, eligible: 4, scored: 3, meanScore: (0.4 + 1) / 3, meanRegret: 0.6 / 3, oracleHitRate: 2 / 3,
    });
    expect(summary.baselines.rules!.top3).toMatchObject({
      returned: 5, eligible: 4, complete: 4, scored: 3, oracleHitRate: 1, ndcgRows: 2,
    });
    const ideal = 1 + 1 / Math.log2(3) + 0.4 / 2;
    const firstRanking = 0.4 + 1 / Math.log2(3) + 1 / 2;
    expect(summary.baselines.rules!.top3.ndcg).toBeCloseTo((1 + firstRanking / ideal) / 2);
    expect(summary.baselines.abstained!.top1).toMatchObject({ scored: 0, meanScore: null, meanRegret: null });
    expect(summary.baselines.abstained!.top3).toMatchObject({ scored: 0, ndcgRows: 0, ndcg: null, oracleHitRate: null });
  });

  it("selects and compares the strongest baseline on common support", () => {
    const summary = summarizeEvaluation([
      row("a", { scores: { a: 0.3, b: 0.7, c: 1 }, picks: { rules: ["a"], smart: ["b"] } }),
      row("b", { scores: { a: 0.5, b: 0.9, c: 1 }, picks: { rules: ["a"], smart: ["b"] } }),
      row("c", { scores: { a: 1 }, picks: { rules: ["a"], smart: ["b"] } }),
      row("d", { scores: { a: 1 }, picks: { rules: ["a"] } }),
      row("e", { scores: { b: 1, c: 0.3 }, picks: { smart: ["c"] } }),
    ], ["rules", "smart", "abstained"]);

    expect(summary.baselines.rules!.top1.meanScore).toBeGreaterThan(summary.baselines.smart!.top1.meanScore!);
    expect(summary.strongestBaseline).toEqual({
      name: "smart", meanScore: 0.8, rows: 2, clusters: 2, comparedBaselines: ["rules", "smart"],
    });
    expect(summary.strongestOracleGap).toMatchObject({ rows: 2, clusters: 2 });
    expect(summary.strongestOracleGap?.meanDifference).toBeCloseTo(0.2);
    expect(summary.gaps.smart).toMatchObject({ rows: 3, clusters: 3 });
    expect(summary.gaps.smart!.meanDifference).toBeCloseTo((0.3 + 0.1 + 0.7) / 3);
    expect(summary.pairs.rules).toMatchObject({ rows: 2, clusters: 2 });
    expect(summary.pairs.rules!.meanDifference).toBeCloseTo(0.4);
    expect(summary.pairs.abstained).toBeUndefined();
  });

  it("resamples complete clusters deterministically and withholds one-cluster intervals", () => {
    const rows = [
      row("1", { cluster: "duplicate group", scores: { a: 0, b: 1 }, picks: { rules: ["a"] }, strata: { kind: "code" } }),
      row("2", { cluster: "duplicate group", scores: { a: 0, b: 1 }, picks: { rules: ["a"] }, strata: { kind: "code" } }),
      row("3", { scores: { a: 1, b: 0 }, picks: { rules: ["a"] } }),
    ];
    const options = { seed: 15, bootstrapIterations: 200, stratifiedIntervals: true };
    const summary = summarizeEvaluation(rows, ["rules"], options);

    expect(summary).toEqual(summarizeEvaluation([...rows].reverse(), ["rules"], options));
    expect(summary.gaps.rules).toEqual({ rows: 3, clusters: 2, meanDifference: 2 / 3, interval: { low: 0, high: 1 } });
    expect(summary.strata.map(({ dimension, value, gaps }) => [dimension, value, gaps.rules])).toEqual([
      ["kind", "code", { rows: 2, clusters: 1, meanDifference: 1, interval: null }],
      ["kind", "unknown", { rows: 1, clusters: 1, meanDifference: 0, interval: null }],
    ]);
  });

  it("withholds the comparison when a required baseline cannot be scored", () => {
    const rows = [row("1", { scores: { a: 1 }, picks: { rules: ["a"], smart: ["b"] } })];
    const summary = summarizeEvaluation(rows, ["rules", "smart"], { comparisonBaselines: ["rules", "smart"] });
    expect(summary.strongestBaseline).toBeNull();
    expect(summary.strongestOracleGap).toBeNull();
    expect(summary.pairs).toEqual({});
    expect(summary.gaps.smart).toEqual({ rows: 0, clusters: 0, meanDifference: null, interval: null });
  });
});
