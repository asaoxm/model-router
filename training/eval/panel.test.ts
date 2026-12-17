import { describe, expect, it } from "vitest";
import { sha256 } from "../data/curation";
import { indexScores, verifyFreeze, type FrozenOutcome, type FrozenPrompt } from "./panel";

function frozen(text: string): FrozenPrompt {
  const promptHash = sha256(text);
  return {
    promptHash, cluster: promptHash, split: "external-test", text,
    references: [{ dataset: "test-panel", sourceId: promptHash, use: "external-evaluation" }],
  };
}

function artifacts(prompts: readonly FrozenPrompt[], outcomes: readonly FrozenOutcome[] = []) {
  const snapshot = "{}";
  const overlay = "{}";
  const corpus = JSON.stringify({ prompts, outcomes });
  const freeze = JSON.stringify({
    version: "routerlm-data-v1", dataSha256: sha256(corpus),
    catalog: { version: "test", snapshotSha256: sha256(snapshot), overlaySha256: sha256(overlay) },
    sources: [], candidates: [], modelFamilyFolds: {},
    promptSplits: prompts.map(({ text: _text, ...membership }) => membership),
  });
  return { freeze, corpus, snapshot, overlay };
}

describe("frozen evaluation inputs", () => {
  it("locks the corpus, catalog, and prompt split, and rejects cross-split clusters", () => {
    const sample = frozen("Sample question");
    const files = artifacts([sample]);
    expect(verifyFreeze(files).corpus.prompts).toEqual([sample]);
    expect(() => verifyFreeze({ ...files, snapshot: "{ }" })).toThrow("does not match");
    expect(() => verifyFreeze({ ...files, corpus: files.corpus + " " })).toThrow("does not match");
    const crossing = { ...frozen("Similar question"), cluster: sample.cluster, split: "train" } as const;
    expect(() => verifyFreeze(artifacts([sample, crossing]))).toThrow("crosses splits");
    expect(() => verifyFreeze(artifacts([{ ...sample, text: "Edited question" }]))).toThrow("Invalid prompt membership");
  });

  it("preserves real zero scores and rejects duplicate or out-of-pool cells", () => {
    const outcome: FrozenOutcome = {
      promptHash: frozen("Sample").promptHash, dataset: "test-panel", modelId: "sample/model", protocol: "v1",
      labelClass: "objective", score: 0,
    };
    const pool = new Set(["sample/model", "sample/unobserved"]);
    const scores = indexScores([outcome], pool).get(outcome.promptHash)!;
    expect(scores[outcome.modelId]).toBe(0);
    expect(Object.hasOwn(scores, "sample/unobserved")).toBe(false);
    expect(() => indexScores([outcome, outcome], pool)).toThrow("Ambiguous outcome");
    expect(() => indexScores([{ ...outcome, modelId: "sample/other" }], pool)).toThrow("outside the frozen");
  });
});
