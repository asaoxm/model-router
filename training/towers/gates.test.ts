import { describe, expect, it } from "vitest";
import { summarizeEvaluation } from "../eval/metrics";
import { admittedPanels, designSchema, headroomGate, panelCoverage } from "./gates";

const frozenHash = "a".repeat(64);
const pool = Array.from({ length: 8 }, (_, index) => `test/model-${index}`);
const design = designSchema.parse({
  version: "routerlm-wave-4-design-v1", freezeSha256: frozenHash, pool,
  labelClass: "objective", protocol: "fixed-v1", practicalGap: 0.05,
  minimumMatchedPrompts: 2, minimumMatchedFraction: 0.75,
});

describe("Wave 4 admission", () => {
  it("only inventories approved training and development and protects missing or conflicting cells", () => {
    const variants = [
      ["train", "licensed"], ["development", "licensed"], ["external-test", "licensed"],
      ["final-test", "licensed"], ["train", "unpinned"], ["train", "held"],
    ] as const;
    const prompts = variants.map(([split, dataset], index) => ({
      promptHash: String(index), cluster: String(index), split, text: "Example",
      references: [{ dataset, sourceId: String(index), use: "training" as const }],
    }));
    const rows = prompts.map((prompt) => ({
      promptHash: prompt.promptHash, dataset: prompt.references[0]!.dataset, modelId: pool[0]!,
      labelClass: "objective" as const, protocol: design.protocol, score: 0,
    }));
    const testData = {
      freeze: {
        version: "routerlm-data-v1" as const, dataSha256: frozenHash,
        catalog: { version: "test", snapshotSha256: frozenHash, overlaySha256: frozenHash },
        candidates: [], promptSplits: [], modelFamilyFolds: {},
        sources: [
          { dataset: "licensed", status: "training", license: "MIT", revision: "v1" },
          { dataset: "unpinned", status: "training", license: "MIT", revision: null },
          { dataset: "held", status: "external-evaluation", license: "MIT", revision: "v1" },
        ],
      },
      corpus: { prompts, outcomes: [
        ...rows, rows[0]!,
        { ...rows[0]!, modelId: pool[1]!, score: 0 },
        { ...rows[0]!, modelId: pool[1]!, score: 1 },
        { ...rows[0]!, modelId: pool[2]!, labelClass: "weak-affinity" as const },
      ] },
    };
    const panels = admittedPanels(testData, new Set(pool));
    expect(panels).toHaveLength(1);
    expect(panels[0]!.train).toEqual([rows[0]]);
    expect(panels[0]!.development).toEqual([rows[1]]);
    expect(panelCoverage(panels[0]!.train)).toEqual({ prompts: 1, models: 1, outcomes: 1, promptsWithEightModels: 0 });
  });

  it("requires common paired coverage and a positive, practically meaningful observed gap", () => {
    const rows = ["a", "b"].map((promptHash) => ({
      promptHash, cluster: promptHash, eligible: pool,
      scores: { [pool[0]!]: 0.7, [pool[1]!]: 0.8 },
      picks: { rules: [pool[0]!], smart: [pool[0]!] },
    }));
    const baselineNames = ["rules", "smart"];
    const options = { comparisonBaselines: baselineNames, bootstrapIterations: 20 };
    const summary = summarizeEvaluation(rows, baselineNames, options);
    expect(headroomGate(summary, design, baselineNames).passed).toBe(true);
    expect(headroomGate(summary, { ...design, practicalGap: 0.11 }, baselineNames).passed).toBe(false);
    expect(headroomGate(summary, design, ["rules", "smart", "knn"]).passed).toBe(false);
    const withMissing = summarizeEvaluation([...rows, { ...rows[0]!, promptHash: "c", cluster: "c", scores: {} }], baselineNames, options);
    expect(headroomGate(withMissing, design, baselineNames)).toMatchObject({ passed: false, commonRows: 2, commonFraction: 2 / 3 });
  });
});
