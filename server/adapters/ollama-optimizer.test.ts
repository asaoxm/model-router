import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { PromptOptimizationInput } from "../../src/lib/api/schemas";
import { createOllamaEditorCatalog, createOllamaPromptOptimizer, createOllamaPromptRepairer } from "./ollama-optimizer";
import { baselineRewrite, dominantLanguage, needsModelRewrite, preservesPromptDetails, promptDetailProblems } from "../router/prompt-optimize";

type Fixture = {
  id: string;
  input: PromptOptimizationInput;
  proposal: string;
  preserved: boolean;
  modelExpected: boolean;
};
const fixtures: Fixture[] = readFileSync("fixtures/routerlm-rewrite-eval.jsonl", "utf8").trim().split(/\r?\n/).map((line) => JSON.parse(line));
const authored = fixtures.find((row) => row.id === "plain-task")!;

describe("prompt rewrite preservation", () => {
  it.each(fixtures)("$id", ({ input, proposal, preserved, modelExpected }) => {
    expect(preservesPromptDetails(input.prompt, proposal)).toBe(preserved);
    expect(needsModelRewrite(input)).toBe(modelExpected);
  });

  it("uses a deterministic edit and asks about missing context", () => {
    expect(baselineRewrite({ prompt: " Fix this. " })).toMatchObject({ optimizedPrompt: "Fix this.", source: "baseline" });
    expect(baselineRewrite({ prompt: "Fix this." }).clarifyingQuestion).toBeTruthy();
    expect(baselineRewrite({ prompt: "Fix this.", inputModalities: ["image"] }).clarifyingQuestion).toBeNull();
  });
});

function answerable(): Response {
  return Response.json({ done: true, message: { content: JSON.stringify({ answerable: true, clarifyingQuestion: null }) } });
}

describe("named preservation checks", () => {
  it.each([
    ["field names", "Return user_id and firstName as JSON.", "Return the id and name as JSON.", "field names (user_id, firstName)"],
    ["output format", "List three risks as a bullet list.", "Name three risks.", "the output format (bullet list)"],
    ["length limit", "Summarize it in 50 words.", "Summarize it in 50 sentences.", "length limits (50 words)"],
    ["tone", "Write a formal reply to the customer.", "Write a reply to the customer.", "the tone (formal)"],
    ["language", "Please write the summary of the text for the team and the manager.",
      "Écris le résumé du texte pour l'équipe et le responsable, avec les points clés.", "the language (English became French)"],
  ])("%s", (_name, original, proposed, problem) => {
    expect(promptDetailProblems(original, proposed)).toContain(problem);
    expect(promptDetailProblems(original, original)).toEqual([]);
  });

  it("allows a rewrite that keeps them in other words or order", () => {
    expect(promptDetailProblems("Reply in a FRIENDLY tone, as JSON with user_id.", "As JSON with user_id, reply in a friendly tone.")).toEqual([]);
    expect(dominantLanguage("ok")).toBeNull();
  });
});

describe("local Ollama prompt editor", () => {
  it("sends the draft as JSON data and returns a validated rewrite", async () => {
    const send = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(answerable())
      .mockResolvedValueOnce(Response.json({
        done: true, done_reason: "stop", message: {
          content: JSON.stringify({ optimizedPrompt: authored.proposal, changes: ["Removed filler."], clarifyingQuestion: null }),
          thinking: "Hidden field",
        },
      }));
    const result = await createOllamaPromptOptimizer({ fetchImpl: send })(authored.input);
    expect(result).toMatchObject({ source: "ollama", model: "qwen3.5:2b", optimizedPrompt: authored.proposal });
    expect(JSON.stringify(result)).not.toContain("Hidden field");
    expect(send.mock.calls[1]?.[0]).toBe("http://127.0.0.1:11434/api/chat");
    expect(send.mock.calls[1]?.[1]?.redirect).toBe("error");
    expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body))).toMatchObject({ think: false, format: { type: "object" } });
    const body = JSON.parse(String(send.mock.calls[1]?.[1]?.body));
    expect(body).toMatchObject({ model: "qwen3.5:2b", think: false, stream: false, format: { type: "object" } });
    expect(JSON.parse(body.messages[1].content)).toEqual(authored.input);
  });

  it("retains a draft when a model changes a value or needs clarification", async () => {
    const input = { prompt: "Summarize the report in 3 sentences." };
    const send = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(answerable())
      .mockResolvedValueOnce(Response.json({ done: true, message: { content: JSON.stringify({
        optimizedPrompt: "Summarize the report in 4 sentences.", changes: [], clarifyingQuestion: null,
      }) } }))
      .mockResolvedValueOnce(Response.json({ done: true, message: { content: JSON.stringify({
        answerable: false, clarifyingQuestion: "Which report should the model use?",
      }) } }));
    const rewrite = createOllamaPromptOptimizer({ fetchImpl: send });
    expect(await rewrite(input)).toMatchObject({ source: "baseline", optimizedPrompt: input.prompt });
    // An unanswerable draft is kept as written and gets the gate's question, with no rewrite call.
    expect(await rewrite(input)).toMatchObject({
      source: "ollama", optimizedPrompt: input.prompt, changes: [], clarifyingQuestion: "Which report should the model use?",
    });
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("continues to the rewrite when the answerability check fails", async () => {
    const send = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("down", { status: 500 }))
      .mockResolvedValueOnce(Response.json({ done: true, message: { content: JSON.stringify({
        optimizedPrompt: authored.proposal, changes: ["Removed filler."], clarifyingQuestion: "Needless?",
      }) } }));
    expect(await createOllamaPromptOptimizer({ fetchImpl: send })(authored.input)).toMatchObject({
      source: "ollama", optimizedPrompt: authored.proposal, clarifyingQuestion: null,
    });
  });

  it("skips uncomplicated greetings and falls back when the host is unavailable", async () => {
    const send = vi.fn<typeof fetch>().mockRejectedValue(new Error("offline"));
    const rewrite = createOllamaPromptOptimizer({ fetchImpl: send });
    expect(() => createOllamaPromptOptimizer({ baseUrl: "http://example.com" })).toThrow("loopback");
    expect(await rewrite({ prompt: "Hi!" })).toMatchObject({ source: "baseline", optimizedPrompt: "Hi!", changes: [] });
    expect(send).not.toHaveBeenCalled();
    expect(await rewrite(authored.input)).toMatchObject({ source: "baseline", optimizedPrompt: authored.input.prompt, notes: expect.any(Array) });
  });
});

describe("local Ollama prompt repairer", () => {
  const proposal = (optimizedPrompt: string) => Response.json({
    done: true, done_reason: "stop", message: { content: JSON.stringify({ optimizedPrompt, changes: ["Asked for the city alone."] }) },
  });
  const failures = [{ input: "France", expected: "Paris", output: "The capital of France is Paris." }];

  it("sends the rule-found observation, at temperature 0 and seed 0, and asks once more when the fix quotes an answer", async () => {
    const send = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(proposal("Capital of {{input}}? Answer like Paris."))
      .mockResolvedValueOnce(proposal("Capital of {{input}}? Reply with the city alone."));
    const repair = createOllamaPromptRepairer({ fetchImpl: send });
    const result = await repair({ prompt: "Capital of {{input}}?", check: "exact", failures });
    expect(result).toMatchObject({ optimizedPrompt: "Capital of {{input}}? Reply with the city alone.", source: "ollama" });
    const first = JSON.parse(String(send.mock.calls[0]![1]!.body));
    expect(first.options).toMatchObject({ temperature: 0, seed: 0 });
    expect(JSON.parse(first.messages[1].content).observations[0]).toMatch(/inside a longer reply/);
    expect(first.messages[0].content).toMatch(/you must add or reword/);
    const second = JSON.parse(String(send.mock.calls[1]![1]!.body));
    expect(second.messages.at(-1).content).toMatch(/contains "Paris" from a test case/);
  });

  it("returns the prompt unchanged when the fix drops a detail, or the editor is down", async () => {
    const dropped = createOllamaPromptRepairer({ fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(proposal("Capital of {{input}}?")) });
    expect(await dropped({ prompt: "Capital of {{input}}? Never use \"the\".", check: "exact", failures }))
      .toMatchObject({ source: "baseline", notes: ["The editor's version dropped quoted text, code, links or JSON and constraints such as \"only\" or \"never\"."] });
    const down = createOllamaPromptRepairer({ fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(new Response("", { status: 500 })) });
    expect(await down({ prompt: "Capital of {{input}}?", check: "exact", failures })).toMatchObject({ source: "baseline" });
  });
});

describe("local Ollama editor catalog", () => {
  it("lists chat models with their digests, and skips embedding models", async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ models: [
      { name: "qwen3.5:2b", digest: "0689", details: { family: "qwen35" } },
      { name: "nomic-embed-text:latest", digest: "aa", details: { family: "nomic-bert" } },
      { name: "llama3:8b", digest: "bb", details: { family: "llama" } },
    ] }));
    const catalog = createOllamaEditorCatalog({ fetchImpl: send });
    expect(await catalog.list()).toEqual([{ model: "llama3:8b", digest: "bb" }, { model: "qwen3.5:2b", digest: "0689" }]);
    expect(String(send.mock.calls[0]![0])).toBe("http://127.0.0.1:11434/api/tags");
    expect(catalog.defaultModel).toBe("qwen3.5:2b");
  });

  it("refuses a non-loopback Ollama URL", () => {
    expect(() => createOllamaEditorCatalog({ baseUrl: "http://10.0.0.2:11434" })).toThrow(/loopback/);
  });
});
