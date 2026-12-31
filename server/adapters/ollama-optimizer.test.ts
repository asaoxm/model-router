import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { PromptOptimizationInput } from "../../src/lib/api/schemas";
import { createOllamaEditorCatalog, createOllamaPromptOptimizer, createOllamaPromptRepairer } from "./ollama-optimizer";
import { agentCanLook, baselineRewrite, dominantLanguage, needsModelRewrite, asksForAmount, asksForCode, leansOnUser, leavesOpen, preservesPromptDetails, promptDetailProblems } from "../router/prompt-optimize";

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

describe("the same facts in another form", () => {
  it.each([
    ["thousands separator", "The tank holds 18000 gallons.", "The tank holds 18,000 gallons."],
    ["number lists", "With hours [0,1,2] and target 2.", "With hours [0, 1, 2] and target 2."],
    ["list markers and labels", "First loan $500 at 5%, second loan $700 at 4%.", "**Loan 1:**\n1. $500\n2. 5%\n\nLoan 2:\n1. $700\n2. 4%"],
    ["a number written as a word", "I have two gardens. Each pound makes 10 candles.", "I have 2 gardens. 1 pound makes 10 candles."],
    ["a repeated number", "Use k = 4 on the list.", "Use k = 4 on the list, so the first 4 items."],
    ["a reworded limit", "Don't mess with word order. Only look at the first k items.", "Sort them without messing up the word order, looking only at the first k items."],
  ])("accepts %s", (_name, original, proposed) => expect(promptDetailProblems(original, proposed)).toEqual([]));

  it.each([
    ["a changed number", "The tank holds 18000 gallons.", "The tank holds 1,800 gallons.", "numbers"],
    ["a lost number replaced by a list marker", "Give 2 reasons for 3 people.", "1. Give reasons\n2. For 3 people", "numbers"],
    ["one of two equal numbers lost", "She buys 3 pens and 3 books.", "She buys 3 pens and books.", "numbers"],
    ["an invented number", "Write a poem about rain.", "Write a poem about rain in 12 lines.", "numbers"],
    ["a lost ban", "Summarize the plan. Never mention prices.", "Summarize the plan and mention prices.", "constraints such as \"only\" or \"never\""],
    ["a ban on something else", "Never mention prices or customers.", "Never use long sentences.", "constraints such as \"only\" or \"never\""],
    ["a reversed limit", "Use at least three sources.", "Use at most three sources.", "constraints such as \"only\" or \"never\""],
    ["an added placeholder", "Sort the words by length.", "Sort the words by length. {{input}}", "the placeholders"],
  ])("still rejects %s", (_name, original, proposed, problem) => expect(promptDetailProblems(original, proposed)).toContain(problem));
});

/** Names the editor, so no lookup of installed models comes first. */
const STOCK = { model: "qwen3.5:2b" };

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
    const result = await createOllamaPromptOptimizer({ fetchImpl: send })(authored.input, undefined, STOCK);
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
    expect(await rewrite(input, undefined, STOCK)).toMatchObject({ source: "baseline", optimizedPrompt: input.prompt });
    // An unanswerable draft is kept as written and gets the gate's question, with no rewrite call.
    expect(await rewrite(input, undefined, STOCK)).toMatchObject({
      source: "ollama", optimizedPrompt: input.prompt, changes: [], clarifyingQuestion: "Which report should the model use?",
    });
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("asks for the one value a calculation still needs, and rewrites when nothing is missing or the check fails", async () => {
    const input = { prompt: "Tom buys 3 pens and 2 books. Each pen costs $2. How much does he pay?" };
    const fact = (unstated: string | null, question: string | null) => Response.json({ done: true, message: { content: JSON.stringify({ work: "Pens: $6.", unstated, question }) } });
    const rewrite = () => Response.json({ done: true, message: { content: JSON.stringify({ optimizedPrompt: input.prompt, changes: [], clarifyingQuestion: null }) } });
    const send = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(answerable()).mockResolvedValueOnce(fact("price of a book", "How much does each book cost?"))
      .mockResolvedValueOnce(answerable()).mockResolvedValueOnce(fact(null, null)).mockResolvedValueOnce(rewrite())
      .mockResolvedValueOnce(answerable()).mockResolvedValueOnce(new Response("no such model", { status: 404 })).mockResolvedValueOnce(rewrite());
    const optimize = createOllamaPromptOptimizer({ fetchImpl: send });
    expect(await optimize(input, undefined, STOCK)).toMatchObject({ source: "ollama", optimizedPrompt: input.prompt, clarifyingQuestion: "How much does each book cost?" });
    expect(send).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(send.mock.calls[1]![1]!.body)).model).toBe("qwen3.5:4b-q4_K_M");
    expect(await optimize(input, undefined, STOCK)).toMatchObject({ source: "ollama", clarifyingQuestion: null });
    expect(await optimize(input, undefined, STOCK)).toMatchObject({ source: "ollama", clarifyingQuestion: null });
    expect(send).toHaveBeenCalledTimes(8);
  });

  it("uses our trained editor for every step of a plain rewrite when it is installed", async () => {
    const used = async (names: string[], prompt: string, style?: "concise") => {
      const models: string[] = [];
      const send = vi.fn<typeof fetch>(async (url, init) => {
        if (String(url).endsWith("/api/tags")) return Response.json({ models: names.map((name) => ({ name })) });
        const body = JSON.parse(String(init!.body)) as { model: string; format: { properties: object } };
        models.push(body.model);
        if ("answerable" in body.format.properties) return answerable();
        return Response.json({ done: true, message: { content: JSON.stringify("work" in body.format.properties
          ? { work: "6", unstated: null, question: null } : { optimizedPrompt: prompt, changes: [], clarifyingQuestion: null }) } });
      });
      const result = await createOllamaPromptOptimizer({ fetchImpl: send })({ prompt, ...(style ? { style } : {}) });
      return { models, model: result.model };
    };
    const sum = "Tom buys 3 pens at $2 each. How much does he pay?", trained = "router-prompt:4b-v1", stock = "qwen3.5:2b";
    expect(await used([stock, trained], sum)).toEqual({ models: [trained, trained, trained], model: trained });
    expect(await used([stock], sum)).toEqual({ models: [stock, "qwen3.5:4b-q4_K_M", stock], model: stock });
    expect((await used([stock, trained], sum, "concise")).model).toBe(stock);
    expect((await used([trained], sum, "concise")).model).toBe(trained);
  });

  it("looks for a missing value only in everyday calculations", () => {
    for (const prompt of ["Six kids share 30 sweets. How many does each get?", "Calculate Ann's profit from 20 candles at $2 each.", "He restrings 12 racquets with synthetic gut string. How long does it take?"]) expect(asksForAmount(prompt)).toBe(true);
    for (const prompt of ["Write a 100-word story about how much a dog loves its owner's `hat`.", "Write a function that counts how many of 3 inputs are even.", "How do vaccines work?", "Summarize the report in 3 sentences.", "Call get_price for 2 items and tell me the total cost."]) expect(asksForAmount(prompt)).toBe(false);
  });

  it("asks the trained model for a promised detail, but only on drafts that lean on the user", async () => {
    const ask = async (prompt: string, model: string) => {
      let properties: object | undefined;
      const send = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
        const fields = (JSON.parse(String(init!.body)) as { format: { properties: object } }).format.properties;
        properties ??= fields;
        return Response.json({ done: true, message: { content: JSON.stringify({ ..."onlyTheUserKnows" in fields ? { onlyTheUserKnows: "the new time" } : {}, answerable: false, clarifyingQuestion: "What is the new time?" }) } });
      });
      const result = await createOllamaPromptOptimizer({ fetchImpl: send })({ prompt }, undefined, { model });
      return { question: result.clarifyingQuestion, details: "onlyTheUserKnows" in properties! };
    };
    const draft = "Tell my team the new time for the standup.";
    expect(await ask(draft, "router-prompt:4b-v1")).toEqual({ question: "What is the new time?", details: true });
    expect((await ask(draft, "qwen3.5:2b")).details).toBe(false);
    expect((await ask("Why is the sky blue?", "router-prompt:4b-v1")).details).toBe(false);
    for (const prompt of ["Write a function that reverses my string.", "Calculate our average speed.", "Find the largest number in a list of numbers I give you."]) expect(leansOnUser(prompt)).toBe(false);
  });

  it("asks about a messy everyday draft only when the tidied one lacks the detail too", async () => {
    const messy = "hey typing fast lol, write a text to my landlord, teh tap leaks since 12 March", tidy = "Write a text to my landlord: the tap leaks since 12 March.";
    const run = async (rewritten: string, stillAsks: boolean) => {
      const send = vi.fn<typeof fetch>(async (_url, init) => {
        const { messages, format } = JSON.parse(String(init!.body)) as { messages: { content: string }[]; format: { properties: object } };
        if (!("answerable" in format.properties)) return Response.json({ done: true, message: { content: JSON.stringify({ optimizedPrompt: rewritten, changes: ["Removed small talk"], clarifyingQuestion: null }) } });
        const asks = messages[1]!.content === JSON.stringify({ prompt: messy }) || stillAsks;
        return Response.json({ done: true, message: { content: JSON.stringify({ onlyTheUserKnows: asks ? "the text" : null, answerable: !asks, clarifyingQuestion: asks ? "What should I write?" : null }) } });
      });
      const { clarifyingQuestion, optimizedPrompt } = await createOllamaPromptOptimizer({ fetchImpl: send })({ prompt: messy }, undefined, { model: "router-prompt:4b-v1" });
      return { clarifyingQuestion, optimizedPrompt, calls: send.mock.calls.length };
    };
    expect(await run(tidy, false)).toEqual({ clarifyingQuestion: null, optimizedPrompt: tidy, calls: 3 });
    expect(await run(tidy, true)).toEqual({ clarifyingQuestion: "What should I write?", optimizedPrompt: messy, calls: 3 });
    // A rewrite that lost the date proves nothing, so the first answer stands.
    expect(await run("Write a text to my landlord: the tap leaks.", false)).toEqual({ clarifyingQuestion: "What should I write?", optimizedPrompt: messy, calls: 2 });
  });

  it("asks which one a small piece of code should use, only about words that stand in the draft and leave it open", async () => {
    const ask = async (prompt: string, vagueWords: string | null) => {
      const models: string[] = [];
      const send = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
        const body = JSON.parse(String(init!.body)) as { model: string; format: { properties: object } };
        models.push(body.model);
        if ("answerable" in body.format.properties) return answerable();
        return Response.json({ done: true, message: { content: JSON.stringify("vagueWords" in body.format.properties
          ? { goal: "numbers", vagueWords, question: "Which numbers?" } : { optimizedPrompt: prompt, changes: [], clarifyingQuestion: null }) } });
      });
      const result = await createOllamaPromptOptimizer({ fetchImpl: send })({ prompt }, undefined, { model: "router-prompt:4b-v1" });
      return { question: result.clarifyingQuestion, models };
    };
    const draft = "Write a fnuction that returns some of the numbres in a list.";
    expect(await ask(draft, "some of the numbers")).toEqual({ question: "Which numbers?", models: ["router-prompt:4b-v1", "qwen3.5:4b-q4_K_M"] });
    for (const words of [null, "the numbers", "a given list", "some of the words"]) expect((await ask(draft, words)).question).toBeNull();
    expect((await ask("Write an email to my landlord about the heating.", "some of the numbers")).models).toEqual(["router-prompt:4b-v1", "router-prompt:4b-v1"]);
    // An agent can open the project, so a described job in a repository is not questioned.
    const job = "Write unit tests for the auth module and get coverage above 80%.";
    expect(await ask(job, "some of the numbers")).toEqual({ question: null, models: ["router-prompt:4b-v1"] });
    expect(agentCanLook({ prompt: job, work: "chat" })).toBe(false);
    for (const prompt of ["Our shop will fix 12 bikes and replace 3 wheels this week. How much is the total cost?", "fix the bug in my code", "Make a plan for next week.", "Why does my React effect run twice in development, and how do I stop it?"]) expect(agentCanLook({ prompt })).toBe(false);
    for (const prompt of ["Write a funtcion to sort a list.", "I need two regexes.", "write a sql query for this"]) expect(asksForCode(prompt)).toBe(true);
    for (const prompt of ["Build an admin page.", "Why is the sky blue?", "Write an email to my landlord.", "The pool is open every day."]) expect(asksForCode(prompt)).toBe(false);
    expect(leavesOpen("a certain mark", "text betwen a certian mrk")).toBe(false);
  });

  it("continues to the rewrite when the answerability check fails", async () => {
    const send = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("down", { status: 500 }))
      .mockResolvedValueOnce(Response.json({ done: true, message: { content: JSON.stringify({
        optimizedPrompt: authored.proposal, changes: ["Removed filler."], clarifyingQuestion: "Needless?",
      }) } }));
    expect(await createOllamaPromptOptimizer({ fetchImpl: send })(authored.input, undefined, STOCK)).toMatchObject({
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
