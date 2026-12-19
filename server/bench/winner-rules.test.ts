import { describe, expect, it } from "vitest";
import { defaultPolicy } from "../router/policy";
import type { BenchItem, BenchTask } from "./core/schemas";
import { applyWinnerRules, winnerEligibility, type WinnerRule } from "./winner-rules";

const tasks = Array.from({ length: 10 }, (_, index) => ({ id: `t${index}`, scorer: { kind: "exact" } }) as unknown as BenchTask);
/** `passes(i)` says whether the candidate passed task i. */
const items = (key: string, passes: (index: number) => boolean) => tasks.map((task, index) => ({
  id: `${key}:${task.id}`, taskId: task.id, candidateKey: key, state: "done", score: passes(index) ? 1 : 0, costPico: 0, judgeCostPico: 0,
}) as unknown as BenchItem);

describe("routing rules from benchmark winners", () => {
  it("allows a model clearly better than every other candidate, after Holm", () => {
    const result = winnerEligibility({
      items: [...items("model:a", () => true), ...items("model:b", () => false), ...items("model:c", (i) => i < 1)],
      tasks, candidateKeys: ["model:a", "model:b", "model:c"], winnerKey: "model:a",
    });
    expect(result.eligible).toBe(true);
    expect(result.comparisons.map((entry) => [entry.other, entry.tasks])).toEqual([["b", 10], ["c", 10]]);
    expect(result.reason).toMatch(/clearly better than every other candidate/);
  });

  it("refuses when any comparison is unclear, or the winner is a router", () => {
    const close = winnerEligibility({
      items: [...items("model:a", () => true), ...items("model:b", () => false), ...items("model:c", (i) => i < 7)],
      tasks, candidateKeys: ["model:a", "model:b", "model:c"], winnerKey: "model:a",
    });
    expect(close.eligible).toBe(false);
    expect(close.reason).toBe("a is not clearly better than c in this run. Add tasks or run again before routing on it.");
    expect(winnerEligibility({ items: [], tasks, candidateKeys: ["router:auto", "model:b"], winnerKey: "router:auto" }).eligible).toBe(false);
  });

  it("puts the newest rule per task type in front of the loaded rules, and replaces earlier winner rules", () => {
    const base = { ...defaultPolicy(), rules: [{ name: "mine", when: { taskType: ["code" as const] }, use: { chain: ["x/y"] } }] };
    const rule = (id: string, createdAt: number, taskType: WinnerRule["taskType"], modelId: string): WinnerRule =>
      ({ id, createdAt, runId: "run", taskType, modelId, evidence: "" });
    const once = applyWinnerRules(base, [rule("old", 1, "code", "m/old"), rule("new", 2, "code", "m/new"), rule("math", 3, "math", "m/math")]);
    expect(once.rules.map((entry) => [entry.name, entry.use.chain[0]])).toEqual([
      ["benchmark-winner:math", "m/math"], ["benchmark-winner:new", "m/new"], ["mine", "x/y"],
    ]);
    expect(applyWinnerRules(once, []).rules.map((entry) => entry.name)).toEqual(["mine"]);
  });
});
