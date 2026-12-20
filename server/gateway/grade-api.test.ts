import { describe, expect, it } from "vitest";
import { CatalogIndex } from "../catalog/index";
import { snapshotSchema, type CatalogEndpoint, type CatalogModel, type Provider } from "../catalog/schema";
import { fixedClock } from "../core/clock";
import { defaultPolicy } from "../router/policy";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { errorResponseBody } from "../core/errors";
import { chooseGrader, createPromptTestApi } from "./prompt-test-api";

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

const routing = { catalog, policy: defaultPolicy(), configuredProviders: new Set(["small", "big"]) };

describe("AI grader for Compare top 3", () => {
  it("never chooses one of the compared models", () => {
    expect(chooseGrader(routing, "Q?", new Set(["acme/mini"]), 0)).toEqual({ modelId: "acme/max", providerId: "big" });
    expect(chooseGrader(routing, "Q?", new Set(["acme/max"]), 0)?.modelId).toBe("acme/mini");
    expect(chooseGrader(routing, "Q?", new Set(["acme/max", "acme/mini"]), 0)).toBeNull();
  });

  it("grades through the executor and returns the cost, or says why it can't", async () => {
    const executor = {
      execute: async () => ({ output: '{"best": "A", "reason": "Correct."}', finishReason: "stop", servedModel: "acme/max", ttfbMs: 1, totalMs: 1, tokensIn: 1, tokensOut: 1, costPico: 1_000_000 }),
    };
    const app = new Hono();
    app.route("/", createPromptTestApi({ routing, executor, now: () => 0 }));
    app.onError((error, c) => {
      const { status, body } = errorResponseBody(error);
      return c.json(body, status as ContentfulStatusCode);
    });
    const grade = (modelIds: string[]) => app.request("/admin/api/playground/grade", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "Q?", answers: modelIds.map((modelId, index) => ({ id: `col${index}`, modelId, content: `answer ${index}` })) }),
    });
    const ok = await grade(["acme/mini", "x/other"]);
    expect(ok.status).toBe(200);
    // Both orders show the same answer first only if it is the same answer; here "A" flips with the order, so no pick.
    expect(await ok.json()).toMatchObject({ winnerId: null, graderModel: "acme/max", costUsd: 0.000002, budgetUsd: 0.02 });
    const none = await grade(["acme/mini", "acme/max"]);
    expect(none.status).toBe(409);
  });
});
