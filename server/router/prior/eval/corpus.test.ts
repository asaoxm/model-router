import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CATEGORIES } from "../../../research/types";
import { CORPUS_VERSION, categoryCoverage, evaluationText, parseCorpus } from "./corpus";

const text = readFileSync(resolve(process.cwd(), "fixtures/router-prompts.jsonl"), "utf8");
const prompts = parseCorpus(text);

describe("committed router eval corpus", () => {
  it("is versioned and large enough to be a regression suite", () => {
    expect(CORPUS_VERSION).toBe("router-prompts.v1");
    expect(prompts.length).toBeGreaterThanOrEqual(180);
    expect(new Set(prompts.map((prompt) => prompt.id)).size).toBe(prompts.length);
  });

  it("covers every research category", () => {
    const coverage = categoryCoverage(prompts);
    for (const category of CATEGORIES) expect(coverage[category]).toBeGreaterThanOrEqual(12);
  });

  it("exercises every hard gate", () => {
    expect(prompts.filter((prompt) => prompt.hasImages).length).toBeGreaterThan(0);
    expect(prompts.filter((prompt) => prompt.hasTools).length).toBeGreaterThan(0);
    expect(prompts.filter((prompt) => (prompt.padTokens ?? 0) >= 100_000).length).toBeGreaterThan(0);
    expect(prompts.filter((prompt) => prompt.hasJsonSchema).length).toBeGreaterThan(0);
  });

  it("marks exactly the gate prompts as gates", () => {
    for (const prompt of prompts) {
      const gated = Boolean(prompt.hasImages || prompt.hasTools || prompt.hasJsonSchema || prompt.padTokens);
      expect(prompt.gates).toBe(gated);
    }
  });

  it("pads long prompts without changing the readable fixture", () => {
    const long = prompts.find((prompt) => prompt.padTokens)!;
    expect(evaluationText(long).length).toBeGreaterThan(long.text.length * 1_000);
  });
});
