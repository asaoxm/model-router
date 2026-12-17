import { describe, expect, it } from "vitest";
import type { BenchItem, BenchTask } from "../core/schemas";
import { acceptsWithoutKey, pickCascadePair, replayCascade } from "./cascade";

function task(id: string, scorer: BenchTask["scorer"] = { kind: "numeric" }, expected: unknown = 4): BenchTask {
  return { id, suiteId: "s", index: 0, category: "math", messages: [{ role: "user", content: "?" }], scorer, expected } as BenchTask;
}

function item(candidateKey: string, taskId: string, output: string, score: number, costPico: number, extra: Partial<BenchItem> = {}): BenchItem {
  return {
    id: `${candidateKey}|${taskId}`, runId: "r", taskId, candidateKey, candidate: { kind: "model", modelId: candidateKey }, repeatIdx: 0,
    state: "done", leasedUntil: null, attempts: 1, output, score, scoreDetail: null, finishReason: "stop", endpointId: null,
    providerServed: null, servedModel: null, ttfbMs: null, totalMs: null, tokensIn: null, tokensOut: null, costPico, judgeCostPico: 0,
    error: null, requestLogId: null, ...extra,
  } as BenchItem;
}

describe("answer-free acceptance", () => {
  it("checks shape, never the answer key", () => {
    // A wrong number is still accepted: the check cannot see that it is wrong.
    expect(acceptsWithoutKey(task("t"), { output: "The answer is 5", finishReason: "stop", error: null })).toBe(true);
    expect(acceptsWithoutKey(task("t"), { output: "I am not sure", finishReason: "stop", error: null })).toBe(false);
    expect(acceptsWithoutKey(task("t"), { output: "42", finishReason: "length", error: null })).toBe(false);
    expect(acceptsWithoutKey(task("t", { kind: "choice" }), { output: "Answer: B or C", finishReason: "stop", error: null })).toBe(false);
    expect(acceptsWithoutKey(task("t", { kind: "choice" }), { output: "Answer: B", finishReason: "stop", error: null })).toBe(true);
    const schema = { type: "object", required: ["name"], properties: { name: { type: "string" } } };
    expect(acceptsWithoutKey(task("t", { kind: "json-schema", schema }), { output: '{"name":"x"}', finishReason: "stop", error: null })).toBe(true);
    expect(acceptsWithoutKey(task("t", { kind: "json-schema", schema }), { output: "{}", finishReason: "stop", error: null })).toBe(false);
    expect(acceptsWithoutKey(task("t", { kind: "contains", value: "x" }), { output: "", finishReason: "stop", error: null })).toBe(false);
  });
});

describe("cascade pair", () => {
  it("puts the cheaper model first, and breaks a cost tie towards the stronger model", () => {
    expect(pickCascadePair([item("model:b", "t", "", 1, 5), item("model:a", "t", "", 1, 9)])).toEqual({ cheap: "model:b", strong: "model:a" });
    // Two free local models: the one that passed more is the escalation target.
    expect(pickCascadePair([
      item("model:a", "t1", "", 1, 0), item("model:a", "t2", "", 1, 0), item("model:b", "t1", "", 0, 0), item("model:b", "t2", "", 1, 0),
    ])).toEqual({ cheap: "model:b", strong: "model:a" });
    expect(pickCascadePair([item("model:a", "t", "", 1, 0)])).toBeNull();
  });

  it("chooses among three or more models, skips routers, and compares per finished item", () => {
    const items = [
      item("model:cheap", "t1", "", 0, 1), item("model:cheap", "t2", "", 1, 1),
      item("model:mid", "t1", "", 1, 5), item("model:mid", "t2", "", 0, 5),
      // Fewer finished items must not make it look cheaper: 50 per item.
      item("model:best", "t1", "", 1, 50), item("model:best", "t2", "", 0, 0, { state: "failed" }),
      // A router passes everything but is never part of the replay.
      item("router:router/rules", "t1", "", 1, 0), item("router:router/rules", "t2", "", 1, 0),
    ];
    expect(pickCascadePair(items)).toEqual({ cheap: "model:cheap", strong: "model:best" });
    expect(pickCascadePair([item("model:a", "t", "", 1, 1), item("router:router/rules", "t", "", 1, 0)])).toBeNull();
  });
});

describe("cascade replay", () => {
  const tasks = ["t1", "t2", "t3", "t4"].map((id) => task(id));
  const items = [
    item("cheap", "t1", "4", 1, 10),             // accepted, correct
    item("cheap", "t2", "5", 0, 10),             // accepted, wrong: the cascade keeps the mistake
    item("cheap", "t3", "no idea", 0, 10),       // escalated
    item("cheap", "t4", "", 0, 10, { finishReason: "length" }), // escalated
    item("strong", "t1", "4", 1, 100),
    item("strong", "t2", "4", 1, 100),
    item("strong", "t3", "4", 1, 100),
    item("strong", "t4", "3", 0, 100),
  ];

  it("keeps accepted cheap answers, escalates the rest and pays for both calls when it escalates", () => {
    const report = replayCascade({ items, tasks, cheap: "cheap", strong: "strong" })!;
    expect(report.pairedTasks).toBe(4);
    expect(report.escalated).toBe(2);
    expect(report.cascade).toMatchObject({ passes: 2, costPico: 10 * 4 + 100 * 2 });
    expect(report.strongOnly).toMatchObject({ passes: 3, costPico: 400 });
    expect(report.cheapOnly).toMatchObject({ passes: 1, costPico: 40 });
    expect(report.vsStrong).toMatchObject({ wins: 0, losses: 1, verdict: "no-clear-difference" });
    expect(report.text).toBe(
      "The cascade passed 2/4 at 60% of the strong model's cost, escalating 2 tasks (50%). The strong model alone passed 3 and the "
      + "cheap model alone 1. The cascade is not clearly different from the strong model and not clearly different from the cheap model.",
    );
  });

  it("pairs only finished first attempts both candidates share", () => {
    const report = replayCascade({
      items: [...items, item("strong", "t9", "4", 1, 100), item("cheap", "t1", "4", 1, 10, { id: "repeat", repeatIdx: 1 })],
      tasks: [...tasks, task("t9")], cheap: "cheap", strong: "strong",
    })!;
    expect(report.pairedTasks).toBe(4);
    expect(replayCascade({ items, tasks, cheap: "cheap", strong: "missing" })).toBeNull();
  });

  it("only says clearly when the adjusted exact test agrees", () => {
    const many = Array.from({ length: 12 }, (_, index) => task(`m${index}`));
    const lopsided = many.flatMap((entry) => [
      item("cheap", entry.id, "4", 1, 1),
      item("strong", entry.id, "nope", 0, 10, { output: "7" }),
    ]);
    const report = replayCascade({ items: lopsided, tasks: many, cheap: "cheap", strong: "strong" })!;
    expect(report.vsStrong).toMatchObject({ wins: 12, losses: 0, verdict: "clearly-better" });
    expect(report.vsStrong.adjustedPValue).toBeLessThan(0.05);
  });

  it("says task, not tasks, for a single escalation", () => {
    const report = replayCascade({ items: items.filter((entry) => entry.taskId !== "t4"), tasks, cheap: "cheap", strong: "strong" })!;
    expect(report.escalated).toBe(1);
    expect(report.text).toContain("escalating 1 task (33%)");
  });
});
