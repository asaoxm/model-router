import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Recommendation, SmartRoutingResult } from "@/lib/api/schemas";
import { AccessPicker, Picks, useAccess, WorkPicker } from "./picks";

const option = (modelName: string, extra: Partial<Recommendation> = {}): Recommendation => ({
  modelId: modelName, modelName, providerId: "p", providerName: "P", configured: false, estimatedCostUsd: 2.156,
  evidence: "benchmark", reasoning: [], surface: "gateway", chance: 0.8, points: 1, ...extra,
});
const result = (extra: Partial<SmartRoutingResult>) => ({ work: { kind: "agent", guessed: true }, picks: [], outside: null, ...extra }) as SmartRoutingResult;

function Access() {
  const [value, onChange] = useAccess();
  return <AccessPicker value={value} onChange={onChange} />;
}

beforeEach(() => window.localStorage.clear());

describe("model picks", () => {
  it("shows the price for the task, the chance and why a pick is missing", () => {
    render(<Picks result={result({ picks: [
      { kind: "best", option: option("Opus"), note: null }, { kind: "value", option: option("Terra", { estimatedCostUsd: 0.5 }), note: null },
      { kind: "free", option: null, note: "Start Ollama." },
    ], outside: option("Other", { chance: 0.9 }) })} />);
    expect(screen.getByText("About $2.2 for the task at API prices · 80% predicted chance of finishing")).toBeVisible();
    expect(screen.getByText("Start Ollama.")).toBeVisible();
    expect(screen.getByText(/Other is not on your list.*90%/)).toBeVisible();
  });

  it("joins the best result and best value when they are the same model", () => {
    render(<Picks result={result({ picks: [{ kind: "best", option: option("Opus"), note: null }, { kind: "value", option: option("Opus"), note: null }] })} />);
    expect(screen.getByRole("heading", { name: "Best result and best value" })).toBeVisible();
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });

  it("lets the user correct the kind of work", async () => {
    const onChange = vi.fn();
    render(<WorkPicker work={{ kind: "agent", guessed: true }} onChange={onChange} />);
    expect(screen.getByText(/Guessed from your text/)).toBeVisible();
    await userEvent.click(screen.getByText("Chat answer"));
    expect(onChange).toHaveBeenCalledWith("chat");
  });

  it("remembers what the user can use in this browser", async () => {
    const view = render(<Access />);
    await userEvent.click(screen.getByRole("button", { name: "Claude" }));
    view.unmount();
    render(<Access />);
    expect(screen.getByRole("button", { name: "Claude" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(screen.getByRole("button", { name: "Claude" }));
    expect(window.localStorage.getItem("mr.guide.access.v1")).toBe("[]");
  });
});
