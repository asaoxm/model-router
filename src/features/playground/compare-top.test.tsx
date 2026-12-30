import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { PropsWithChildren } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SnackbarProvider } from "@/components/ui";
import type { SmartRoutingResult } from "@/lib/api/schemas";
import { pickShortlist } from "./compare-top";
import { PlaygroundView } from "./playground-view";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/hooks/use-media-query", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/hooks/use-media-query")>()),
  useWindowSizeClass: () => "expanded",
}));

type Option = SmartRoutingResult["available"][number];

function option(modelId: string, providerId: string, extra: Partial<Option> = {}): Option {
  return {
    modelId, modelName: modelId, providerId, providerName: providerId, configured: true,
    estimatedCostUsd: 0, evidence: "catalog", reasoning: ["Fits the task."], surface: "gateway", chance: null, points: 0, ...extra,
  };
}

function shortlist(available: Option[]): SmartRoutingResult {
  const advice = { recommended: false, reason: "Not needed." };
  return {
    assessment: {
      task: "code", complexity: "simple", modalities: ["text"], structuredOutput: false, estimatedOutputTokens: 64,
      notes: [], research: advice, planning: advice, decomposition: { ...advice, steps: [] },
    },
    available, overall: available, native: [], notes: [], work: { kind: "chat", guessed: true }, picks: [], outside: null,
  };
}

describe("pickShortlist", () => {
  it("keeps the first three distinct models the gateway can run, in rank order", () => {
    const picks = pickShortlist(shortlist([
      option("a/one", "p1"),
      option("a/one", "p2"),
      option("b/two", "p3", { configured: false }),
      option("c/three", "p4", { surface: "native" }),
      option("d/four", "p5"),
      option("e/five", "p6"),
      option("f/six", "p7"),
    ]));
    expect(picks).toEqual([
      { modelId: "a/one", providerId: "p1", evidence: "catalog" },
      { modelId: "d/four", providerId: "p5", evidence: "catalog" },
      { modelId: "e/five", providerId: "p6", evidence: "catalog" },
    ]);
  });
});

function sse(text: string): Response {
  const body = `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`;
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={client}>
      <SnackbarProvider>{children}</SnackbarProvider>
    </QueryClientProvider>
  );
  return render(<PlaygroundView />, { wrapper });
}

beforeEach(() => {
  window.localStorage.clear();
  // jsdom has no layout, so the transcript's auto-scroll needs a stand-in.
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => vi.unstubAllGlobals());

// Full Playground renders are slow when the whole suite runs in parallel.
describe("Compare top 3", { timeout: 20_000 }, () => {
  it("sends the draft to each shortlisted model with its provider pinned, then records the best answer", async () => {
    const chats: Array<Record<string, unknown>> = [];
    const recommendations: Array<Record<string, unknown>> = [];
    const labelCalls: Array<{ method: string; url: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      if (url.includes("/labels")) {
        labelCalls.push({ method: init?.method ?? "GET", url, body });
        return init?.method === "DELETE"
          ? Response.json({ ok: true })
          : Response.json({ ...body, createdAt: 1, promptHash: "h", task: "code", prompt: null,
            candidates: (body.candidates as Array<{ modelId: string; providerId?: string }>)
              .map((candidate) => ({ modelId: candidate.modelId, providerId: candidate.providerId ?? null })) }, { status: 201 });
      }
      if (url.endsWith("/routing/recommend")) {
        recommendations.push(body);
        return Response.json(shortlist([option("ollama/qwen3.5-2b", "ollama"), option("openai/gpt-5-mini", "openai")]));
      }
      if (url.endsWith("/chat/completions")) {
        chats.push(body);
        return sse(`Answer from ${String(body.model)}`);
      }
      return new Response("not found", { status: 404 });
    }));

    mount();
    const composer = await screen.findByLabelText("Message");
    await userEvent.click(composer);
    await userEvent.paste("Parse ISO dates in Python");
    await userEvent.click(screen.getByRole("button", { name: "Compare top 3" }));

    expect(await screen.findByText("Answer from ollama/qwen3.5-2b")).toBeVisible();
    expect(await screen.findByText("Answer from openai/gpt-5-mini")).toBeVisible();
    expect(recommendations).toEqual([expect.objectContaining({ prompt: "Parse ISO dates in Python", max_tokens: 1024 })]);
    expect(chats.map((chat) => [chat.model, chat.provider])).toEqual([
      ["ollama/qwen3.5-2b", { only: ["ollama"], allow_fallbacks: false }],
      ["openai/gpt-5-mini", { only: ["openai"], allow_fallbacks: false }],
    ]);

    const pick = await screen.findByRole("button", { name: "Best answer: gpt-5-mini" });
    expect(pick).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(pick);
    expect(pick).toHaveAttribute("aria-pressed", "true");
    expect(screen.getAllByText("Your pick")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Best answer: qwen3.5-2b" })).toHaveAttribute("aria-pressed", "false");

    await waitFor(() => {
      const saved = JSON.parse(window.localStorage.getItem("mr.playground.v1") ?? "{}") as {
        turns?: Array<{ winner?: string }>;
        columns?: Array<{ model: string }>;
      };
      const winner = saved.turns?.[0]?.winner;
      expect(saved.columns?.find((_, index) => String.fromCharCode(97 + index) === winner)?.model).toBe("openai/gpt-5-mini");
    });

    await waitFor(() => expect(labelCalls).toHaveLength(1));
    expect(labelCalls[0]).toMatchObject({
      method: "POST",
      body: {
        prompt: "Parse ISO dates in Python",
        winnerModelId: "openai/gpt-5-mini",
        candidates: [
          { modelId: "ollama/qwen3.5-2b", providerId: "ollama" },
          { modelId: "openai/gpt-5-mini", providerId: "openai" },
        ],
      },
    });

    // Clicking the pick again clears it, here and on the server.
    await userEvent.click(pick);
    expect(pick).toHaveAttribute("aria-pressed", "false");
    await waitFor(() => expect(labelCalls).toHaveLength(2));
    expect(labelCalls[1]!.method).toBe("DELETE");
    expect(labelCalls[1]!.url).toMatch(new RegExp(`/labels/${String(labelCalls[0]!.body.id)}$`));
  });

  it("explains when fewer than two ready models fit and sends nothing", async () => {
    const send = vi.fn(async (url: string) =>
      url.endsWith("/routing/recommend")
        ? Response.json(shortlist([option("ollama/qwen3.5-2b", "ollama")]))
        : new Response("unexpected", { status: 500 }),
    );
    vi.stubGlobal("fetch", send);

    mount();
    await userEvent.click(await screen.findByLabelText("Message"));
    await userEvent.paste("Hello");
    await userEvent.click(screen.getByRole("button", { name: "Compare top 3" }));

    // The snackbar may also mirror its text into a live region.
    expect((await screen.findAllByText(/Only one ready model fits this prompt/))[0]).toBeVisible();
    expect(send.mock.calls.some(([url]) => String(url).endsWith("/chat/completions"))).toBe(false);
    expect(screen.queryByText("Your pick")).toBeNull();
  });
});
