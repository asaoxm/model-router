import { describe, expect, it } from "vitest";
import { centerModelResiduals, runTowerHead, type TowerHeadWeights } from "./head";
import { towerLosses, type TowerLossBatch } from "./losses";

const aux = { kernel: [[1, 0], [0, -1]], bias: [0, 0] };
const weights: TowerHeadWeights = {
  query: { kernel: [[1, 0], [0, 1]], bias: [0, 0] },
  model: { kernel: [[1, 1]], bias: [0, 0] },
  task: aux, difficulty: aux, format: aux,
};
const empty: TowerLossBatch = { pointwise: [], pairwise: [], task: [], difficulty: [], format: [] };
const lossWeights = { pointwise: 1, pairwise: 1, task: 1, difficulty: 1, format: 1 };

describe("offline tower head", () => {
  it("centers residuals, shares the query representation, and scores unseen models from features", () => {
    const table = centerModelResiduals([[3, -1], [-1, 1]]);
    expect(table).toEqual([[2, -1], [-2, 1]]);
    const result = runTowerHead({
      query: [[2, -1], [2, -1]], model: [[1], [1]], residual: [table[0]!, [0, 0]],
    }, weights);
    expect(result.logit).toEqual([6, 2]);
    expect(result.quality[0]).toBeCloseTo(1 / (1 + Math.exp(-6)));
    expect(result.task.map((row) => row[0])).toEqual([2, 2]);
    expect(() => runTowerHead({ query: [[1]], model: [], residual: [] }, weights)).toThrow(RangeError);
  });

  it("matches hand-computed losses, masks absent labels, and ranks in the correct direction", () => {
    const result = towerLosses({
      ...empty,
      pointwise: [{ logit: 0, target: 0.25 }],
      pairwise: [{ better: 4, worse: 1 }],
      task: [{ logits: [0, 0, 0], target: 1 }],
    }, lossWeights);
    expect(result.pointwise).toBeCloseTo(Math.log(2));
    expect(result.pairwise).toBeCloseTo(Math.log1p(Math.exp(-3)));
    expect(result.task).toBeCloseTo(Math.log(3));
    expect(result.difficulty).toBeNull();
    expect(result.combined).toBeCloseTo(Math.log(6) + Math.log1p(Math.exp(-3)));
    expect(towerLosses({ ...empty, pairwise: [{ better: 1, worse: 4 }] }, lossWeights).pairwise).toBeGreaterThan(result.pairwise!);
    expect(towerLosses(empty, lossWeights).combined).toBeNull();
    expect(towerLosses({ ...empty, pointwise: [{ logit: 1_000, target: 1 }] }, lossWeights).combined).toBe(0);
  });
});
