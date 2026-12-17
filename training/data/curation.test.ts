import { describe, expect, it } from "vitest";
import { curateDataset, scrubPrompt, type OutcomeInput } from "./curation";

const objective: OutcomeInput = {
  dataset: "public", sourceId: "one", modelId: "example/open", family: "example-open",
  labelClass: "objective", protocol: "exact-v1", score: 1,
};

describe("RouterLM offline curation", () => {
  it("quarantines prompts with identifiers and removes their scores", () => {
    const draft = "Email exam@example.com or call (212) 555-0188.";
    expect(scrubPrompt(draft)).toEqual({ text: "Email [REDACTED_EMAIL] or call [REDACTED_PHONE].", changed: true });
    const result = curateDataset([{ dataset: "public", sourceId: "one", text: draft, use: "training" }], [objective]);
    expect(result.prompts).toEqual([]);
    expect(result.outcomes).toEqual([]);
    expect(result.stats).toMatchObject({ quarantinedPrompts: 1, excludedOutcomes: 1 });
  });

  it("keeps duplicates of a held-out question out of training and freezes model-family folds", () => {
    const prompts = [
      { dataset: "public", sourceId: "one", text: "Name the capital of Japan.", use: "training" as const },
      { dataset: "held", sourceId: "two", text: "  NAME the capital of Japan.  ", use: "external-evaluation" as const },
    ];
    const data = curateDataset(prompts, [objective, { ...objective, modelId: "example/sibling" }]);
    expect(data.prompts).toHaveLength(2);
    expect(new Set(data.prompts.map((row) => row.cluster)).size).toBe(1);
    expect(data.prompts.every((row) => row.split === "external-test")).toBe(true);
    expect(data.families["example/open"]).toEqual(data.families["example/sibling"]);
    expect(curateDataset(prompts.slice().reverse(), data.outcomes.map((row) => ({
      ...objective, modelId: row.modelId,
    })))).toEqual(data);
  });

  it("quarantines conflicting scalar scores and preserves an explicit zero", () => {
    const data = curateDataset([
      { dataset: "public", sourceId: "one", text: "What is two plus three?", use: "training" },
    ], [objective, { ...objective, score: 0.5 }, { ...objective, modelId: "example/another", score: 0 }]);
    expect(data.outcomes).toEqual([expect.objectContaining({ modelId: "example/another", score: 0 })]);
    expect(data.stats.excludedOutcomes).toBe(2);
  });
});
