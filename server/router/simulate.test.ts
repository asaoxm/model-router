import { describe, expect, it } from "vitest";
import type { RequestSample } from "../gateway/request-log";
import type { RouteAttempt } from "./plan";
import { MAX_SIM_GROUPS, groupSamples, simulateRouting } from "./simulate";

const features = (taskType: string, promptTokensEst = 10) =>
  ({ taskType, promptTokensEst, hasImages: false, hasTools: false, hasJsonSchema: false, maxTokens: null });

const sample = (id: string, taskType: string | null, overrides: Partial<RequestSample> = {}): RequestSample => ({
  id, at: 1, status: "ok", providerId: "p", requestedModel: "router/smart", servedModel: "acme/actual", latencyMs: 500,
  promptTokens: 100, completionTokens: 50, costPico: 1_000_000, features: taskType ? features(taskType) : null, ...overrides,
});

const attempt = (modelId: string, pico: number): RouteAttempt => ({
  endpointId: `e/${modelId}`, modelId, providerId: "p", upstreamModelId: modelId,
  pricing: { promptPico: pico, completionPico: pico * 2 }, contextLength: 1, supportedParameters: [], reason: null,
});

describe("routing simulator", () => {
  it("groups identical features and skips entries without them", () => {
    const { groups, skipped } = groupSamples([sample("a", "code"), sample("b", "code"), sample("c", "math"), sample("d", null)]);
    expect(groups.map((group) => [group.features.taskType, group.requests, group.promptTokens])).toEqual([["code", 2, 200], ["math", 1, 100]]);
    expect(skipped).toBe(1);
  });

  it("caps the number of planned groups", () => {
    const many = Array.from({ length: MAX_SIM_GROUPS + 5 }, (_, i) => sample(`s${i}`, null, { features: features("general", i + 1) }));
    expect(groupSamples(many).skipped).toBe(5);
  });

  it("prices each preset from recorded tokens, counts unroutable requests, and reports the model mix", () => {
    const samples = [sample("a", "code"), sample("b", "code"), sample("c", "math", { status: "error", costPico: 0 })];
    const result = simulateRouting({
      samples,
      presets: [{ id: "cheap", label: "Cheap", model: "router/cheapest" }, { id: "code-only", label: "Code only", model: "router/x" }],
      plan: (model, f) => (model === "router/cheapest" ? attempt("acme/tiny", 10) : f.taskType === "code" ? attempt("acme/coder", 100) : null),
      latency: (endpointId) => (endpointId === "e/acme/tiny" ? 300 : null),
    });

    expect(result.actual).toMatchObject({ costPico: 2_000_000, routable: 2, unroutable: 1, latencyMs: 500, topModels: [{ modelId: "acme/actual", share: 1 }] });
    const [cheap, codeOnly] = result.presets;
    // 300 prompt tokens x 10 + 150 completion tokens x 20.
    expect(cheap).toMatchObject({ costPico: 6_000, routable: 3, unroutable: 0, latencyMs: 300, latencyCoverage: 1 });
    // Only the two code requests route: 200 x 100 + 100 x 200.
    expect(codeOnly).toMatchObject({ costPico: 40_000, routable: 2, unroutable: 1, latencyMs: null, topModels: [{ modelId: "acme/coder", share: 1 }] });
    expect(result.notes[0]).toContain("No model was called");
  });
});
