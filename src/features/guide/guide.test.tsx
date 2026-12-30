import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { configure, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SnackbarProvider } from "@/components/ui";
import type { PromptOptimization, SmartRoutingResult } from "@/lib/api/schemas";
import { clearAuthSession, setAuthSession } from "@/lib/auth/token-store";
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
/** What the server says about saving. */
let me: { canSave: boolean; consent: { agreed: boolean; at: number } | null; saved: number } = { canSave: false, consent: null, saved: 0 };
const copied = vi.fn();

beforeEach(() => {
  window.localStorage.clear();
  sent = [];
  question = null;
  me = { canSave: false, consent: null, saved: 0 };
  clearAuthSession();
  copied.mockReset();
  push.mockReset();
  // The switch measures itself, and jsdom cannot.
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const body = (init?.body ? JSON.parse(String(init.body)) : {}) as Record<string, unknown>;
    const reply = (value: unknown) => new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } });
    if (url.endsWith("/guide/me")) return reply(me);
    sent.push({ url, body });
    if (url.endsWith("/guide/consent")) return reply(me = { ...me, consent: { agreed: body.agreed as boolean, at: 1 } });
    if (url.includes("/guide/tasks")) { me = { ...me, saved: init?.method === "DELETE" ? 0 : 1 }; return reply({ ok: true }); }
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

// The page can take a while to update when every test file runs at once.
configure({ asyncUtilTimeout: 5_000 });

describe("guide", () => {
  it("asks one question, uses the answer and copies the prompt", async () => {
    question = "What is the new time?";
    const { user } = open();
    await ask(user);
    const field = await screen.findByLabelText("What is the new time?");
    await waitFor(() => expect(field).toHaveFocus());
    expect(await screen.findByText("Opus")).toBeVisible();
    await user.paste("3 pm");
    await user.keyboard("{Enter}");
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

  it("asks before it saves, and saves nothing after a no", async () => {
    me = { canSave: true, consent: null, saved: 0 };
    const { user } = open();
    await user.click(await screen.findByRole("button", { name: "No, don't keep them" }));
    await waitFor(() => expect(screen.queryByText("May we keep your tasks for our study?")).toBeNull());
    await ask(user);
    await user.click(await screen.findByRole("button", { name: "Copy prompt" }));
    await user.click(screen.getByRole("button", { name: "Yes" }));
    expect(sent.some(({ url }) => url.includes("/guide/tasks"))).toBe(false);
  });

  it("saves the question, the answer and the outcome after a yes, and deletes on request", async () => {
    me = { canSave: true, consent: null, saved: 0 };
    question = "What is the new time?";
    const { user } = open();
    await user.click(await screen.findByRole("button", { name: "Yes, keep my tasks" }));
    await ask(user);
    await user.click(await screen.findByLabelText("What is the new time?"));
    await user.paste("3 pm");
    await user.keyboard("{Enter}");
    await user.click(await screen.findByRole("button", { name: "Copy prompt" }));
    await user.click(await screen.findByRole("button", { name: "Yes" }));
    const saved = () => sent.filter(({ url }) => url.includes("/guide/tasks"));
    await waitFor(() => expect(saved().at(-1)!.body).toEqual({ outcome: "yes", used: null }));
    const tasks = saved().filter(({ url }) => !url.endsWith("/outcome")).map(({ body }) => body);
    expect(tasks[0]).toMatchObject({ draft: DRAFT, asked: "answered", question: "What is the new time?", answer: "3 pm", final: null, editor: "m" });
    expect(tasks.at(-1)!.final).toContain("3 pm");
    expect(tasks).toHaveLength(2);
    await user.click(await screen.findByRole("button", { name: "Delete" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete" }));
    expect(await screen.findByText("0 tasks saved.")).toBeVisible();
    expect(screen.queryByText("Your recent tasks")).toBeNull();
  });

  it("shows a friend only what they can use", async () => {
    setAuthSession({ accessToken: "t", expiresAt: Date.now() + 900_000, user: { id: "u1", email: "f@example.test", role: "member" } });
    window.localStorage.setItem("mr.guide.access.v1", JSON.stringify(["claude", "local"]));
    const { user } = open();
    await ask(user);
    await screen.findByRole("textbox", { name: "Your prompt" });
    expect(screen.queryByRole("button", { name: "Open in Playground" })).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByText("Models on this computer")).toBeNull();
    expect(sent.find(({ url }) => url.includes("/recommend"))!.body.access).toEqual(["claude"]);
    await user.click(screen.getByRole("button", { name: "Copy prompt" }));
    expect(window.localStorage.getItem("mr.guide.tasks.v1")).toBeNull();
    expect(window.localStorage.getItem("mr.guide.tasks.v1.u1")).not.toBeNull();
  });
});
