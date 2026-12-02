import { describe, expect, it } from "vitest";
import { fixedClock } from "../core/clock";
import type { BenchTask } from "./core/schemas";
import { createJudgeRunner, createPairwiseJudge, type JudgeExecResult } from "./judge";

const clock = fixedClock(1_700_000_000_000);

function task(overrides: Partial<BenchTask> = {}): BenchTask {
  return {
    id: "t1",
    suiteId: "s",
    index: 0,
    category: "general",
    messages: [{ role: "user", content: "What is 2+2?" }],
    scorer: { kind: "judge", rubricId: "correctness" },
    expected: "4",
    ...overrides,
  };
}

function reply(output: string, costPico = 10): JudgeExecResult {
  return { output, costPico, tokensIn: 5, tokensOut: 5 };
}

const valid = JSON.stringify({ score: 5, pass: true, rationale: "Correct." });

describe("judge runner", () => {
  it("calls the model at temperature 0 and maps its score", async () => {
    const calls: { temperature: number; model: string }[] = [];
    const judge = createJudgeRunner({
      clock,
      execute: async (input) => {
        calls.push({ temperature: input.temperature, model: input.model });
        return reply(valid, 25);
      },
    });
    const result = await judge(task(), "4", "judge/model");
    expect(calls).toEqual([{ temperature: 0, model: "judge/model" }]);
    expect(result).toMatchObject({ score: 5, rationale: "Correct.", costPico: 25, judgeModel: "judge/model" });
  });

  it("retries a malformed reply once and counts both calls' cost", async () => {
    let calls = 0;
    const judge = createJudgeRunner({
      clock,
      execute: async () => {
        calls++;
        return calls === 1 ? reply("not json", 7) : reply(valid, 11);
      },
    });
    const result = await judge(task(), "4", "judge/model");
    expect(calls).toBe(2);
    expect(result.costPico).toBe(18);
  });

  it("retries a retryable provider error, then fails with its message", async () => {
    let calls = 0;
    const judge = createJudgeRunner({
      clock,
      retries: 1,
      execute: async () => {
        calls++;
        return { ...reply("", 3), error: { message: "upstream 503", retryable: true } };
      },
    });
    await expect(judge(task(), "4", "judge/model")).rejects.toThrow("upstream 503");
    expect(calls).toBe(2);
  });

  it("refuses an unknown rubric before calling anything", async () => {
    let called = false;
    const judge = createJudgeRunner({
      clock,
      execute: async () => {
        called = true;
        return reply(valid);
      },
    });
    await expect(judge(task({ scorer: { kind: "judge", rubricId: "nope" } }), "4", "m")).rejects.toThrow("Unknown rubric");
    expect(called).toBe(false);
  });
});

describe("pairwise judge", () => {
  const pair = { task: task(), answerA: "alpha", answerB: "beta", judgeModel: "judge/model", rubricId: "correctness" };

  it("asks both presentation orders and neutralizes a position bias", async () => {
    const calls: string[] = [];
    const judge = createPairwiseJudge({
      clock,
      execute: async (input) => {
        calls.push(input.messages[1]!.content);
        return reply(JSON.stringify({ winner: "A", rationale: "A is better." }), 10);
      },
    });

    const result = await judge(pair);

    // The grader always picked the first answer; averaging both orders is a tie.
    expect(result).toEqual({ outcome: "tie", costPico: 20 });
    expect(calls).toHaveLength(2);
    expect(calls[1]).toContain("ANSWER A:\nbeta");
    expect(calls[1]).toContain("ANSWER B:\nalpha");
  });

  it("returns the answer that wins in both orders", async () => {
    const judge = createPairwiseJudge({
      clock,
      execute: async (input) => {
        const prompt = input.messages[1]!.content;
        const winner = prompt.includes("ANSWER A:\nbeta") ? "A" : "B";
        return reply(JSON.stringify({ winner, rationale: "beta is clearer." }));
      },
    });

    await expect(judge(pair)).resolves.toMatchObject({ outcome: "second" });
  });

  it("refuses an unknown rubric before calling the model", async () => {
    let called = false;
    const judge = createPairwiseJudge({
      clock,
      execute: async () => {
        called = true;
        return reply("{}");
      },
    });
    await expect(judge({ ...pair, rubricId: "nope" })).rejects.toThrow("Unknown rubric");
    expect(called).toBe(false);
  });
});
