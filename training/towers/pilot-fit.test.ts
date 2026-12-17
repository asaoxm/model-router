import { describe, expect, it } from "vitest";
import { runTowerHead } from "./head";
import { fitPilotTower, residualForModel, type PilotObservation } from "./pilot-fit";

const modelFeatures = [1, 0];
const observations: PilotObservation[] = Array.from({ length: 24 }, (_, index) => {
  const category = index % 2;
  const query = [category, 1 - category, Math.floor(index / 2) / 12];
  return [
    { promptId: `prompt-${index}`, modelId: "a", query, model: modelFeatures, target: category },
    { promptId: `prompt-${index}`, modelId: "b", query, model: modelFeatures, target: 1 - category },
  ];
}).flat();

describe("exploratory two-tower fitting", () => {
  it("learns opposite candidate rankings for different held-out queries and keeps residuals centered", () => {
    const fit = fitPilotTower(observations, { seed: 23 });
    const query = [[1, 0, 0.71], [1, 0, 0.71], [0, 1, 0.71], [0, 1, 0.71]];
    const [a1, b1, a2, b2] = runTowerHead({
      query, model: query.map(() => modelFeatures),
      residual: ["a", "b", "a", "b"].map((modelId) => residualForModel(fit, modelId)),
    }, fit.weights).logit;

    expect(a1).toBeGreaterThan(b1!);
    expect(b2).toBeGreaterThan(a2!);
    expect(fit.audit.final.combined).toBeLessThan(fit.audit.initial.combined);
    expect(fit.audit.final.pairwise).toBeLessThan(0.1);
    const mean = fit.residuals.a!.map((value, unit) => (value + fit.residuals.b![unit]!) / 2);
    for (const value of mean) expect(value).toBeCloseTo(0, 12);
    expect(residualForModel(fit, "unseen")).toEqual(Array<number>(fit.config.latentWidth).fill(0));
  });

  it("is deterministic under input permutation and excludes missing and tied scores from pair counts", () => {
    const rows = [observations[0]!, observations[1]!, observations[2]!, {
      ...observations[3]!, target: observations[2]!.target,
    }, observations[4]!];
    const options = { seed: 2, epochs: 5 };
    const fit = fitPilotTower(rows, options);
    expect(fit).toEqual(fitPilotTower([...rows].reverse(), options));
    expect(fit.audit).toMatchObject({ prompts: 3, models: 2, observations: 5, comparablePairs: 1 });
  });

  it("rejects duplicate cells, inconsistent vectors, and fabricated comparison pairs", () => {
    const first = observations[0]!;
    expect(() => fitPilotTower([first, first])).toThrow("Duplicate observed");
    expect(() => fitPilotTower([first, { ...observations[1]!, query: [0, 0, 0] }])).toThrow("features vary");
    expect(() => fitPilotTower([first])).toThrow("within-prompt ranking pairs");
    expect(fitPilotTower([first], { pairwiseWeight: 0, epochs: 1 }).audit.final.pairwise).toBeNull();
  });
});
