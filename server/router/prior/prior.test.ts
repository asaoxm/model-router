import { describe, expect, it } from "vitest";
import { featureVector } from "../learned/features";
import { parsePriorArtifact, serializePriorArtifact } from "./artifact";
import { buildPairs, candidateFor, type PriorModel, type PriorPrompt } from "./dataset";
import {
  extractQuery,
  gramBuckets,
  MAX_GRAMS,
  NGRAM_BUCKETS,
  QUERY_FEATURE_NAMES,
  promptCluster,
  queryFromText,
} from "./query";
import { priorDecision, scoreCandidate } from "./score";
import { PRIOR_FEATURE_NAMES, trainPrior } from "./train";
import type { Tier } from "../../research/types";

const savedAt = "2026-10-31T00:00:00.000Z";

function model(
  id: string,
  family: string,
  affinity: number,
  evidence: 0 | 1 | 2 | 3,
  price: number,
  tier: Tier = "medium",
): PriorModel {
  return {
    id,
    family,
    tier,
    affinity: { code: affinity, math: affinity },
    evidence: { code: evidence, math: evidence },
    pricePerMTok: price,
    contextLength: 64_000,
    hasTools: true,
    hasVision: false,
    hasReasoning: false,
    hasStructured: true,
    openWeights: false,
    updatedAt: savedAt,
  };
}

const models: PriorModel[] = [
  model("acme/best", "fam-a", 0.95, 2, 40, "large"),
  model("acme/cheap", "fam-a", 0.5, 1, 1, "small"),
  model("acme/mid", "fam-b", 0.8, 2, 5, "medium"),
  model("acme/weak", "fam-c", 0.7, 1, 2, "small"),
];

const prompts: PriorPrompt[] = [
  { id: "p1", text: "```ts\nconst x = compute(a, b);\n```", category: "code", cluster: 0 },
  { id: "p2", text: "Refactor this TypeScript function and explain the change.", category: "code", cluster: 1 },
  { id: "p3", text: "What is 17 + 25? Reply with the number.", category: "math", cluster: 2 },
  { id: "p4", text: "Solve for x: 2x + 6 = 20.", category: "math", cluster: 0 },
];

const splits = {
  modelHoldout: (id: string) => id === "acme/mid" || id === "acme/weak",
  familyHoldout: (family: string) => family === "fam-b",
  clusterHoldout: (cluster: number) => cluster === 0,
};

const pairs = buildPairs(models, prompts, { splits });

function trainingInput() {
  return {
    pairs,
    labelCounts: { measured: 4, weakAffinity: 2, weakPreference: 0 },
    datasets: [],
    trainedAt: savedAt,
  };
}

describe("prior query features", () => {
  it("is deterministic and bounded", () => {
    const first = extractQuery({
      text: "```ts\nconst x = 1;\n```",
      promptTokens: 12,
      turns: 1,
      hasTools: false,
      hasImages: false,
      hasJsonSchema: false,
      taskType: "code",
    });
    const second = extractQuery({
      text: "```ts\nconst x = 1;\n```",
      promptTokens: 12,
      turns: 1,
      hasTools: false,
      hasImages: false,
      hasJsonSchema: false,
      taskType: "code",
    });
    expect(first.vector).toEqual(second.vector);
    expect(first.vector).toHaveLength(QUERY_FEATURE_NAMES.length);
    expect(first.cluster).toBe(second.cluster);

    const buckets = gramBuckets("const x = 1; ".repeat(400));
    expect(buckets.length).toBeLessThanOrEqual(MAX_GRAMS);
    expect(buckets.every((bucket) => bucket >= 0 && bucket < NGRAM_BUCKETS)).toBe(true);
  });

  it("keeps an empty prompt distinguishable from a real one", () => {
    expect(extractQuery({
      text: "",
      promptTokens: 0,
      turns: 0,
      hasTools: false,
      hasImages: false,
      hasJsonSchema: false,
      taskType: "general",
    }).vector.every((value) => value === 0)).toBe(true);
    expect(promptCluster("Summarize this: the router is fast.")).toBe(
      promptCluster("Summarize this: the router is fast."),
    );
  });
});

describe("prior dataset", () => {
  it("separates measured and weak-affinity labels and never invents a profile", () => {
    expect(pairs.length).toBeGreaterThan(0);
    expect(pairs.some((pair) => pair.labelClass === "measured")).toBe(true);
    expect(pairs.some((pair) => pair.labelClass === "weak-affinity")).toBe(true);

    const blind: PriorModel = { ...model("acme/blind", "fam-z", 0, 0, 1), affinity: {}, evidence: {} };
    const withBlind = buildPairs([...models, blind], prompts, { splits });
    expect(withBlind.every((pair) => pair.betterId !== blind.id && pair.worseId !== blind.id)).toBe(true);
  });
});

describe("prior training", () => {
  it("is deterministic and produces a mutable-free artifact contract", () => {
    const first = trainPrior(trainingInput());
    const second = trainPrior(trainingInput());

    expect(first.contentHash).toBe(second.contentHash);
    expect(first.featureNames).toEqual([...PRIOR_FEATURE_NAMES]);
    expect(first.manifest.omittedCategories.length).toBeGreaterThan(0);
    expect(Number.isFinite(first.metrics.calibration.ece)).toBe(true);
    const affinityIndex = first.featureNames.indexOf("affinity");
    const priceIndex = first.featureNames.indexOf("logPrice");
    expect(affinityIndex).toBeGreaterThan(0);
    for (const category of first.categories) {
      expect(first.model.weights[category]![affinityIndex]!).toBeGreaterThanOrEqual(0);
      expect(first.model.weights[category]![priceIndex]!).toBeLessThanOrEqual(0);
      expect(first.metrics.byCategory[category]).toBeDefined();
    }
    expect(first.metrics.bySplit["model-out"]).toBeDefined();
    expect(first.metrics.bySplit["family-out"]).toBeDefined();
    expect(first.metrics.bySplit["cluster-out"]).toBeDefined();
    expect(first.metrics.byLabelClass["weak-affinity"]).toBeDefined();
  });

  it("round-trips through the hash check and rejects a tampered weight", () => {
    const artifact = trainPrior(trainingInput());
    const parsed = parsePriorArtifact(serializePriorArtifact(artifact));
    expect(parsed.contentHash).toBe(artifact.contentHash);

    const tampered = JSON.parse(serializePriorArtifact(artifact)) as typeof artifact;
    const category = artifact.categories[0]!;
    tampered.model.weights[category]![0] = (tampered.model.weights[category]![0] ?? 0) + 1;
    expect(() => parsePriorArtifact(JSON.stringify(tampered))).toThrow(/contentHash mismatch/);
  });
});

describe("prior safety switch", () => {
  it("scores the better model higher and refuses to speak out of distribution", () => {
    const artifact = trainPrior(trainingInput());
    const query = queryFromText("```ts\nconst x = 1;\n```");
    const best = scoreCandidate(artifact, "code", query, featureVector(candidateFor(models[0]!, "code"), { promptTokens: 100 }));
    const weak = scoreCandidate(artifact, "code", query, featureVector(candidateFor(models[3]!, "code"), { promptTokens: 100 }));

    expect(best).not.toBeNull();
    expect(weak).not.toBeNull();
    expect(best!).toBeGreaterThanOrEqual(weak!);

    expect(
      priorDecision({
        artifact,
        category: "code",
        query: { ...query, promptTokens: artifact.ood.maxPromptTokens + 1 },
        topProbability: 0.9,
        secondProbability: 0.1,
      }).reason,
    ).toBe("ood_prompt_length");

    expect(
      priorDecision({
        artifact,
        category: "code",
        query: queryFromText(""),
        topProbability: 0.9,
        secondProbability: 0.1,
      }).reason,
    ).toBe("empty_prompt");

    expect(
      priorDecision({ artifact, category: "code", query, topProbability: 0.51, secondProbability: 0.5 }).reason,
    ).toBe("low_confidence");

    expect(
      priorDecision({ artifact, category: "code", query, topProbability: 0.9, secondProbability: 0.1 }),
    ).toMatchObject({ usePrior: true, reason: "ok" });

    expect(
      priorDecision({ artifact, category: "not-a-category", query, topProbability: 0.9, secondProbability: 0.1 }).reason,
    ).toBe("unknown_category");
  });
});
