import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { PropsWithChildren } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { modelSchema, type PromptTestResult } from "@/lib/api/schemas";
import { editorLine, exampleList, parseExamples, PromptTestSheet, splitFailures, suggestionSlots } from "./prompt-test";
import { LOCAL_PROMPT_TEST_LIMITS, WORKER_PROMPT_TEST_LIMITS, type PromptTestLimits } from "@/lib/api/schemas";

const qwen = modelSchema.parse({
  id: "ollama/qwen3.5-2b", author: "ollama", slug: "qwen3.5-2b", name: "qwen3.5:2b", description: null, contextWindow: 32_768,
  maxOutput: null, capabilities: [], inputPricePerMTok: 0, outputPricePerMTok: 0, providerCount: 1, ready: true, tier: "small", releasedAt: 0,
});

const result: PromptTestResult = {
  modelId: "ollama/qwen3.5-2b", providerId: "ollama", estimatedCostUsd: 0, spentUsd: 0, stoppedAtBudget: false,
  variants: [
    { index: 0, passes: 1, completed: 2, skipped: 0, low: 0.09, high: 0.91, costUsd: 0, medianMs: 100, comparison: null },
    { index: 1, passes: 2, completed: 2, skipped: 0, low: 0.34, high: 1, costUsd: 0, medianMs: 120,
      comparison: { wins: 1, losses: 0, pValue: 1, adjustedPValue: 1, verdict: "no-clear-difference" } },
  ],
  items: [
    { variant: 0, example: 0, passed: true, output: "Paris", error: null },
    { variant: 1, example: 0, passed: true, output: "Paris", error: null },
    { variant: 0, example: 1, passed: false, output: "Kyoto", error: null },
    { variant: 1, example: 1, passed: true, output: "Tokyo", error: null },
  ],
  summary: "The original passed 1/2. Variant 2 passed 2/2, but with these examples there is no clear difference.",
};

const grader = modelSchema.parse({ ...qwen, id: "openai/gpt-4o-mini", author: "openai", slug: "gpt-4o-mini", name: "GPT-4o mini" });

const suggestions = {
  suggestions: [
    { strategy: "rewrite", label: "Rewritten for clarity", prompt: "State the capital city of {{input}}.", changes: ["Stated the goal first."] },
    { strategy: "answer-only", label: "Answer only", prompt: "Name the capital of\nReply with only the answer, with no explanation.\n\n{{input}}",
      changes: ["Asks for just the answer, which is what your pass rule checks."] },
  ],
  notes: ["No reasoning-first version: your prompt already asks for reasoning."],
};

const fixed = {
  suggestions: [{
    strategy: "repair", label: "Fixed from failures", prompt: "Name the capital of {{input}}. Reply with the city alone.",
    changes: ["Asked for the city alone."], seen: [1, 3],
  }],
  notes: [],
};

const workerLimits: PromptTestLimits = { ...WORKER_PROMPT_TEST_LIMITS, editors: [], defaultEditor: null };

function mount(
  model = "ollama/qwen3.5-2b", reply: PromptTestResult = result, onApply?: (prompt: string) => void, limits: PromptTestLimits = workerLimits,
) {
  const posted: Array<Record<string, unknown>> = [];
  const saved: Array<Record<string, unknown>> = [];
  const asked: Array<Record<string, unknown>> = [];
  const carried: Array<Record<string, unknown>> = [];
  const history: Array<{ family: string; versions: unknown[] }> = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("/prompts/limits")) return Response.json(limits);
    if (url.includes("/requests?")) return Response.json({ items: loggedRequests, total: loggedRequests.length, nextCursor: null });
    if (url.includes("/prompts/carry-over")) {
      carried.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return Response.json({
        rows: [{ modelId: "openai/gpt-4o-mini", providerId: "openai", original: { passes: 0, completed: 2 }, version: { passes: 2, completed: 2 },
          comparison: { wins: 2, losses: 0, pValue: 0.5, adjustedPValue: 0.5, verdict: "no-clear-difference" }, note: null }],
        spentUsd: 0.001, stoppedAtBudget: false,
        summary: "The version was clearly better on 0 models, and showed no clear difference on 1 model, of 1 model tested.",
      });
    }
    if (url.includes("/prompts/history")) {
      const body = JSON.parse(String(init?.body)) as { family: string; versions: unknown[] };
      history.push(body);
      return Response.json({ versions: body.versions.map((entry, index) => ({ ...(entry as object), id: `v${index}`, createdAt: index, family: body.family })) }, { status: 201 });
    }
    if (url.includes("/prompts/suggest")) {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      asked.push(body);
      return Response.json(body.failures ? fixed : suggestions);
    }
    if (url.includes("/prompts/test")) {
      posted.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return Response.json(reply);
    }
    if (url.includes("/bench/suites") && init?.method === "POST") {
      saved.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return Response.json({
        id: "suite_1", name: "Prompt test: Reply with only the capital city of ….", description: "", source: "manual",
        contentHash: "sha256:x", taskCount: 2, createdAt: 0,
      }, { status: 201 });
    }
    return Response.json({ items: [qwen, grader], total: 2, nextCursor: null });
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  render(
    <PromptTestSheet open onOpenChange={() => undefined} draft="Name the capital of {{input}}." model={model} onApply={onApply} />,
    { wrapper },
  );
  return { posted, saved, asked, carried, history, dialog: within(screen.getByRole("dialog", { name: "Improve prompt" })) };
}

afterEach(() => vi.unstubAllGlobals());

describe("parseExamples", () => {
  it("splits on the last arrow and keeps lines without one for validation", () => {
    expect(parseExamples("France => Paris\n\n a => b => c \nno answer")).toEqual([
      { input: "France", expected: "Paris" },
      { input: "a => b", expected: "c" },
      { input: "no answer", expected: "" },
    ]);
  });
});

describe("suggestionSlots", () => {
  it("leaves room within four versions and the call limit", () => {
    expect(suggestionSlots(1, 3)).toBe(3);
    expect(suggestionSlots(2, 3)).toBe(2);
    // 10 examples: only two versions fit in 20 calls.
    expect(suggestionSlots(1, 10)).toBe(1);
    expect(suggestionSlots(2, 10)).toBe(0);
    expect(suggestionSlots(1, 0)).toBe(3);
    // The local gateway: 8 versions, 200 calls.
    expect(suggestionSlots(1, 10, LOCAL_PROMPT_TEST_LIMITS)).toBe(7);
    expect(suggestionSlots(1, 50, LOCAL_PROMPT_TEST_LIMITS)).toBe(3);
    expect(editorLine({ model: "qwen3.5:2b", digest: "sha256:0689d44085e6", temperature: 0, seed: 0, style: null }))
      .toBe(" Written by qwen3.5:2b · weights 0689d440 · temperature 0, seed 0.");
  });
});

describe("splitFailures", () => {
  it("holds back every other failure, and needs two", () => {
    expect(splitFailures([4])).toBeNull();
    expect(splitFailures([1, 2, 3])).toEqual({ shown: [1, 3], held: [2] });
    expect(splitFailures([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])?.shown).toEqual([0, 2, 4, 6, 8]);
    expect(exampleList([0])).toBe("1");
    expect(exampleList([0, 2, 4])).toBe("1, 3 and 5");
  });
});

describe("Improve prompt", { timeout: 20_000 }, () => {
  it("on the local gateway: picks the editor model, screens versions first, and counts calls", async () => {
    const local: PromptTestLimits = {
      ...LOCAL_PROMPT_TEST_LIMITS, editors: [{ model: "llama3:8b", digest: "bb" }, { model: "qwen3.5:2b", digest: "0689" }], defaultEditor: "qwen3.5:2b",
    };
    const { asked, posted, dialog } = mount("ollama/qwen3.5-2b", result, undefined, local);
    const picker = await dialog.findByRole("combobox", { name: "Editor model" });
    expect(picker).toHaveValue("qwen3.5:2b");
    await userEvent.selectOptions(picker, "llama3:8b");
    await userEvent.click(dialog.getByLabelText("Examples"));
    await userEvent.paste(Array.from({ length: 12 }, (_, i) => `Country ${i} => City ${i}`).join("\n"));
    expect(dialog.getByText(/Up to 50 examples and 200 calls/)).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: /Suggest versions/ }));
    await dialog.findByLabelText(/Variant 3 · Answer only/);
    expect(asked[0]).toMatchObject({ editorModel: "llama3:8b", slots: 7 });

    await userEvent.click(dialog.getByRole("checkbox", { name: /Screen versions first/ }));
    // 3 versions × 4 screening examples, then 2 versions × 8.
    expect(dialog.getByText(/makes up to 28 of 200 calls/)).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: /Run test/ }));
    await dialog.findByText(result.summary);
    expect(posted[0]).toMatchObject({ plan: "halving" });
  });

  it("shows versions dropped after screening", async () => {
    const screened: PromptTestResult = {
      ...result,
      variants: [
        { ...result.variants[0]!, screening: { passes: 1, completed: 2, kept: true } },
        { ...result.variants[1]!, passes: 0, completed: 0, comparison: null, screening: { passes: 0, completed: 2, kept: false } },
      ],
    };
    const { dialog } = mount("ollama/qwen3.5-2b", screened);
    await userEvent.click(dialog.getByLabelText("Variant 2"));
    await userEvent.paste("Capital city of {{input}}?");
    await userEvent.click(dialog.getByLabelText("Examples"));
    await userEvent.paste("France => Paris\nJapan => Tokyo");
    await userEvent.click(dialog.getByRole("button", { name: /Run test/ }));
    expect(await dialog.findByText("Dropped after screening (0/2)")).toBeVisible();
  });

  it("fixes the prompt from failed answers, holds some back, and does not score the fix on what it saw", async () => {
    const four = ["France => Paris", "Japan => Tokyo", "Peru => Lima", "Chad => N'Djamena"];
    const failing: PromptTestResult = {
      ...result,
      items: [0, 1, 2, 3].flatMap((example) => [
        { variant: 0, example, passed: example === 0, output: example === 0 ? "Paris" : "The capital is …", error: null },
        { variant: 1, example, passed: true, output: "x", error: null },
      ]),
    };
    const { asked, posted, dialog } = mount("ollama/qwen3.5-2b", failing);
    await userEvent.click(dialog.getByLabelText("Variant 2"));
    await userEvent.paste("Capital city of {{input}}?");
    await userEvent.click(dialog.getByLabelText("Examples"));
    await userEvent.paste(four.join("\n"));
    await userEvent.click(dialog.getByRole("button", { name: /Run test/ }));
    expect(await dialog.findByText(/Example 3 is held back/)).toBeVisible();

    await userEvent.click(dialog.getByRole("button", { name: "Fix from failures" }));
    expect(await dialog.findByLabelText(/Variant 3 · Fixed from failures/)).toHaveValue(fixed.suggestions[0]!.prompt);
    expect(dialog.getByText(/Built from the failed answers to examples 2 and 4, so it is not scored on them\./)).toBeVisible();
    expect(asked[0]).toMatchObject({
      check: "contains",
      failures: [
        { example: 1, input: "Japan", expected: "Tokyo", output: "The capital is …" },
        { example: 3, input: "Chad", expected: "N'Djamena", output: "The capital is …" },
      ],
    });
    expect((asked[0]!.examples as unknown[])).toHaveLength(4);

    await userEvent.click(dialog.getByRole("button", { name: /Run test/ }));
    await vi.waitFor(() => expect(posted).toHaveLength(2));
    expect(posted[1]).toMatchObject({
      variants: ["Name the capital of {{input}}.", "Capital city of {{input}}?", fixed.suggestions[0]!.prompt],
      seen: [[], [], [1, 3]],
    });
  });

  it("fills empty versions with suggestions, says what changed, and tests them", async () => {
    const { asked, posted, dialog } = mount();
    await userEvent.click(dialog.getByLabelText("Examples"));
    await userEvent.paste("France => Paris\nJapan => Tokyo");
    await userEvent.click(dialog.getByRole("radio", { name: /exactly the expected text/ }));
    await userEvent.click(dialog.getByRole("button", { name: /Suggest versions/ }));

    expect(await dialog.findByLabelText(/Variant 2 · Rewritten for clarity/)).toHaveValue("State the capital city of {{input}}.");
    expect(dialog.getByLabelText(/Variant 3 · Answer only/)).toHaveValue(suggestions.suggestions[1]!.prompt);
    expect(dialog.getByText("Stated the goal first.")).toBeVisible();
    expect(dialog.getByText(suggestions.notes[0]!)).toBeVisible();
    expect(asked[0]).toEqual({ prompt: "Name the capital of {{input}}.", check: "exact", slots: 3 });

    await userEvent.type(dialog.getByLabelText(/Variant 2 · Rewritten for clarity/), " Be brief.");
    expect(dialog.getByText(/Edited by you\./)).toBeVisible();

    await userEvent.selectOptions(dialog.getByRole("combobox", { name: "Model" }), "ollama/qwen3.5-2b");
    await userEvent.click(dialog.getByRole("button", { name: /Run test/ }));
    await dialog.findByText(result.summary);
    expect((posted[0]!.variants as string[])).toEqual([
      "Name the capital of {{input}}.", "State the capital city of {{input}}. Be brief.", suggestions.suggestions[1]!.prompt,
    ]);
  });

  it("offers the winner only when it is clearly better, and puts it in the composer", async () => {
    const applied: string[] = [];
    const clear: PromptTestResult = {
      ...result,
      recommended: 1,
      variants: [result.variants[0]!, { ...result.variants[1]!, comparison: { ...result.variants[1]!.comparison!, verdict: "clearly-better", adjustedPValue: 0.01 } }],
    };
    const { dialog } = mount("ollama/qwen3.5-2b", clear, (prompt) => applied.push(prompt));
    await userEvent.click(dialog.getByLabelText("Variant 2"));
    await userEvent.paste("Reply with only the capital city of {{input}}.");
    await userEvent.click(dialog.getByLabelText("Examples"));
    await userEvent.paste("France => Paris\nJapan => Tokyo");
    await userEvent.click(dialog.getByRole("button", { name: /Run test/ }));
    expect(await dialog.findByText("Use variant 2")).toBeVisible();
    expect(dialog.getByText(/Replace \{\{input\}\} with your own input/)).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Use this version" }));
    expect(applied).toEqual(["Reply with only the capital city of {{input}}."]);
  });

  it("does not offer a switch without a clear difference", async () => {
    const { dialog } = mount();
    await userEvent.click(dialog.getByLabelText("Variant 2"));
    await userEvent.paste("Reply with only the capital city of {{input}}.");
    await userEvent.click(dialog.getByLabelText("Examples"));
    await userEvent.paste("France => Paris\nJapan => Tokyo");
    await userEvent.click(dialog.getByRole("button", { name: /Run test/ }));
    await dialog.findByText(result.summary);
    expect(dialog.queryByRole("button", { name: "Use this version" })).toBeNull();
  });
});

const logged = (id: string, prompt: string | null, response: string | null) => ({
  id, at: 0, requestedModel: "router/rules", servedModel: "ollama/qwen3.5-2b", providerId: "ollama", providerName: "Ollama",
  latencyMs: 10, promptTokens: 5, completionTokens: 2, costUsd: 0, status: "ok", retried: false, attempts: [], trace: null, prompt, response,
});
const loggedRequests = [logged("req_1", "Capital of Peru?", "Lima"), logged("req_2", "Streamed one", null), logged("req_3", "Capital of\nChile?", "Santiago")];

describe("Improve prompt, phase 5", { timeout: 20_000 }, () => {
  it("adds logged requests with a stored reply as examples", async () => {
    const { dialog } = mount();
    await userEvent.click(dialog.getByRole("button", { name: "Add from Activity" }));
    const list = within(await dialog.findByRole("group", { name: "Requests from Activity" }));
    expect(list.queryByText("Streamed one")).toBeNull();
    await userEvent.click(list.getAllByRole("checkbox")[0]!);
    await userEvent.click(list.getAllByRole("checkbox")[1]!);
    await userEvent.click(list.getByRole("button", { name: "Add 2 examples" }));
    expect(dialog.getByLabelText("Examples")).toHaveValue("Capital of Peru? => Lima\nCapital of\\nChile? => Santiago");
    expect(dialog.getByText("Added 2 examples from Activity. Check the expected answers.")).toBeVisible();
  });
});

describe("Improve prompt, phase 4", { timeout: 20_000 }, () => {
  const clear: PromptTestResult = {
    ...result,
    recommended: 1,
    variants: [result.variants[0]!, { ...result.variants[1]!, comparison: { ...result.variants[1]!.comparison!, verdict: "clearly-better", adjustedPValue: 0.01 } }],
  };

  it("imports examples from a file, keeping line breaks in inputs, and sends a JSON check", async () => {
    const { posted, dialog } = mount();
    const file = new File(['{"input":"Ann, 31\\nnew line","expected":{"name":"Ann","age":31}}\n{"input":"Bo"}'], "people.jsonl", { type: "application/x-ndjson" });
    await userEvent.upload(dialog.getByLabelText(/Import examples/), file);
    expect(await dialog.findByText("Imported 1 example from people.jsonl.")).toBeVisible();
    expect(dialog.getByText("1 row was skipped: it has no input or no expected answer.")).toBeVisible();
    expect(dialog.getByLabelText("Examples")).toHaveValue('Ann, 31\\nnew line => {"name":"Ann","age":31}');
    await userEvent.click(dialog.getByRole("radio", { name: /JSON equal to the expected JSON/ }));
    await userEvent.click(dialog.getByLabelText("Variant 2"));
    await userEvent.paste("Extract name and age as JSON: {{input}}");
    await userEvent.click(dialog.getByRole("button", { name: /Run test/ }));
    await dialog.findByText(result.summary);
    expect(posted[0]).toMatchObject({ check: "json", examples: [{ input: "Ann, 31\nnew line", expected: '{"name":"Ann","age":31}' }] });
  });

  it("checks a clear winner on other models within the same limit, and saves the versions to history", async () => {
    const { carried, history, dialog } = mount("ollama/qwen3.5-2b", clear);
    await userEvent.click(dialog.getByLabelText("Variant 2"));
    await userEvent.paste("Reply with only the capital city of {{input}}.");
    await userEvent.click(dialog.getByLabelText("Examples"));
    await userEvent.paste("France => Paris\nJapan => Tokyo");
    await userEvent.click(dialog.getByRole("button", { name: /Run test/ }));
    await dialog.findByText("Use variant 2");

    await userEvent.click(dialog.getByRole("checkbox", { name: "openai/gpt-4o-mini" }));
    await userEvent.click(dialog.getByRole("button", { name: "Check other models" }));
    expect(await dialog.findByText(/of 1 model tested\./)).toBeVisible();
    expect(carried[0]).toMatchObject({
      models: ["openai/gpt-4o-mini"], original: "Name the capital of {{input}}.", version: "Reply with only the capital city of {{input}}.", budgetUsd: 0.1,
    });

    await userEvent.click(dialog.getByRole("button", { name: "Save to history" }));
    expect(await dialog.findByText(/Saved 2 versions to/)).toBeVisible();
    expect(history[0]).toMatchObject({
      family: "Name the capital of ….",
      versions: [
        { label: "Variant 1 (original)", passes: 1, completed: 2, recommended: false },
        { label: "Variant 2", passes: 2, verdict: "clearly-better", recommended: true },
      ],
    });
  });
});

describe("Test prompt on examples", { timeout: 20_000 }, () => {
  it("starts from the draft, sends a limited test and shows template results", async () => {
    const { posted, dialog } = mount();
    expect(dialog.getByLabelText("Variant 1 (original)")).toHaveValue("Name the capital of {{input}}.");
    await userEvent.click(dialog.getByLabelText("Variant 2"));
    await userEvent.paste("Reply with only the capital city of {{input}}.");
    await userEvent.click(dialog.getByLabelText("Examples"));
    await userEvent.paste("France => Paris\nJapan => Tokyo");
    await userEvent.click(dialog.getByRole("button", { name: /Run test/ }));

    expect(await dialog.findByText(result.summary)).toBeVisible();
    expect(posted[0]).toMatchObject({
      modelId: "ollama/qwen3.5-2b", check: "contains", budgetUsd: 0.1, maxTokens: 512,
      variants: ["Name the capital of {{input}}.", "Reply with only the capital city of {{input}}."],
      examples: [{ input: "France", expected: "Paris" }, { input: "Japan", expected: "Tokyo" }],
    });
    const rows = dialog.getAllByRole("row");
    expect(rows).toHaveLength(3);
    expect(within(rows[2]!).getByText("No clear difference")).toBeVisible();
    expect(dialog.queryByText("Clearly better")).toBeNull();
    expect(dialog.getByText(/ollama\/qwen3\.5-2b on ollama · no cost\./)).toBeVisible();
  });

  it("saves the examples with the best variant as a task set and links to the benchmark wizard", async () => {
    const { saved, dialog } = mount();
    await userEvent.click(dialog.getByLabelText("Variant 2"));
    await userEvent.paste("Reply with only the capital city of {{input}}.");
    await userEvent.click(dialog.getByLabelText("Examples"));
    await userEvent.paste("France => Paris\nJapan => Tokyo");
    await userEvent.click(dialog.getByRole("button", { name: /Run test/ }));
    expect(await dialog.findByText(/Save your examples with variant 2, which passed the most/)).toBeVisible();

    await userEvent.click(dialog.getByRole("button", { name: /Save as task set/ }));
    expect(await dialog.findByRole("status")).toHaveTextContent("Saved as task set");
    expect(saved[0]).toMatchObject({
      source: "manual",
      tasks: [
        { messages: [{ role: "user", content: "Reply with only the capital city of France." }], expected: "Paris", scorer: { kind: "contains", value: "Paris" } },
        { messages: [{ role: "user", content: "Reply with only the capital city of Japan." }], expected: "Tokyo", scorer: { kind: "contains", value: "Tokyo" } },
      ],
    });
    expect(dialog.getByRole("link", { name: "Benchmark models on it" })).toHaveAttribute("href", "/dashboard/benchmarks/new?suite=suite_1");
  });

  it("sends an AI grader that is not the tested model, and shows its reasons", async () => {
    const graded: PromptTestResult = {
      ...result,
      judge: { modelId: "openai/gpt-4o-mini", providerId: "openai", rubric: "helpfulness" },
      items: result.items.map((item) => ({ ...item, rationale: item.passed ? "Answers the question." : "Names the wrong city." })),
    };
    const { posted, dialog } = mount("ollama/qwen3.5-2b", graded);
    await userEvent.click(dialog.getByRole("radio", { name: /An AI grader judges it/ }));
    const graderSelect = dialog.getByRole("combobox", { name: "AI grader" });
    // The tested model is not offered as its own grader.
    expect(within(graderSelect).queryByRole("option", { name: "ollama/qwen3.5-2b" })).toBeNull();
    await userEvent.selectOptions(graderSelect, "openai/gpt-4o-mini");
    await userEvent.selectOptions(dialog.getByRole("combobox", { name: "Grade for" }), "helpfulness");
    await userEvent.click(dialog.getByLabelText("Variant 2"));
    await userEvent.paste("Reply with only the capital city of {{input}}.");
    await userEvent.click(dialog.getByLabelText("Examples"));
    await userEvent.paste("France => Paris\nJapan => Tokyo");
    await userEvent.click(dialog.getByRole("button", { name: /Run test/ }));

    expect(await dialog.findByText(result.summary)).toBeVisible();
    expect(posted[0]).toMatchObject({ check: "judge", judge: { model: "openai/gpt-4o-mini", rubric: "helpfulness" } });
    await userEvent.click(dialog.getByText("Show answers"));
    expect(dialog.getByText("Grader: Names the wrong city.")).toBeVisible();
    // A graded test can be saved; the benchmark asks for the grader.
    expect(dialog.getByText(/The benchmark will ask for a grader model/)).toBeVisible();
    expect(dialog.getByRole("button", { name: /Save as task set/ })).toBeVisible();
  });

  it("asks for a grader before sending a graded test", async () => {
    const { posted, dialog } = mount();
    await userEvent.click(dialog.getByRole("radio", { name: /An AI grader judges it/ }));
    await userEvent.click(dialog.getByLabelText("Variant 2"));
    await userEvent.paste("Capital of {{input}}?");
    await userEvent.click(dialog.getByLabelText("Examples"));
    await userEvent.paste("France => Paris");
    await userEvent.click(dialog.getByRole("button", { name: /Run test/ }));
    expect(dialog.getByRole("alert")).toHaveTextContent("Choose a model to grade the answers.");
    expect(posted).toHaveLength(0);
  });

  it("asks for a specific model when Playground is on a route, and sends nothing", async () => {
    const { posted, dialog } = mount("router/smart");
    await userEvent.click(dialog.getByRole("button", { name: /Run test/ }));
    expect(dialog.getByRole("alert")).toHaveTextContent("Choose a model to test.");
    expect(posted).toHaveLength(0);
  });

  it("explains a missing expected answer before sending", async () => {
    const { posted, dialog } = mount();
    await userEvent.click(dialog.getByLabelText("Variant 2"));
    await userEvent.paste("Capital of {{input}}?");
    await userEvent.click(dialog.getByLabelText("Examples"));
    await userEvent.paste("France");
    await userEvent.click(dialog.getByRole("button", { name: /Run test/ }));
    expect(dialog.getByRole("alert")).toHaveTextContent("Each example needs an expected answer.");
    expect(posted).toHaveLength(0);
  });
});
