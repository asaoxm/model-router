import { describe, expect, it } from "vitest";
import type { BenchExecutor } from "../bench/engine/engine";
import { bestOfMessages, parseBestOf, runBestOf } from "./best-of";

const answers = [
  { id: "a", content: "Paris is the capital of France." },
  { id: "b", content: "Lyon." },
  { id: "c", content: "I think it is Paris." },
];

/** A grader that always prefers the answer containing `favourite`, or the first one shown when `positional`. */
function grader(behave: { favourite?: string; positional?: boolean; costPico?: number }): BenchExecutor & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    execute: async (request) => {
      const user = request.messages.at(-1)!.content;
      calls.push(user);
      const shown = [...user.matchAll(/Answer ([A-D]):\n([^\n]*)/g)].map((match) => ({ label: match[1]!, text: match[2]! }));
      const best = behave.positional ? shown[0]! : shown.find((entry) => entry.text.includes(behave.favourite ?? "")) ?? shown[0]!;
      return {
        output: `{"best": "${best.label}", "reason": "It names the capital correctly."}`, finishReason: "stop", servedModel: "g",
        ttfbMs: 1, totalMs: 1, tokensIn: 50, tokensOut: 10, costPico: behave.costPico ?? 7,
      };
    },
  };
}

describe("best of N with an AI grader", () => {
  it("picks the answer the grader prefers in both orders, and reports the cost of both calls", async () => {
    const run = grader({ favourite: "capital of France" });
    const result = await runBestOf({ prompt: "Capital of France?", answers, grader: { modelId: "big/judge", providerId: "p" } }, run);
    expect(result).toMatchObject({ winnerId: "a", graderModel: "big/judge", rationale: "It names the capital correctly.", costPico: 14 });
    expect(run.calls).toHaveLength(2);
    expect(run.calls[0]!.indexOf("Paris is the capital")).toBeLessThan(run.calls[0]!.indexOf("Lyon."));
    expect(run.calls[1]!.indexOf("Paris is the capital")).toBeGreaterThan(run.calls[1]!.indexOf("Lyon."));
  });

  it("gives no pick when the grader only favours a position", async () => {
    const result = await runBestOf({ prompt: "Capital of France?", answers, grader: { modelId: "g", providerId: "p" } }, grader({ positional: true }));
    expect(result.winnerId).toBeNull();
    expect(result.rationale).toContain("no clear best");
  });

  it("parses the reply strictly", () => {
    expect(parseBestOf('Sure! {"best": "b", "reason": "Shorter."}', 3)).toEqual({ best: 1, reason: "Shorter." });
    expect(parseBestOf('{"best": "tie", "reason": "Same."}', 2)).toEqual({ best: "tie", reason: "Same." });
    expect(() => parseBestOf('{"best": "D"}', 3)).toThrow("does not exist");
    expect(() => parseBestOf("A is best", 3)).toThrow("JSON");
  });

  it("labels every answer and asks for JSON", () => {
    const [system, user] = bestOfMessages("Q?", answers);
    expect(system!.content).toContain('"best": one of A, B, C or "tie"');
    expect(user!.content).toContain("Answer C:\nI think it is Paris.");
  });
});
