import { describe, expect, it } from "vitest";
import { CatalogIndex } from "../catalog/index";
import { snapshotSchema, type CatalogEndpoint, type CatalogModel, type Provider } from "../catalog/schema";
import { fixedClock } from "../core/clock";
import { ProfileIndex } from "../research/index";
import type { ProfileEntry } from "../research/types";
import { FEATURE_NAMES } from "./learned/features";
import { createRanker, routerModelSchema } from "./learned/ranker";
import { defaultPolicy } from "./policy";
import { planRoute } from "./plan";
import type { RouteContext } from "./stages";

const fetchedAt = "2026-10-31T00:00:00.000Z";

function provider(id: string): Provider {
  return {
    id,
    name: id,
    kind: "openai-compatible",
    baseUrl: `https://${id}.example/v1`,
    auth: { scheme: "bearer", envVar: `${id.toUpperCase()}_API_KEY` },
    dataPolicy: { trainsOnData: false, retention: "none", zdr: true },
    quirks: {},
  };
}

function model(id: string, contextLength = 128_000): CatalogModel {
  return {
    id,
    name: id,
    author: id.split("/")[0]!,
    modalities: { input: ["text"], output: ["text"] },
    contextLength,
    sizeClass: "large",
    aliases: [],
  };
}

function endpoint(id: string, modelId: string, providerId: string, params: string[], prompt: number): CatalogEndpoint {
  return {
    id,
    modelId,
    providerId,
    upstreamModelId: modelId,
    pricing: { promptPico: prompt, completionPico: prompt * 3 },
    contextLength: 128_000,
    supportedParameters: params,
    status: "active",
    source: { name: "fixture", fetchedAt, confidence: "high" },
  };
}

const providers = [provider("p1"), provider("p2")];
const models = [model("acme/big"), model("acme/tools"), model("acme/mid")];
const endpoints = [
  endpoint("p1/big", "acme/big", "p1", ["temperature"], 5_000_000),
  endpoint("p1/tools", "acme/tools", "p1", ["tools", "temperature"], 1_000_000),
  endpoint("p2/tools", "acme/tools", "p2", ["tools", "temperature"], 2_000_000),
  endpoint("p2/mid", "acme/mid", "p2", ["temperature"], 800_000),
];

const catalog = CatalogIndex.fromSnapshot(
  snapshotSchema.parse({
    version: "fixture-learned",
    generatedAt: 0,
    source: { name: "fixture", url: "https://models.dev/api.json", license: "MIT", attribution: "test" },
    counts: { providers: providers.length, models: models.length, endpoints: endpoints.length },
    providers,
    models,
    endpoints,
  }),
);

function entry(id: string, affinity: number, tier: ProfileEntry["tier"] = "large"): ProfileEntry {
  return {
    id,
    tier,
    contextWindow: 128_000,
    inputPerMTok: 1,
    outputPerMTok: 3,
    modalities: { input: ["text"], output: ["text"] },
    features: ["tools"],
    knowledgeCutoff: null,
    openWeights: false,
    categories: { code: [affinity, 2], "tool-use": [affinity, 2], "general-chat": [affinity, 2] },
    routingHints: [],
  };
}

const research = ProfileIndex.fromData({
  version: "test-research",
  generatedAt: fetchedAt,
  counts: { models: 3, profiled: 3, measured: 3, vendors: 1 },
  models: {
    "acme/big": entry("acme/big", 0.95),
    "acme/tools": entry("acme/tools", 0.55),
    "acme/mid": entry("acme/mid", 0.4, "medium"),
  },
});

const weights = FEATURE_NAMES.map((name) => (name === "affinity" ? 5 : 0));
const artifact = routerModelSchema.parse({
  version: 1,
  trainedAt: fetchedAt,
  datasetHash: "test-ranker",
  featureNames: [...FEATURE_NAMES],
  categories: ["code", "tool-use", "general-chat"],
  weights: { code: weights, "tool-use": weights, "general-chat": weights },
  metrics: {
    models: 3,
    pairsTrained: 3,
    heldOutPairs: 0,
    pairwiseAccuracy: 1,
    heldOutAccuracy: 1,
    meanRegret: 0,
    top1WithinTolerance: 1,
    top1Accuracy: 1,
    top3Recall: 1,
  },
  notes: [],
});
const ranker = createRanker(artifact);

function context(overrides: Partial<RouteContext> = {}): RouteContext {
  return {
    catalog,
    policy: defaultPolicy(),
    configuredProviders: new Set(["p1", "p2"]),
    research,
    ranker,
    seed: 11,
    now: fixedClock(1_000_000).now(),
    ...overrides,
  };
}

const codeRequest = {
  model: "router/best",
  messages: [{ role: "user" as const, content: "```ts\nconst x = compute(a, b);\n```" }],
};

describe("learned routing", () => {
  it("predicts the highest-affinity model for the task, not the cheapest", () => {
    const plan = planRoute(codeRequest, context());
    expect(plan.attempts[0]!.modelId).toBe("acme/big");
    expect(plan.trace.sort).toBe("learned");
    expect(plan.trace.category).toBe("code");
    expect(plan.trace.ranking[0]).toMatchObject({ modelId: "acme/big", affinity: 0.95, evidence: 2 });
  });

  it("never lets the ranker override a hard constraint", () => {
    const plan = planRoute({ ...codeRequest, hasTools: true }, context());
    expect(plan.attempts.every((attempt) => attempt.modelId !== "acme/big")).toBe(true);
    expect(plan.attempts[0]!.modelId).toBe("acme/tools");
    expect(plan.trace.filtered.some((entry) => entry.endpointId === "p1/big")).toBe(true);
    expect(plan.trace.category).toBe("tool-use");
  });

  it("is deterministic for the same request, catalog and seed", () => {
    expect(planRoute(codeRequest, context())).toEqual(planRoute(codeRequest, context()));
  });

  it("leaves an explicit provider sort in charge when the caller asks for one", () => {
    const plan = planRoute(
      { ...codeRequest, provider: { sort: { by: "price", partition: "none" } } },
      context(),
    );
    expect(plan.trace.sort).toBe("price");
    expect(plan.trace.ranking).toEqual([]);
    expect(plan.attempts[0]!.endpointId).toBe("p2/mid");
  });

  it("falls back to the static default when no trusted ranker is loaded", () => {
    const plan = planRoute(codeRequest, context({ ranker: undefined, research: undefined }));
    expect(plan.trace.sort).toBe("default");
    expect(plan.trace.notes.join(" ")).toContain("no ranker/research artifact");
  });

  it("applies the utility preset to the learned ordering", () => {
    const cheapPolicy = defaultPolicy();
    cheapPolicy.defaults.utility = "cheapest";
    const cheap = planRoute(codeRequest, context({ policy: cheapPolicy }));
    expect(cheap.trace.utility).toBe("cheapest");
    expect(cheap.attempts[0]!.modelId).toBe("acme/mid");

    const qualityPolicy = defaultPolicy();
    qualityPolicy.defaults.utility = "quality";
    const quality = planRoute(codeRequest, context({ policy: qualityPolicy }));
    expect(quality.trace.utility).toBe("quality");
    expect(quality.attempts[0]!.modelId).toBe("acme/big");
  });

  it("rejects a learned policy when the artifact is missing", () => {
    const policy = defaultPolicy();
    policy.defaults.strategy = "learned";
    const plan = planRoute({ model: "acme/tools" }, context({ policy, ranker: undefined, research: undefined }));
    expect(plan.trace.sort).toBe("default");
    expect(plan.trace.notes.join(" ")).toContain("Learned ordering requested");
  });
});
