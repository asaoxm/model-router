import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RoutingSimulator } from "./simulator";

const row = (id: string, label: string, costUsd: number, model: string, unroutable = 0) => ({
  id, label, costUsd, routable: 10 - unroutable, unroutable, latencyMs: id === "fastest" ? null : 900,
  latencyCoverage: 1, topModels: [{ modelId: model, share: 1 }],
});

function mount(result: unknown) {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(result)));
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return render(<RoutingSimulator />, { wrapper });
}

afterEach(() => vi.unstubAllGlobals());

describe("Routing simulator", () => {
  it("compares each preset with what happened, in plain words", async () => {
    mount({
      days: 7, requests: 10, simulated: 10,
      actual: row("actual", "What happened", 0.4, "acme/big"),
      presets: [row("cheapest", "Cheapest", 0.1, "acme/mini", 2), row("fastest", "Fastest", 0.39, "acme/fast"), row("large", "Large models", 0.8, "acme/max")],
      notes: ["No model was called."],
    });
    fireEvent.click(screen.getByRole("button", { name: "Run simulation" }));
    expect(await screen.findByText("10 requests replayed")).toBeVisible();
    expect(screen.getByText("75% cheaper")).toBeVisible();
    expect(screen.getByText("About the same cost")).toBeVisible();
    expect(screen.getByText("100% more")).toBeVisible();
    expect(screen.getByText("Mostly acme/mini · 2 couldn't route")).toBeVisible();
    expect(screen.getByText("Latency not measured")).toBeVisible();
    expect(screen.getByRole("button", { name: "Run again" })).toBeVisible();
  });

  it("has one sentence and one button when there is nothing to replay", async () => {
    mount({ days: 7, requests: 0, simulated: 0, actual: row("actual", "What happened", 0, "x"), presets: [], notes: [] });
    fireEvent.click(screen.getByRole("button", { name: "Run simulation" }));
    expect(await screen.findByText("No recent requests to replay yet.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Open Playground" })).toBeVisible();
  });
});
