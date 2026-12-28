import { describe, expect, it } from "vitest";
import { addTypos, buildTask, messyDraft, neededFact, seeded, type PromptTask } from "./prompt-set-data";
import { codeProgram, scoreCalls, scoreNumber } from "./prompt-set-score";
import { versionPrompt } from "./prompt-set-run";

describe("prompt drafts", () => {
  const parts = ["How much did she spend?", "She bought 4 pens", "each pen cost $1.5", "she paid in cash"];
  it("is repeatable and keeps every fact in order", () => {
    const draft = messyDraft(parts, "bought spend", "a");
    expect(messyDraft(parts, "bought spend", "a")).toBe(draft);
    expect(draft.indexOf("4 pens")).toBeLessThan(draft.indexOf("$1.5"));
    expect(draft.indexOf("4 pens")).toBeGreaterThan(-1);
    expect(draft).toContain("How much did she spend?");
  });
  it("never misspells names, numbers, quotes or words the checker needs", () => {
    const text = "Berlin 12345 'dataset' create_plot histogram";
    for (let seed = 0; seed < 50; seed++) expect(addTypos(text, "histogram", seeded(String(seed)))).toBe(text);
  });
  it("leaves out only a fact whose number is stated nowhere else", () => {
    expect(neededFact(parts)).toBe(2);
    expect(neededFact(["total for 3 days?", "she works 3 days"])).toBeNull();
  });
  it("builds a task with the fact left out of the missing draft only", () => {
    const task = buildTask({ task: "math", task_id: "sharded-GSM8K/1", question: "Q", answer: "work\n#### 1,006", shards: parts.map((shard) => ({ shard })) });
    expect(task).toMatchObject({ id: "GSM8K/1", omitted: "each pen cost $1.5", check: { type: "number", expected: 1006 } });
    expect(task.drafts.missing).not.toContain("1.5");
    expect(task.drafts.messy).toContain("1.5");
  });
});

describe("prompt checks", () => {
  it("reads the stated number, else the last one", () => {
    expect(scoreNumber("4 pens cost 6.\nAnswer: $1,006", 1006)).toBe(true);
    expect(scoreNumber("**Answer:** 34 dollars", 34)).toBe(true);
    expect(scoreNumber("so it is 34", 34)).toBe(true);
    expect(scoreNumber("Which price?", 34)).toBe(false);
  });
  it("matches calls in any order, with accepted values and optional arguments", () => {
    const wanted = [{ cook: { dish: ["Caesar Salad"], people: [2], note: ["", "x"] } }, { cook: { dish: ["Lasagne"], people: [4], note: [""] } }];
    const call = (dish: string, people: number) => ({ name: "cook", arguments: { dish, people } });
    expect(scoreCalls(JSON.stringify([call("Lasagne", 4), call("caesar salad", 2)]), wanted)).toBe(true);
    expect(scoreCalls(JSON.stringify([call("Lasagne", 4), call("caesar salad", 3)]), wanted)).toBe(false);
    expect(scoreCalls(JSON.stringify([call("Lasagne", 4)]), wanted)).toBe(false);
    expect(scoreCalls("How many people?", wanted)).toBe(false);
  });
  it("runs only the code block, then the tests", () => {
    const program = codeProgram("Sure:\n```python\ndef f(x):\n    return x\n```\nDone", { type: "tests", name: "f", code: "def check(c):\n    assert c(1) == 1", cases: [] });
    expect(program).toContain("def f(x)");
    expect(program).not.toContain("Sure:");
  });
});

describe("versionPrompt", () => {
  const task = { id: "a", clear: "clear", drafts: { loose: "loose", messy: "messy", missing: "gap" }, omitted: "the fact" } as PromptTask;
  const rewrite = (prompt: string, asked: boolean) => new Map([["a\nmissing\ned", { prompt, asked }]]);

  it("supplies the left-out fact when told, and after a question only", () => {
    expect(versionPrompt(task, "missing", new Map())).toBe("gap");
    expect(versionPrompt(task, "told-missing", new Map())).toBe("gap\nthe fact");
    expect(versionPrompt(task, "ed/missing", rewrite("gap", true))).toBe("gap\nthe fact");
    expect(versionPrompt(task, "ed/missing", rewrite("tidy", false))).toBe("tidy");
    expect(versionPrompt({ ...task, drafts: { ...task.drafts, missing: null } }, "told-missing", new Map())).toBeNull();
  });
});
