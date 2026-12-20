import { describe, expect, it } from "vitest";
import { CatalogIndex } from "../catalog/index";
import { snapshotSchema, type CatalogEndpoint, type CatalogModel, type Provider } from "../catalog/schema";
import { fixedClock } from "../core/clock";
import { defaultPolicy } from "../router/policy";
import { MemoryRequestLog } from "./request-log";
import { createSimulateApi } from "./simulate-api";

const fetchedAt = "2026-10-31T00:00:00.000Z";

const provider = (id: string): Provider => ({
  id, name: id, kind: "openai-compatible", baseUrl: `https://${id}.example/v1`,
  auth: { scheme: "bearer", envVar: `${id.toUpperCase()}_API_KEY` },
  dataPolicy: { trainsOnData: false, retention: "none", zdr: true }, quirks: {},
});
const model = (id: string, sizeClass: CatalogModel["sizeClass"]): CatalogModel => ({
  id, name: id, author: "acme", modalities: { input: ["text"], output: ["text"] }, contextLength: 128_000, sizeClass, aliases: [],
});
const endpoint = (modelId: string, providerId: string, pico: number): CatalogEndpoint => ({
  id: `${providerId}/${modelId}`, modelId, providerId, upstreamModelId: modelId, pricing: { promptPico: pico, completionPico: pico },
  contextLength: 128_000, supportedParameters: ["temperature", "response_format"], status: "active", source: { name: "fixture", fetchedAt, confidence: "high" },
});

const catalog = CatalogIndex.fromSnapshot(snapshotSchema.parse({
  version: "fixture-cascade", generatedAt: 0,
  source: { name: "fixture", url: "https://models.dev/api.json", license: "MIT", attribution: "test" },
  counts: { providers: 2, models: 2, endpoints: 2 },
  providers: [provider("small"), provider("big")],
  models: [model("acme/mini", "small"), model("acme/max", "large")],
  endpoints: [endpoint("acme/mini", "small", 1_000), endpoint("acme/max", "big", 9_000)],
}));

describe("POST /admin/api/routing/simulate", () => {
  it("replays logged features under each preset with no model calls", async () => {
    const requestLog = new MemoryRequestLog();
    const features = { taskType: "general", promptTokensEst: 12, hasImages: false, hasTools: false, hasJsonSchema: false, maxTokens: null };
    for (let i = 0; i < 3; i++) {
      await requestLog.saveRequestLog({
        id: `r${i}`, at: 900_000 + i, requestedModel: "router/large", servedModel: "acme/max", providerId: "big", providerName: "big",
        latencyMs: 800, promptTokens: 10, completionTokens: 10, costUsd: 180_000 / 1e12, status: "ok", retried: false, attempts: [],
        trace: null, prompt: null, response: null, features,
      });
    }
    const app = createSimulateApi({
      routing: { catalog, policy: defaultPolicy(), configuredProviders: new Set(["small", "big"]) },
      requestLog, clock: fixedClock(1_000_000),
    });
    const response = await app.request("/admin/api/routing/simulate", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(response.status).toBe(200);
    const result = (await response.json()) as { simulated: number; actual: { costPico: number }; presets: Array<{ id: string; costPico: number; topModels: Array<{ modelId: string }> }> };
    expect(result.simulated).toBe(3);
    expect(result.actual.costPico).toBe(540_000);
    const cheapest = result.presets.find((row) => row.id === "cheapest")!;
    // 30 prompt + 30 completion tokens at 1,000 pico on the small model.
    expect(cheapest).toMatchObject({ costPico: 60_000, topModels: [{ modelId: "acme/mini" }] });
    expect(result.presets.find((row) => row.id === "large")!.topModels[0]!.modelId).toBe("acme/max");
  });
});
