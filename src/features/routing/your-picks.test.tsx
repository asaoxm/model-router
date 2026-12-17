import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EvidenceBadge } from "@/components/evidence-badge";
import { YourPicks } from "./your-picks";

function mount(summary: unknown) {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(summary)));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return render(<YourPicks />, { wrapper });
}

afterEach(() => vi.unstubAllGlobals());

describe("Your picks", () => {
  it("teaches with one sentence and one button when there are no picks", async () => {
    mount({ labels: 0, minComparisons: 3, weight: 16, rows: [] });
    expect(await screen.findByText("Compare models in Playground and pick the best answer to start.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Open Playground" })).toBeVisible();
  });

  it("groups tallies by task and says which ones shape ranking", async () => {
    mount({
      labels: 4, minComparisons: 3, weight: 16,
      rows: [
        { task: "Coding", modelId: "ollama/qwen3.5-2b", wins: 3, comparisons: 4, chanceWins: 2, low: 0.3, high: 0.95, active: true },
        { task: "Coding", modelId: "ollama/mulehunter-qwen-latest", wins: 1, comparisons: 2, chanceWins: 1, low: 0.09, high: 0.91, active: false },
      ],
    });
    const coding = within(await screen.findByRole("region", { name: "Coding picks" }));
    expect(coding.getByText("Picked 3 of 4")).toBeVisible();
    expect(coding.getByText("Likely win rate 30%–95%")).toBeVisible();
    expect(coding.getByText("Shapes ranking")).toBeVisible();
    expect(coding.getByText("1 more to count")).toBeVisible();
  });
});

describe("EvidenceBadge", () => {
  it.each([
    ["user", "Your picks"],
    ["benchmark", "Measured"],
    ["catalog", "Estimated"],
  ] as const)("labels %s evidence as %s with a description", (evidence, label) => {
    render(<EvidenceBadge evidence={evidence} />);
    expect(screen.getByText(label)).toBeVisible();
    expect(screen.getByText(label).closest("[title]")?.getAttribute("title")).toBeTruthy();
  });
});
