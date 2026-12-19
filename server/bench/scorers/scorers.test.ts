import { describe, expect, it } from "vitest";
import { scoreExact, scoreContains, scoreRegex } from "./simple";
import { extractNumber, scoreNumeric } from "./numeric";
import { scoreChoice } from "./choice";
import { scoreJsonSchema } from "./json-schema";
import { buildJudgeMessages, judgeGuard, JudgeParseError, parseJudgeOutput, pairwiseOutcome } from "./judge";
import type { BenchTask } from "../core/schemas";
import { runCode } from "./local/code-exec";

const task = (overrides: Partial<BenchTask> = {}): BenchTask => ({
  id: "t",
  suiteId: "s",
  index: 0,
  category: "general",
  messages: [{ role: "user", content: "q" }],
  scorer: { kind: "none" },
  ...overrides,
});

describe("exact", () => {
  it.each([
    ["Paris", " paris ", 1],
    ["Paris", "PARIS.", 1],
    ["an apple", "Apple", 1],
    ["42", "42", 1],
    ["Paris", "The city is Paris.", 0],
    ["", "", 0],
  ])("expected %s vs %s scores %i", (expected, output, score) => {
    expect(scoreExact(expected, output).score).toBe(score);
  });
});

describe("contains and regex", () => {
  it("matches text and respects case sensitivity", () => {
    expect(scoreContains("activation energy", "The activation energy is 12 kJ.", false).score).toBe(1);
    expect(scoreContains("Activation", "the activation energy", true).score).toBe(0);
    expect(scoreContains("activation", "the activation energy", true).score).toBe(1);
  });

  it("rejects an invalid pattern without throwing", () => {
    const result = scoreRegex("([", "", "anything");
    expect(result.score).toBe(0);
    expect(String(result.detail.reason)).toContain("not a valid");
  });

  it("does not let a global pattern leak state between calls", () => {
    expect(scoreRegex("ok", "g", "ok").score).toBe(1);
    expect(scoreRegex("ok", "g", "ok").score).toBe(1);
  });
});

describe("numeric", () => {
  it.each([
    ["#### 1,234", 1234],
    ["\\boxed{12}", 12],
    ["The total is 1,234.50 dollars.", 1234.5],
    ["We compute 3 + 4 = 7, so the answer is 7.", 7],
    ["negative: -12", -12],
    ["no digits here", null],
    ["", null],
  ])("extracts %s -> %s", (output, expected) => {
    expect(extractNumber(output)).toBe(expected);
  });

  it("prefers the final boxed answer over intermediate arithmetic", () => {
    expect(scoreNumeric(42, "3 * 14 = 42. \\boxed{42}").score).toBe(1);
    expect(scoreNumeric(9, "3 * 14 = 42. \\boxed{42}").score).toBe(0);
  });

  it("supports tolerance and rejects a missing number", () => {
    expect(scoreNumeric(3.14, "approximately 3.14159", 0.01).score).toBe(1);
    expect(scoreNumeric(3.14, "approximately 3.2", 0.01).score).toBe(0);
    expect(scoreNumeric(4, "I cannot solve this.").score).toBe(0);
  });

  it("fails cleanly when the expected answer is not numeric", () => {
    expect(scoreNumeric("forty two", "42").score).toBe(0);
  });
});

describe("choice", () => {
  it.each([
    ["B", "Answer: B", 1],
    ["C", "The answer is (C).", 1],
    ["A", "A", 1],
    ["D", "I think B or C", 0],
    ["B", "I think B or C", 0],
    ["B", "Answer: B or C", 0],
    ["B", "Answer: B. Because the others are wrong.", 1],
    ["A", "", 0],
    ["B", "(D)", 0],
  ])("expected %s vs %s scores %i", (expected, output, score) => {
    expect(scoreChoice(expected, output).score).toBe(score);
  });

  it("accepts zero- and one-based numeric expected answers", () => {
    expect(scoreChoice(1, "Answer: B").score).toBe(1);
    expect(scoreChoice(0, "Answer: A").score).toBe(1);
  });
});

describe("json-schema", () => {
  const schema = {
    type: "object",
    required: ["name", "count"],
    additionalProperties: false,
    properties: { name: { type: "string", minLength: 2 }, count: { type: "integer", minimum: 1 } },
  };

  it("accepts valid JSON, with or without a fence", () => {
    expect(scoreJsonSchema(schema, '{"name":"ok","count":2}').score).toBe(1);
    expect(scoreJsonSchema(schema, 'Here you go:\n```json\n{"name":"ok","count":2}\n```').score).toBe(1);
  });

  it("rejects invalid JSON and schema violations", () => {
    expect(scoreJsonSchema(schema, '{"name":"ok"').score).toBe(0);
    expect(scoreJsonSchema(schema, '{"name":"o","count":2}').score).toBe(0);
    expect(scoreJsonSchema(schema, '{"name":"ok","count":0}').score).toBe(0);
    expect(scoreJsonSchema(schema, '{"name":"ok","count":2,"extra":1}').score).toBe(0);
    expect(scoreJsonSchema(schema, '{"name":"ok","count":2.5}').score).toBe(0);
  });
});

describe("judge", () => {
  it("parses the fixed JSON shape, including a fenced block", () => {
    expect(parseJudgeOutput('```json\n{"score":4,"pass":true,"rationale":"Mostly right."}\n```')).toEqual({
      score: 4,
      pass: true,
      rationale: "Mostly right.",
    });
  });

  it.each([
    ["not json"],
    ['{"score":6,"pass":true,"rationale":"x"}'],
    ['{"score":3.5,"pass":true,"rationale":"x"}'],
    ['{"score":3,"pass":"yes","rationale":"x"}'],
    ['{"score":3,"pass":true,"rationale":""}'],
  ])("rejects malformed grader output: %s", (text) => {
    expect(() => parseJudgeOutput(text)).toThrow(JudgeParseError);
  });

  it("refuses self-grading unless explicitly allowed", () => {
    const candidates = [{ kind: "model" as const, modelId: "a/b" }];
    expect(judgeGuard("a/b", candidates, false).ok).toBe(false);
    expect(judgeGuard("a/b", candidates, true).ok).toBe(true);
    expect(judgeGuard("c/d", candidates, false).ok).toBe(true);
  });

  it("includes the expected answer and rubric in the prompt", () => {
    const messages = buildJudgeMessages({
      rubricId: "correctness",
      task: [{ role: "user", content: "2+2?" }],
      expected: 4,
      output: "4",
    });
    expect(messages[0]!.content).toContain("strict benchmark grader");
    expect(messages[1]!.content).toContain("EXPECTED ANSWER: 4");
    expect(messages[1]!.content).toContain("CANDIDATE ANSWER:\n4");
  });

  it("averages position bias by flipping the presentation order", () => {
    expect(pairwiseOutcome("A", false)).toBe("first");
    expect(pairwiseOutcome("A", true)).toBe("second");
    expect(pairwiseOutcome("tie", false)).toBe("tie");
  });
});

describe("local code execution", () => {
  it("runs passing tests", async () => {
    const result = await runCode("function add(a, b) { return a + b; }", "if (add(2, 2) !== 4) throw new Error('bad');");
    expect(result).toMatchObject({ passed: true, timedOut: false });
  }, 10_000);

  it("reports a failing assertion with the message", async () => {
    const result = await runCode("function add(a, b) { return a - b; }", "if (add(2, 2) !== 4) throw new Error('expected 4');");
    expect(result.passed).toBe(false);
    expect(result.message).toContain("expected 4");
  }, 10_000);

  it("kills runaway code at the timeout", async () => {
    const result = await runCode("while (true) {}", "", { timeoutMs: 250 });
    expect(result.passed).toBe(false);
    expect(result.timedOut).toBe(true);
  }, 10_000);

  it("uses the task only through its arguments", async () => {
    expect(task().id).toBe("t");
  });
});

describe("accent folding (scorer version 2)", () => {
  it("matches answers that differ only by Latin accents", () => {
    expect(scoreExact("Brasília", "BRASILIA").score).toBe(1);
    expect(scoreExact("Brasilia", "Brasília.").score).toBe(1);
    expect(scoreExact("café", "Cafe").score).toBe(1);
    expect(scoreContains("sao paulo", "The capital is São Paulo").score).toBe(1);
    // Still wrong answers.
    expect(scoreExact("Brasília", "BRASIL").score).toBe(0);
  });

  it("keeps marks that change meaning in other scripts", () => {
    // Devanagari vowel signs and Japanese voicing marks are not accents.
    expect(scoreExact("किताब", "कताब").score).toBe(0);
    expect(scoreExact("किताब", "किताब").score).toBe(1);
    expect(scoreExact("が", "か").score).toBe(0);
    // Korean syllables decompose under NFKD and must come back intact.
    expect(scoreExact("서울", "서울").score).toBe(1);
  });

  it("leaves case-sensitive contains untouched", () => {
    expect(scoreContains("Brasilia", "Brasília", true).score).toBe(0);
  });
});

describe("JSON constants (scorer version 3)", () => {
  it("compares objects deeply, ignoring key order, and reads arrays", async () => {
    const { scoreJsonSchema, extractJson } = await import("./json-schema");
    expect(scoreJsonSchema({ const: { a: 1, b: [1, { c: 2 }] } }, 'Sure: {"b": [1, {"c": 2}], "a": 1}').score).toBe(1);
    expect(scoreJsonSchema({ const: { a: 1 } }, '{"a": 1, "extra": true}').score).toBe(0);
    expect(scoreJsonSchema({ const: [1, 2] }, "Result: [1, 2]").score).toBe(1);
    expect(scoreJsonSchema({ const: [1, 2] }, "[2, 1]").score).toBe(0);
    expect(extractJson('[{"a": 1}]')).toEqual([{ a: 1 }]);
  });
});
