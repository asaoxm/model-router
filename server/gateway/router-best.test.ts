/**
 * End-to-end check for `router/best`: the HTTP chat route must let the prompt's
 * classifier features pick the model, not a static default. Two models with
 * opposite code/math strengths and a ranker that only looks at affinity make the
 * expected winner unambiguous.
 */
import { describe, expect, it } from "vitest";
import { CatalogIndex } from "../catalog/index";
import { snapshotSchema, type CatalogEndpoint, type CatalogModel, type Provider } from "../catalog/schema";
import { fixedClock } from "../core/clock";
import { MemoryAdminStore } from "./admin-store";
import { ProfileIndex } from "../research/index";
import type { ProfileEntry } from "../research/types";
import { FEATURE_NAMES } from "../router/learned/features";
import { createRanker, routerModelSchema } from "../router/learned/ranker";
import { defaultPolicy } from "../router/policy";
import { createChatApi } from "./chat";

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

function model(id: string): CatalogModel {
  return {
    id,
    name: id,
    author: id.split("/")[0]!,
    modalities: { input: ["text"], output: ["text"] },
    contextLength: 128_000,
    sizeClass: "large",
    aliases: [],
  };
}

function endpoint(id: string, modelId: string): CatalogEndpoint {
  return {
    id,
    modelId,
    providerId: "p1",
    upstreamModelId: modelId,
    pricing: { promptPico: 1_000_000, completionPico: 3_000_000 },
    contextLength: 128_000,
    supportedParameters: ["temperature"],
    status: "active",
    source: { name: "fixture", fetchedAt, confidence: "high" },
  };
}

const providers = [provider("p1")];
const models = [model("acme/code-strong"), model("acme/math-strong")];
const endpoints = [endpoint("p1/code", "acme/code-strong"), endpoint("p1/math", "acme/math-strong")];

const catalog = CatalogIndex.fromSnapshot(
  snapshotSchema.parse({
    version: "fixture-router-best",
    generatedAt: 0,
    source: { name: "fixture", url: "https://models.dev/api.json", license: "MIT", attribution: "test" },
    counts: { providers: 1, models: 2, endpoints: 2 },
    providers,
    models,
    endpoints,
  }),
);

function entry(id: string, code: number, math: number): ProfileEntry {
  return {
    id,
    tier: "large",
    contextWindow: 128_000,
    inputPerMTok: 1,
    outputPerMTok: 3,
    modalities: { input: ["text"], output: ["text"] },
    features: [],
    knowledgeCutoff: null,
    openWeights: false,
    categories: { code: [code, 2], math: [math, 2], "general-chat": [0.5, 2] },
    routingHints: [],
  };
}

const research = ProfileIndex.fromData({
  version: "test-research",
  generatedAt: fetchedAt,
  counts: { models: 2, profiled: 2, measured: 2, vendors: 1 },
  models: {
    "acme/code-strong": entry("acme/code-strong", 0.95, 0.1),
    "acme/math-strong": entry("acme/math-strong", 0.1, 0.95),
  },
});

const weights = FEATURE_NAMES.map((name) => (name === "affinity" ? 5 : 0));
const ranker = createRanker(
  routerModelSchema.parse({
    version: 1,
    trainedAt: fetchedAt,
    datasetHash: "test-router-best",
    featureNames: [...FEATURE_NAMES],
    categories: ["code", "math", "general-chat"],
    weights: { code: weights, math: weights, "general-chat": weights },
    metrics: {
      models: 2,
      pairsTrained: 1,
      heldOutPairs: 0,
      pairwiseAccuracy: 1,
      heldOutAccuracy: 1,
      meanRegret: 0,
      top1WithinTolerance: 1,
      top1Accuracy: 1,
      top3Recall: 1,
    },
    notes: [],
  }),
);

function api() {
  const clock = fixedClock(1_000);
  return createChatApi({
    routing: {
      catalog,
      policy: defaultPolicy(),
      configuredProviders: new Set(["p1"]),
      research,
      ranker,
    },
    clock,
    admin: new MemoryAdminStore(clock),
    keyFor: () => "test-key",
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          id: "up-1",
          choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 4, completion_tokens: 1 },
        }),
        { headers: { "content-type": "application/json" } },
      ),
  });
}

async function route(prompt: string): Promise<{ model: string; provider: string }> {
  const response = await api().request("/api/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "router/best", messages: [{ role: "user", content: prompt }] }),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as { model: string; provider: string };
}

describe("router/best end to end", () => {
  it("picks the code-strong model for a coding prompt", async () => {
    const body = await route("```ts\nfunction merge(a, b) { const out = []; return out; }\n```\nFix the bug.");
    expect(body.model).toBe("acme/code-strong");
  });

  it("picks the math-strong model for a math prompt", async () => {
    const body = await route(
      "Prove the theorem and derive the integral: solve the equation ∫ x^2 dx = 0 with probability 1.",
    );
    expect(body.model).toBe("acme/math-strong");
  });

  it("still refuses an unknown concrete model", async () => {
    const response = await api().request("/api/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "acme/nope", messages: [{ role: "user", content: "hi" }] }),
    });
    expect(response.status).toBe(404);
  });
});
