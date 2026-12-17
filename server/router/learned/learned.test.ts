import { describe, expect, it } from "vitest";
import { FEATURE_NAMES } from "./features";
import { createRanker, parseRouterModel, routerModelSchema } from "./ranker";
import { trainRanker, utility, type TrainingModel } from "./train";

const trainedAt = "2026-10-31T00:00:00.000Z";

function model(overrides: Partial<TrainingModel> & Pick<TrainingModel, "id">): TrainingModel {
  return {
    tier: "medium",
    affinity: {},
    evidence: {},
    pricePerMTok: 1,
    contextLength: 128_000,
    hasTools: true,
    hasVision: false,
    hasReasoning: false,
    hasStructured: true,
    openWeights: false,
    ...overrides,
  };
}

const models: TrainingModel[] = [
  model({ id: "acme/best", tier: "large", affinity: { code: 0.95 }, evidence: { code: 2 }, pricePerMTok: 40 }),
  model({ id: "acme/twin", tier: "large", affinity: { code: 0.95 }, evidence: { code: 2 }, pricePerMTok: 2 }),
  model({ id: "acme/mid", tier: "medium", affinity: { code: 0.7 }, evidence: { code: 2 }, pricePerMTok: 4 }),
  model({ id: "acme/cheap", tier: "small", affinity: { code: 0.35 }, evidence: { code: 1 }, pricePerMTok: 0.2 }),
  // Evidence strength should beat a cheap guess at equal affinity.
  model({ id: "acme/guessed", tier: "small", affinity: { code: 0.6 }, evidence: { code: 0 }, pricePerMTok: 0.1 }),
  model({ id: "acme/measured", tier: "small", affinity: { code: 0.6 }, evidence: { code: 2 }, pricePerMTok: 0.5 }),
];

describe("learned ranker training", () => {
  it("is deterministic for the same input", () => {
    const first = trainRanker(models, { trainedAt });
    const second = trainRanker(models, { trainedAt });
    expect(first).toEqual(second);
    expect(first.datasetHash).toBe(second.datasetHash);
  });

  it("produces an artifact that validates against the runtime schema", () => {
    const artifact = trainRanker(models, { trainedAt });
    expect(() => routerModelSchema.parse(artifact)).not.toThrow();
    expect(() => parseRouterModel(JSON.stringify(artifact))).not.toThrow();
    expect(artifact.featureNames).toEqual([...FEATURE_NAMES]);
    expect(artifact.metrics.pairwiseAccuracy).toBeGreaterThan(0.5);
    for (const category of artifact.categories) {
      expect(artifact.weights[category]).toHaveLength(FEATURE_NAMES.length);
    }
  });

  it("learns that quality dominates, price breaks ties, and evidence counts", () => {
    const ranker = createRanker(trainRanker(models, { trainedAt }));
    const needs = { promptTokens: 1_000 };
    const candidate = (id: string) => {
      const entry = models.find((item) => item.id === id)!;
      return {
        affinity: entry.affinity.code ?? 0,
        evidenceCode: entry.evidence.code ?? 0,
        pricePerMTok: entry.pricePerMTok,
        contextLength: entry.contextLength,
        hasTools: entry.hasTools,
        hasVision: entry.hasVision,
        hasReasoning: entry.hasReasoning,
        hasStructured: entry.hasStructured,
        openWeights: entry.openWeights,
        tier: entry.tier,
      } as const;
    };

    const best = ranker.score("code", candidate("acme/best"), needs);
    const mid = ranker.score("code", candidate("acme/mid"), needs);
    const cheap = ranker.score("code", candidate("acme/cheap"), needs);
    expect(best).toBeGreaterThan(mid);
    expect(mid).toBeGreaterThan(cheap);

    // Same affinity, cheaper model wins.
    expect(ranker.score("code", candidate("acme/twin"), needs)).toBeGreaterThan(best);
    // Same affinity, measured evidence wins over a guess.
    expect(ranker.score("code", candidate("acme/measured"), needs)).toBeGreaterThan(
      ranker.score("code", candidate("acme/guessed"), needs),
    );
  });

  it("explains a score as the sum of its feature contributions", () => {
    const ranker = createRanker(trainRanker(models, { trainedAt }));
    const explanation = ranker.explain(
      "code",
      {
        affinity: 0.7,
        evidenceCode: 2,
        pricePerMTok: 4,
        contextLength: 128_000,
        hasTools: true,
        hasVision: false,
        hasReasoning: false,
        hasStructured: true,
        openWeights: false,
        tier: "medium",
      },
      { promptTokens: 1_000 },
    );
    const sum = explanation.contributions.reduce((total, entry) => total + entry.contribution, 0);
    expect(explanation.score).toBeCloseTo(sum, 4);
    expect(explanation.contributions[1]?.feature).toBe("affinity");
  });

  it("uses a documented utility with a bounded price penalty", () => {
    expect(utility({ affinity: 0.8, pricePerMTok: 0, contextFitValue: 1 })).toBeCloseTo(0.8, 6);
    expect(utility({ affinity: 0.8, pricePerMTok: 0, contextFitValue: 0 })).toBeCloseTo(0.75, 6);
    expect(utility({ affinity: 0.8, pricePerMTok: 100, contextFitValue: 1 })).toBeLessThan(0.8);
  });

  it("rejects an artifact trained on a different feature set", () => {
    const artifact = trainRanker(models, { trainedAt });
    artifact.featureNames = ["bias", "something-else"];
    expect(() => parseRouterModel(JSON.stringify(artifact))).toThrow(/feature set/);
  });
});
