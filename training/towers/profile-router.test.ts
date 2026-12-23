import { describe, expect, it } from "vitest";
import { fitLogistic, lookAlikeWeights, predict, profileFeatures, similarityWeights, smoothedRate, type ProfileWorld } from "./profile-router";

const world: ProfileWorld = {
  models: [{ paramsB: 2, family: "a" }, { paramsB: 2, family: "a" }, { paramsB: 2, family: "b" }],
  outcomes: [[1, 0, 1, 0, 1, 1], [1, 0, 1, 0, 0, 0], [0, 1, 0, 1, 1, 1]],
  probe: [0, 1, 2, 3],
};

describe("profile router", () => {
  it("recovers logistic weights and matches the base rate at the optimum", () => {
    const rows = Array.from({ length: 400 }, (_, index) => [1, (index % 20) / 10 - 1]);
    const targets = rows.map(([, x], index) => Number((index * 7919 % 400) / 400 < predict([0.5, 2], [1, x!])));
    const weights = fitLogistic(rows, targets, 1e-6);
    expect(weights[1]).toBeGreaterThan(1.4);
    expect(weights[1]).toBeLessThan(2.6);
    const mean = rows.reduce((sum, row) => sum + predict(weights, row), 0) / rows.length;
    expect(mean).toBeCloseTo(targets.reduce((a, b) => a + b, 0) / rows.length, 6);
  });

  it("falls back to the prior without probes and moves towards the answers with them", () => {
    expect(smoothedRate([1, 1, 1], [], 0.3)).toBeCloseTo(0.3);
    expect(smoothedRate([1, 1, 1], [0, 1, 2], 0.3)).toBeCloseTo(3.6 / 5);
  });

  it("excludes the prompt itself from its neighbours", () => {
    expect(similarityWeights([1, 0.9, 0.8], 0.1, 0)).toEqual([0, 1, expect.closeTo(Math.exp(-1), 9)]);
  });

  it("recognises look-alikes from catalog facts first and from answers once probed", () => {
    const [sameFamily, other] = lookAlikeWeights(world, 0, [1, 2], 0);
    expect(sameFamily).toBeGreaterThan(other!);
    const probed = lookAlikeWeights(world, 0, [1, 2], 4);
    expect(probed[0]! / probed[1]!).toBeGreaterThan(sameFamily! / other!);
  });

  it("never reads a model's outcomes beyond its probes", () => {
    const changed: ProfileWorld = { ...world, outcomes: [[1, 0, 0, 1, 0, 0], ...world.outcomes.slice(1)] };
    const view = { weights: [1, 1, 1, 1, 1, 1], local: [0.9, 0.5, 0.5] };
    const at = (w: ProfileWorld) => profileFeatures(w, 0, [1, 2], 2, 0.5, lookAlikeWeights(w, 0, [1, 2], 2), view);
    expect(at(changed)).toEqual(at(world));
  });
});
