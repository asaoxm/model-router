import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SnackbarProvider } from "@/components/ui";
import type { PromptOptimization, SmartRoutingResult } from "@/lib/api/schemas";
import { Guide } from "./guide";
import { clearHandoff, readHandoff } from "./handoff";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const DRAFT = "Tell the team the new time. Do not mention the budget.";
const advice = { recommended: false, reason: "" };
const routing = (kind: "chat" | "agent"): SmartRoutingResult => ({
  assessment: { task: "Write", complexity: "simple", modalities: ["text"], structuredOutput: false, estimatedOutputTokens: 1, notes: [], research: advice, planning: advice, decomposition: { ...advice, steps: [] } },
  available: [], overall: [], native: [], notes: [], work: { kind, guessed: true }, outside: null,
  picks: [{ kind: "best", note: null, option: { modelId: "m/opus", modelName: "Opus", providerId: "p", providerName: "P", configured: false, estimatedCostUsd: 1, evidence: "catalog", reasoning: [], surface: "gateway", chance: null, points: 0 } }],
});

let sent: Array<{ url: string; body: Record<string, unknown> }> = [];
let question: string | null = null;
const copied = vi.fn();

beforeEach(() => {
  window.localStorage.clear();
  sent = [];
  question = null;
  copied.mockReset();
  push.mockReset();
  // The switch measures itself, and jsdom cannot.
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const body = JSON.parse(String(input instanceof Request ? await input.text() : init?.body)) as Record<string, unknown>;
    sent.push({ url, body });
    const kind = (body.work as "chat" | "agent" | undefined) ?? "chat";
    const optimized: PromptOptimization = {
      optimizedPrompt: `Better: ${body.prompt as string}`, changes: [], clarifyingQuestion: body.asked ? null : question,
      source: "ollama", model: "m", notes: [], original: routing(kind), optimized: routing(kind),
    };
    return new Response(JSON.stringify(url.includes("/recommend") ? routing(kind) : optimized), { headers: { "content-type": "application/json" } });
  }));
});
afterEach(() => { vi.unstubAllGlobals(); clearHandoff(); });

function open() {
  const user = userEvent.setup();
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: copied } });
  const view = render(<QueryClientProvider client={new QueryClient()}><SnackbarProvider><Guide /></SnackbarProvider></QueryClientProvider>);
  return { user, view };
}
async function ask(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByLabelText("What do you want to get done?"));
  await user.paste(DRAFT);
  await user.click(screen.getByRole("button", { name: "Get my prompt" }));
}

describe("guide", () => {
  it("asks one question, uses the answer and copies the prompt", async () => {
    question = "What is the new time?";
    const { user } = open();
    await ask(user);
    const field = await screen.findByLabelText("What is the new time?");
    await waitFor(() => expect(field).toHaveFocus());
    expect(await screen.findByText("Opus")).toBeVisible();
    await user.type(field, "3 pm{Enter}");
    const prompt = await screen.findByRole("textbox", { name: "Your prompt" });
    expect(prompt).toHaveValue(`Better: ${DRAFT}\n\nMore detail: What is the new time? 3 pm`);
    expect(sent.filter(({ url }) => url.includes("/optimize")).map(({ body }) => body.asked)).toEqual([undefined, true]);
    await user.click(screen.getByRole("button", { name: "Copy prompt" }));
    expect(copied).toHaveBeenCalledWith(`Better: ${DRAFT}\n\nMore detail: What is the new time? 3 pm`);
  });

  it("lets the user skip the question", async () => {
    question = "What is the new time?";
    const { user } = open();
    await ask(user);
    await user.click(await screen.findByRole("button", { name: "Skip" }));
    expect(await screen.findByRole("textbox", { name: "Your prompt" })).toHaveValue(`Better: ${DRAFT}`);
  });

  it("lays the prompt out for an agent without losing what the user typed", async () => {
    const { user } = open();
    await ask(user);
    const prompt = await screen.findByRole("textbox", { name: "Your prompt" });
    await user.click(screen.getByRole("button", { name: "Use my own words" }));
    await user.click(await screen.findByRole("radio", { name: "Coding agent" }));
    const button = await screen.findByRole("button", { name: "Copy for my agent" });
    expect(prompt).toHaveValue(DRAFT);
    await user.type(screen.getByLabelText("Where is the work? (optional)"), "docs/");
    await user.click(button);
    expect(copied.mock.calls[0]![0]).toContain("## Goal\nTell the team the new time.\n\n## Where\ndocs/\n\n## Limits\n- Do not mention the budget.");
    await user.click(screen.getByRole("switch", { name: "Ask for a plan first" }));
    expect(within(screen.getByRole("list", { name: "Follow-up messages" })).getAllByRole("listitem")).toHaveLength(2);
  });

  it("remembers used tasks in this browser and records whether they worked", async () => {
    const { user, view } = open();
    await ask(user);
    await screen.findByRole("textbox", { name: "Your prompt" });
    expect(screen.queryByText("Your recent tasks")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Open in Playground" }));
    expect(push).toHaveBeenCalledWith("/dashboard/playground");
    expect(readHandoff()).toBe(`Better: ${DRAFT}`);
    await user.click(screen.getByRole("button", { name: "Partly" }));
    view.unmount();
    open();
    expect(screen.getByRole("button", { name: "Partly" })).toHaveAttribute("aria-pressed", "true");
    expect(JSON.stringify(sent)).not.toContain("partly");
    await user.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.queryByText("Your recent tasks")).toBeNull();
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    expect(screen.getByText("Your recent tasks")).toBeVisible();
  });
});
