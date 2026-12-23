import { describe, expect, it } from "vitest";
import { chooseByValue, fitOffset, KernelSmoother, ridgeFit } from "./unseen-router";

describe("unseen-model router", () => {
  it("keeps the prior without answers and moves towards them with some", () => {
    expect(fitOffset([], [], 0.7, 4)).toBeCloseTo(0.7);
    const few = fitOffset([0, 0], [1, 1], 0, 4);
    const many = fitOffset(Array(50).fill(0), Array(50).fill(1), 0, 4);
    expect(few).toBeGreaterThan(0);
    expect(many).toBeGreaterThan(few);
  });

  it("recovers a line and leaves the bias unpenalized", () => {
    const [bias, slope] = ridgeFit([[1, 0], [1, 1], [1, 2]], [3, 5, 7], 1e-9) as [number, number];
    expect(bias).toBeCloseTo(3);
    expect(slope).toBeCloseTo(2);
  });

  it("matches a refit without the held-out prompt", () => {
    const points = [[1, 0], [0.8, 0.6], [0, 1], [0.6, 0.8]];
    const targets = [1, -1, 0.5, -0.5];
    const dot = (a: number[], b: number[]) => a[0]! * b[0]! + a[1]! * b[1]!;
    const fit = (rows: number[][], y: number[]) => KernelSmoother.fit(Float64Array.from(rows.flatMap((a) => rows.map((b) => dot(a, b)))), rows.length, 0.5).solve(y);
    const { held } = fit(points, targets);
    const others = [0, 1, 2];
    // Zero overall mean here, so the leave-one-out value equals an uncentered refit.
    const system = others.map((a) => [...others.map((b) => dot(points[a]!, points[b]!) + (a === b ? 0.5 : 0)), targets[a]!]);
    for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) if (r !== c) { const f = system[r]![c]! / system[c]![c]!; for (let j = 0; j < 4; j++) system[r]![j]! -= f * system[c]![j]!; }
    const expected = others.reduce((sum, a) => sum + system[a]![3]! / system[a]![a]! * dot(points[a]!, points[3]!), 0);
    expect(held[3]).toBeCloseTo(expected);
  });

  it("drops hidden prompts as if they had never been trained on", () => {
    const points = [[1, 0], [0.8, 0.6], [0, 1], [0.6, 0.8], [0.9, 0.1]];
    // The kept targets average zero, like all of them, so a refit is centered the same way.
    const targets = [1, -2, 0.5, 2, -1.5];
    const dot = (a: number[], b: number[]) => a[0]! * b[0]! + a[1]! * b[1]!;
    const fit = (rows: number[][]) => KernelSmoother.fit(Float64Array.from(rows.flatMap((a) => rows.map((b) => dot(a, b)))), rows.length, 0.5);
    const full = fit(points);
    const rest = full.without(full.solve(targets).dual, [1, 3]);
    const kept = [0, 2, 4];
    const refit = fit(kept.map((at) => points[at]!)).solve(kept.map((at) => targets[at]!)).dual;
    kept.forEach((at, k) => expect(rest[at]).toBeCloseTo(refit[k]!));
    expect([rest[1], rest[3]]).toEqual([0, 0]);
  });

  it("weighs chance against cost and prefers the cheaper on a tie", () => {
    const options = [{ chance: 0.9, costUsd: 0.05 }, { chance: 0.6, costUsd: 0 }, { chance: 0.6, costUsd: 0.01 }];
    expect(chooseByValue(options, 1)).toBe(0);
    expect(chooseByValue(options, 0.1)).toBe(1);
  });
});
