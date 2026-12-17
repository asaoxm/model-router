import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { PropsWithChildren } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { modelSchema, type PromptTestResult } from "@/lib/api/schemas";
import { parseExamples, PromptTestSheet } from "./prompt-test";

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

function mount(model = "ollama/qwen3.5-2b") {
  const posted: Array<Record<string, unknown>> = [];
  const saved: Array<Record<string, unknown>> = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("/prompts/test")) {
      posted.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return Response.json(result);
    }
    if (url.includes("/bench/suites") && init?.method === "POST") {
      saved.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return Response.json({
        id: "suite_1", name: "Prompt test: Reply with only the capital city of ….", description: "", source: "manual",
        contentHash: "sha256:x", taskCount: 2, createdAt: 0,
      }, { status: 201 });
    }
    return Response.json({ items: [qwen], total: 1, nextCursor: null });
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  render(<PromptTestSheet open onOpenChange={() => undefined} draft="Name the capital of {{input}}." model={model} />, { wrapper });
  return { posted, saved, dialog: within(screen.getByRole("dialog", { name: "Test prompt on examples" })) };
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
