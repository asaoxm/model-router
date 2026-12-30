import { describe, expect, it } from "vitest";
import { choosePicks, type PickInput } from "./picks";
import type { SmartRecommendation } from "./smart";

const option = (modelId: string, chance: number | null, extra: Partial<SmartRecommendation> = {}): SmartRecommendation => ({
  modelId, modelName: modelId, providerId: modelId.split("/")[0]!, providerName: "", configured: false, estimatedCostUsd: 1,
  evidence: "benchmark", reasoning: [], surface: "gateway", chance, points: 0, ...extra,
});
const local = option("qwen3.5:4b", 0.3, { providerId: "ollama", configured: true, estimatedCostUsd: 0 });
const opus = option("anthropic/claude-opus-5-6", 0.8);
const terra = option("openai/gpt-6.1-terra", 0.7);
const base: PickInput = { best: [opus, terra, local], value: [terra, opus, local], available: [local], isLocal: (id) => id === "ollama", localRunning: true, access: [] };
const ids = (input: PickInput) => choosePicks(input).picks.map((pick) => pick.option?.modelId ?? null);

describe("three picks", () => {
  it("names the best result, the best value and a free local model", () => {
    expect(ids(base)).toEqual([opus.modelId, terra.modelId, local.modelId]);
    expect(choosePicks(base).outside).toBeNull();
  });

  it("stays within what the user has, and says when something else is clearly better", () => {
    expect(ids({ ...base, access: ["chatgpt"] })).toEqual([terra.modelId, terra.modelId, local.modelId]);
    expect(choosePicks({ ...base, access: ["chatgpt"] }).outside?.modelId).toBe(opus.modelId);
    expect(choosePicks({ ...base, best: [option("anthropic/x", 0.74), terra], access: ["chatgpt"] }).outside).toBeNull();
    expect(ids({ ...base, access: ["local"] })).toEqual([local.modelId, local.modelId, local.modelId]);
    expect(ids({ ...base, access: ["keys"] })).toEqual([null, null, local.modelId]);
  });

  it("explains an empty pick", () => {
    const { picks } = choosePicks({ ...base, available: [], localRunning: false, access: ["gemini"] });
    expect(picks.map(({ note }) => note)).toEqual([
      "Nothing you can use fits this task.", "Nothing you can use fits this task.", "No local model is running. Start Ollama to get one.",
    ]);
    expect(choosePicks({ ...base, available: [] }).picks[2]?.note).toBe("None of the models on this computer can do this task.");
  });

  it("does not suggest a model of unknown price or ability when another fits", () => {
    expect(ids({ ...base, best: [option("a/plan-only", null, { estimatedCostUsd: null }), opus] })[0]).toBe(opus.modelId);
  });
});
