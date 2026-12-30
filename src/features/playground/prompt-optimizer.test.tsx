import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { PropsWithChildren } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type PromptOptimization, type SmartRoutingResult } from "@/lib/api/schemas";
import { PromptOptimizer } from "./prompt-optimizer";

function routing(model: string): SmartRoutingResult {
  const advice = { recommended: false, reason: "The draft is concise." };
  return {
    assessment: {
      task: "Explain", complexity: "simple", modalities: ["text"], structuredOutput: false,
      estimatedOutputTokens: 32, notes: [], research: advice, planning: advice,
      decomposition: { ...advice, steps: [] },
    },
    available: [{
      modelId: model, modelName: model, providerId: "local", providerName: "Local",
      configured: true, estimatedCostUsd: 0, evidence: "catalog", reasoning: ["Supports this task."], surface: "gateway",
      chance: null, points: 0,
    }],
    overall: [],
    native: [],
    notes: [],
    work: { kind: "chat", guessed: true }, picks: [], outside: null,
  };
}

const prompt = "Explain snapshots";
const response: PromptOptimization = {
  optimizedPrompt: "Explain snapshots in plain language.",
  changes: ["Specified the writing style."],
  clarifyingQuestion: "Do you mean database snapshots?",
  source: "ollama",
  model: "qwen3.5:2b",
  notes: [],
  original: routing("Original model"),
  optimized: routing("Rewrite model"),
};

function mount(draft = prompt) {
  const client = new QueryClient();
  const onApply = vi.fn();
  const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const view = render(<PromptOptimizer draft={draft} maxTokens={1024} onApply={onApply} />, { wrapper });
  return { ...view, onApply, changeDraft: (text: string) => view.rerender(<PromptOptimizer draft={text} maxTokens={1024} onApply={onApply} />) };
}

async function openPreview() {
  await userEvent.click(screen.getByRole("button", { name: "Optimize prompt" }));
  return within(await screen.findByRole("dialog", { name: "Optimize prompt" }));
}

afterEach(() => vi.unstubAllGlobals());

describe("Prompt optimizer", { timeout: 20_000 }, () => {
  it("compares both routes and applies only after confirmation", async () => {
    const send = vi.fn(async (_url: string, _request: RequestInit) => Response.json(response));
    vi.stubGlobal("fetch", send);
    const view = mount();
    expect(send).not.toHaveBeenCalled();

    const dialog = await openPreview();
    expect(await dialog.findByText(response.optimizedPrompt)).toBeVisible();
    expect(dialog.getByRole("link", { name: /Original model/ })).toBeVisible();
    expect(dialog.getByRole("link", { name: /Rewrite model/ })).toBeVisible();
    expect(dialog.getByText(response.clarifyingQuestion!)).toBeVisible();
    expect(send.mock.calls[0]?.[0]).toMatch(/\/routing\/optimize$/);
    expect(JSON.parse(String(send.mock.calls[0]?.[1].body))).toEqual({ prompt, max_tokens: 1024 });
    expect(view.onApply).not.toHaveBeenCalled();

    await userEvent.click(dialog.getByRole("button", { name: "Apply rewrite" }));
    expect(view.onApply).toHaveBeenCalledExactlyOnceWith(response.optimizedPrompt);
  });

  it("prevents applying a late result after the draft changes", async () => {
    let finish: (result: Response) => void = () => undefined;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { finish = resolve; })));
    const view = mount();
    const dialog = await openPreview();
    expect(dialog.getByRole("button", { name: "Apply rewrite" })).toBeDisabled();
    view.changeDraft("New draft");
    finish(Response.json(response));
    expect(await dialog.findByText(/draft or its settings changed/)).toBeVisible();
    expect(dialog.getByRole("button", { name: "Apply rewrite" })).toBeDisabled();
    expect(view.onApply).not.toHaveBeenCalled();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.getByRole("button", { name: "Optimize prompt" })).toHaveFocus());
  });

  it("reports an unchanged fallback draft without enabling apply", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...response, optimizedPrompt: prompt, source: "baseline", model: null })));
    const view = mount();
    const dialog = await openPreview();
    expect(await dialog.findByText("The editor found no changes to suggest.")).toBeVisible();
    expect(dialog.getByRole("button", { name: "Apply rewrite" })).toBeDisabled();
    await userEvent.click(dialog.getByRole("button", { name: "Keep original" }));
    expect(view.onApply).not.toHaveBeenCalled();
  });
});
