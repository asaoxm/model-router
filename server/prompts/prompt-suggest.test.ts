import { describe, expect, it } from "vitest";
import { suggestPromptVersions } from "./prompt-suggest";
import type { PromptOptimizer } from "../router/prompt-optimize";

const editor = (optimizedPrompt: string, extra: Partial<Awaited<ReturnType<PromptOptimizer>>> = {}): PromptOptimizer =>
  async () => ({ optimizedPrompt, changes: ["Stated the goal first."], clarifyingQuestion: null, source: "ollama", model: "qwen", notes: [], ...extra });

describe("prompt suggestions", () => {
  it("offers a rewrite and answer-only for exact checks, with the input kept last", async () => {
    const result = await suggestPromptVersions(
      { prompt: "Capital of {{input}}", check: "exact", slots: 3 },
      editor("Name the capital city of {{input}}."),
    );
    expect(result.suggestions.map((s) => s.strategy)).toEqual(["rewrite", "answer-only"]);
    expect(result.suggestions[0]!.prompt).toBe("Name the capital city of {{input}}.");
    expect(result.suggestions[1]!.prompt).toBe("Capital of\nReply with only the answer, with no explanation.\n\n{{input}}");
    expect(result.notes).toEqual([]);
  });

  it("offers reasoning first only where extra text can still pass", async () => {
    const contains = await suggestPromptVersions({ prompt: "Solve: {{input}}", check: "contains", slots: 3 });
    expect(contains.suggestions.map((s) => s.strategy)).toEqual(["answer-only", "reason-first"]);
    const judged = await suggestPromptVersions({ prompt: "Explain {{input}}", check: "judge", slots: 3 });
    expect(judged.suggestions.map((s) => s.strategy)).toEqual(["reason-first"]);
    const regex = await suggestPromptVersions({ prompt: "Date of {{input}}", check: "regex", slots: 3 });
    expect(regex.suggestions.map((s) => s.strategy)).toEqual(["answer-only"]);
  });

  it("appends after a prompt with no placeholder", async () => {
    const result = await suggestPromptVersions({ prompt: "Translate to French.", check: "exact", slots: 1 });
    expect(result.suggestions[0]!.prompt).toBe("Translate to French.\n\nReply with only the answer, with no explanation.");
  });

  it("explains every rewrite it leaves out", async () => {
    const cases: Array<[PromptOptimizer | undefined, RegExp]> = [
      [undefined, /runs only with the local gateway/],
      [async () => { throw new Error("down"); }, /did not answer/],
      [editor("x", { clarifyingQuestion: "Which country?" }), /needs more detail first\. Which country\?/],
      [editor("Capital of {{input}}"), /nothing to change/],
      [editor("Better prompt", { source: "baseline" }), /nothing to change/],
      [editor("Name the capital city."), /lost the \{\{input\}\} placeholder/],
    ];
    for (const [optimize, note] of cases) {
      const result = await suggestPromptVersions({ prompt: "Capital of {{input}}", check: "exact", slots: 3 }, optimize);
      expect(result.suggestions.some((s) => s.strategy === "rewrite")).toBe(false);
      expect(result.notes.join(" ")).toMatch(note);
    }
  });

  it("skips edits the prompt already makes, and trims to the slots left", async () => {
    const already = await suggestPromptVersions(
      { prompt: "Answer only. Think step by step about {{input}}", check: "contains", slots: 3 });
    expect(already.suggestions).toEqual([]);
    expect(already.notes.join(" ")).toMatch(/already asks for only the answer.*already asks for reasoning/);

    const tight = await suggestPromptVersions({ prompt: "Solve {{input}}", check: "contains", slots: 1 }, editor("Solve this: {{input}}"));
    expect(tight.suggestions.map((s) => s.strategy)).toEqual(["rewrite"]);
    expect(tight.notes.at(-1)).toMatch(/Only 1 version fit/);
  });
});
