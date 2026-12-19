import { describe, expect, it } from "vitest";
import { suggestPromptVersions, wordSimilarity } from "./prompt-suggest";
import type { PromptOptimizer, PromptRepairer } from "../router/prompt-optimize";

const editor = (optimizedPrompt: string, extra: Partial<Awaited<ReturnType<PromptOptimizer>>> = {}): PromptOptimizer =>
  async () => ({ optimizedPrompt, changes: ["Stated the goal first."], clarifyingQuestion: null, source: "ollama", model: "qwen", notes: [], ...extra });

describe("prompt suggestions", () => {
  it("offers a rewrite and answer-only for exact checks, with the input kept last", async () => {
    const result = await suggestPromptVersions(
      { prompt: "Capital of {{input}}", check: "exact", slots: 2 },
      { optimize: editor("Name the capital city of {{input}}.") },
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
      [editor("Name the capital of {{input}} or {{input}}."), /lost the \{\{input\}\} placeholder/],
    ];
    for (const [optimize, note] of cases) {
      const result = await suggestPromptVersions({ prompt: "Capital of {{input}}", check: "exact", slots: 3 }, { optimize });
      expect(result.suggestions.some((s) => s.strategy === "rewrite")).toBe(false);
      expect(result.notes.join(" ")).toMatch(note);
    }
  });

  it("skips edits the prompt already makes, and trims to the slots left", async () => {
    const already = await suggestPromptVersions(
      { prompt: "Answer only. Think step by step about {{input}}", check: "contains", slots: 3 });
    expect(already.suggestions).toEqual([]);
    expect(already.notes.join(" ")).toMatch(/already asks for only the answer.*already asks for reasoning/);

    const tight = await suggestPromptVersions({ prompt: "Solve {{input}}", check: "contains", slots: 1 }, { optimize: editor("Solve this: {{input}}") });
    expect(tight.suggestions.map((s) => s.strategy)).toEqual(["rewrite"]);
    expect(tight.notes.at(-1)).toMatch(/Only 1 version fit/);
  });

  it("edits the text before a trailing {{input}}, and puts the placeholder back", async () => {
    const asked: string[] = [];
    const optimize: PromptOptimizer = async (input) => {
      asked.push(input.prompt);
      return { optimizedPrompt: "Name the capital city of this country:", changes: ["Clearer."], clarifyingQuestion: null, source: "ollama", model: "q", notes: [] };
    };
    const result = await suggestPromptVersions({ prompt: "Capital of: {{input}}", check: "judge", slots: 1 }, { optimize });
    expect(asked).toEqual(["Capital of:"]);
    expect(result.suggestions[0]!.prompt).toBe("Name the capital city of this country:\n\n{{input}}");
  });

  it("fills spare room with different kinds of rewrite, drops near twins, and records the editor", async () => {
    const styles: Array<string | undefined> = [];
    const models: Array<string | undefined> = [];
    const optimize: PromptOptimizer = async (input, _signal, options) => {
      styles.push(input.style);
      models.push(options?.model);
      const text = { undefined: "Name the capital city of {{input}}.", concise: "Capital of {{input}}?", structured: "Task: name the capital city of {{input}}." }[String(input.style)]!;
      return { optimizedPrompt: text, changes: ["Edited."], clarifyingQuestion: null, source: "ollama", model: options?.model ?? "qwen", notes: [] };
    };
    const result = await suggestPromptVersions(
      { prompt: "Capital of {{input}}", check: "exact", slots: 4 }, { optimize, model: "llama3:8b", digest: "sha256:abc" });
    expect(styles).toEqual([undefined, "concise", "structured"]);
    expect(models).toEqual(["llama3:8b", "llama3:8b", "llama3:8b"]);
    // The concise one is the original again, with a question mark: a near twin.
    expect(result.suggestions.map((s) => s.label)).toEqual(["Rewritten for clarity", "Given structure", "Answer only"]);
    expect(result.notes).toEqual(["No concise rewrite: it was almost the same as another version."]);
    expect(result.suggestions[1]!.editor).toEqual({ model: "llama3:8b", digest: "sha256:abc", temperature: 0, seed: 0, style: "structured" });
    expect(result.suggestions[2]!.editor).toBeUndefined();
    expect(wordSimilarity("a b c", "a b c")).toBe(1);
    expect(wordSimilarity("a b", "c d")).toBe(0);
  });

  describe("fixed from failures", () => {
    const fixer = (optimizedPrompt: string): PromptRepairer => async () =>
      ({ optimizedPrompt, changes: ["Asked for the bare city name."], clarifyingQuestion: null, source: "ollama", model: "qwen", notes: [] });
    const examples = [
      { input: "France", expected: "Paris" }, { input: "Japan", expected: "Tokyo" }, { input: "Peru", expected: "Lima" },
    ];
    const base = {
      prompt: "Capital of {{input}}", check: "exact" as const, slots: 3, examples,
      failures: [{ example: 2, input: "Peru", expected: "Lima", output: "The capital of Peru is Lima." }],
    };

    it("comes first, and records the examples it learned from", async () => {
      const result = await suggestPromptVersions(base, { repair: fixer("Capital of {{input}}. Reply with the city name alone.") });
      expect(result.suggestions[0]).toMatchObject({ strategy: "repair", seen: [2], label: "Fixed from failures" });
    });

    it("is rejected when it gives away any example's answer or input", async () => {
      const answer = await suggestPromptVersions(base, { repair: fixer("Capital of {{input}}. For Japan say Tokyo.") });
      expect(answer.suggestions.some((s) => s.strategy === "repair")).toBe(false);
      expect(answer.notes[0]).toMatch(/contained an expected answer/);
      const input = await suggestPromptVersions(base, { repair: fixer("Peru rules: capital of {{input}}") });
      expect(input.notes[0]).toMatch(/contained a test input/);
    });

    it("fixes the text before a trailing {{input}}, and puts the placeholder back", async () => {
      const asked: string[] = [];
      const repair: PromptRepairer = async (input) => {
        asked.push(input.prompt);
        return { optimizedPrompt: "Classify it. Reply with the label alone:", changes: ["Bare label."], clarifyingQuestion: null, source: "ollama", model: "q", notes: [] };
      };
      const result = await suggestPromptVersions({ ...base, prompt: "Classify it: {{input}}" }, { repair });
      expect(asked).toEqual(["Classify it:"]);
      expect(result.suggestions[0]!.prompt).toBe("Classify it. Reply with the label alone:\n\n{{input}}");
    });

    it("keeps a fix whose only leak is a quoted example, without the example", async () => {
      const result = await suggestPromptVersions(base, { repair: fixer("Capital of {{input}}. Reply with the city alone (e.g. Tokyo).") });
      expect(result.suggestions[0]).toMatchObject({ strategy: "repair", prompt: "Capital of {{input}}. Reply with the city alone." });
      expect(result.suggestions[0]!.changes.at(-1)).toMatch(/quoted a test answer was removed/);
    });

    it("explains when no fix is made", async () => {
      expect((await suggestPromptVersions(base, {})).notes[0]).toMatch(/runs only with the local gateway/);
      expect((await suggestPromptVersions(base, { repair: fixer("Capital of {{input}}") })).notes[0]).toMatch(/no general fix/);
      expect((await suggestPromptVersions(base, { repair: fixer("Capital, of {{input}}") })).notes[0]).toMatch(/almost the same as the original/);
      expect((await suggestPromptVersions(base, { repair: fixer("Name {{input}} or {{input}}.") })).notes[0]).toMatch(/lost the \{\{input\}\}/);
    });
  });
});
