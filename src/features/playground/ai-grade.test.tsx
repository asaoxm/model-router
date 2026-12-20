import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AiGrade } from "./ai-grade";

const candidates = [
  { columnId: "a", modelId: "acme/mini", label: "mini", content: "Paris." },
  { columnId: "b", modelId: "acme/max", label: "max", content: "Paris is the capital of France." },
];

function mount(result: unknown, onUse = vi.fn(), picked?: string) {
  const fetch = vi.fn(async () => Response.json(result));
  vi.stubGlobal("fetch", fetch);
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  render(<AiGrade prompt="Capital of France?" candidates={candidates} picked={picked} onUse={onUse} />, { wrapper });
  return { fetch, onUse };
}

afterEach(() => vi.unstubAllGlobals());

describe("AI grader in Compare", () => {
  it("suggests a pick with its reason and cost, and lets the user take it", async () => {
    const { fetch, onUse } = mount({ winnerId: "b", rationale: "It is complete.", graderModel: "big/judge", costUsd: 0.00004, budgetUsd: 0.02 });
    fireEvent.click(screen.getByRole("button", { name: "Ask an AI grader" }));
    expect(await screen.findByText("max")).toBeVisible();
    expect(screen.getByText(/It is complete\./)).toBeVisible();
    expect(screen.getByText(/graded by big\/judge · \$0\.0000/)).toBeVisible();
    const body = JSON.parse(String((fetch.mock.calls[0] as unknown[])[1] && ((fetch.mock.calls[0] as unknown[])[1] as RequestInit).body));
    expect(body.answers.map((answer: { modelId: string }) => answer.modelId)).toEqual(["acme/mini", "acme/max"]);
    fireEvent.click(screen.getByRole("button", { name: "Use this pick" }));
    expect(onUse).toHaveBeenCalledWith("b");
  });

  it("says so when there is no clear best, and offers no pick", async () => {
    mount({ winnerId: null, rationale: "The pick changed with the order.", graderModel: "g", costUsd: 0, budgetUsd: 0.02 });
    fireEvent.click(screen.getByRole("button", { name: "Ask an AI grader" }));
    expect(await screen.findByText(/No clear best\. The pick changed with the order\./)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Use this pick" })).toBeNull();
  });
});
