import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  checkOptimizerGate, optimizerGateSchema, parseRepairCases, parseVagueCases, scoreCase, summarizePromptEval, summarizeRepairEval,
} from "./prompt-eval";
import { baselineRewrite, type PromptRewrite } from "./prompt-optimize";

const cases = parseVagueCases(readFileSync("fixtures/vague-prompts.jsonl", "utf8"));

function rewrite(optimizedPrompt: string, clarifyingQuestion: string | null = null): PromptRewrite {
  return { optimizedPrompt, changes: [], clarifyingQuestion, source: "ollama", model: "qwen3.5:2b", notes: [] };
}

describe("vague-prompt fixture", () => {
  it("is balanced, unique and protects literals that appear in the prompt", () => {
    expect(new Set(cases.map((testCase) => testCase.id)).size).toBe(cases.length);
    expect(cases.filter((testCase) => testCase.needsQuestion)).toHaveLength(16);
    expect(cases.filter((testCase) => !testCase.needsQuestion)).toHaveLength(16);
    for (const testCase of cases) {
      for (const literal of testCase.protect ?? []) expect(testCase.prompt).toContain(literal);
    }
  });
});

describe("held-out vague-prompt fixture", () => {
  it("is balanced and shares no prompts with the development set", () => {
    const holdout = parseVagueCases(readFileSync("fixtures/vague-prompts-holdout.jsonl", "utf8"));
    expect(holdout.filter((testCase) => testCase.needsQuestion)).toHaveLength(8);
    expect(holdout.filter((testCase) => !testCase.needsQuestion)).toHaveLength(8);
    const development = new Set(cases.map((testCase) => testCase.prompt.toLowerCase()));
    expect(holdout.some((testCase) => development.has(testCase.prompt.toLowerCase()))).toBe(false);
  });
});

describe("prompt editor scoring", () => {
  it("credits a question on a vague draft and flags one on a complete draft", () => {
    const vague = cases.find((testCase) => testCase.id === "v03")!;
    const clear = cases.find((testCase) => testCase.id === "c11")!;
    expect(scoreCase(vague, rewrite(vague.prompt, "Who is the email to?"))).toMatchObject({ asked: true, preserved: true, changed: false });
    expect(scoreCase(clear, rewrite(clear.prompt, "Which season?"))).toMatchObject({ asked: true, needsQuestion: false });
  });

  it("fails a rewrite that drops a protected literal or invents a number", () => {
    const code = cases.find((testCase) => testCase.id === "c01")!;
    expect(scoreCase(code, rewrite("Write a Python date parser. Return only the code.")).preserved).toBe(false);
    const sum = cases.find((testCase) => testCase.id === "c05")!;
    expect(scoreCase(sum, rewrite("What is 17% of 2,340? Show 2 steps.")).preserved).toBe(false);
  });

  it("summarizes the basic editor with a template and honest rates", () => {
    const outcomes = cases.map((testCase) => scoreCase(testCase, baselineRewrite({ prompt: testCase.prompt })));
    const summary = summarizePromptEval(outcomes);
    expect(summary.cases).toBe(32);
    expect(summary.modelAnswered).toBe(0);
    // The basic editor only recognizes a few fixed phrases.
    expect(summary.questionRecall.count).toBeGreaterThan(0);
    expect(summary.questionRecall.count).toBeLessThan(16);
    expect(summary.needlessQuestions.count).toBe(0);
    expect(summary.preserved.count).toBe(32);
    expect(summary.text).toMatch(/^Asked a question on \d+\/16 \(\d+%\) vague drafts and 0\/16 \(0%\) complete ones\./);
  });
});

describe("optimizer gate", () => {
  const gate = optimizerGateSchema.parse(JSON.parse(readFileSync("fixtures/optimizer-gate.json", "utf8")));
  const outcome = (id: string, needsQuestion: boolean, asked: boolean) =>
    ({ id, needsQuestion, asked, preserved: true, changed: false, source: "ollama" as const });

  it("passes a good editor and names every miss of a bad one", () => {
    const good = summarizePromptEval([outcome("a", true, true), outcome("b", false, false)]);
    expect(checkOptimizerGate(gate, good, summarizeRepairEval([{ id: "r", usable: true, note: null }]))).toEqual([]);
    const bad = summarizePromptEval([outcome("a", true, false), outcome("b", false, true)]);
    expect(checkOptimizerGate(gate, bad, summarizeRepairEval([{ id: "r", usable: false, note: "x" }]))).toEqual([
      "Question recall on vague drafts is 0/1 (0%), below 70%.",
      "Needless questions are 1/1 (100%), above 20%.",
      "Usable fixes is 0/1 (0%), below 50%.",
    ]);
  });

  it("parses the repair cases, whose failures point at real examples", () => {
    const cases = parseRepairCases(readFileSync("fixtures/repair-cases.jsonl", "utf8"));
    expect(cases.length).toBeGreaterThanOrEqual(6);
    for (const testCase of cases) for (const failure of testCase.failures) expect(testCase.examples[failure.example]).toBeDefined();
  });
});
