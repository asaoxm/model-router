import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { PropsWithChildren } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PromptVersion } from "@/lib/api/schemas";
import { groupVersions, PromptHistorySheet } from "./prompt-history";

const version = (id: string, createdAt: number, extra: Partial<PromptVersion> = {}): PromptVersion => ({
  id, createdAt, family: "Capitals", prompt: "Capital of {{input}}?", label: "Variant 1 (original)", modelId: "ollama/qwen3.5-2b",
  check: "exact", passes: 1, completed: 6, verdict: null, adjustedPValue: null, recommended: false, ...extra,
});
const saved = [
  version("a", 1),
  version("b", 2, { prompt: "Capital of {{input}}? Reply with the city alone.", label: "Variant 2 · Fixed from failures", passes: 6, verdict: "clearly-better", recommended: true }),
  version("c", 3, { family: "Sentiment", prompt: "Classify {{input}}" }),
];

function mount(versions: PromptVersion[]) {
  const deleted: string[] = [];
  const applied: string[] = [];
  const improve = vi.fn();
  let current = [...versions];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "DELETE") {
      const id = decodeURIComponent(url.split("/").at(-1)!);
      deleted.push(id);
      current = current.filter((entry) => entry.id !== id);
      return Response.json({ ok: true });
    }
    return Response.json({ versions: current });
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  render(<PromptHistorySheet open onOpenChange={() => undefined} onApply={(prompt) => applied.push(prompt)} onImprove={improve} />, { wrapper });
  return { deleted, applied, improve, dialog: within(screen.getByRole("dialog", { name: "Prompt history" })) };
}

afterEach(() => vi.unstubAllGlobals());

describe("Prompt history", () => {
  it("groups versions by prompt, newest first", () => {
    expect(groupVersions(saved).map((group) => [group.family, group.versions.map((entry) => entry.id)])).toEqual([
      ["Sentiment", ["c"]], ["Capitals", ["b", "a"]],
    ]);
  });

  it("shows scores, what changed from the version before, and puts a version in the composer", async () => {
    const { applied, deleted, dialog } = mount(saved);
    const capitals = within(await dialog.findByRole("region", { name: "Capitals" }));
    expect(capitals.getByText("Recommended")).toBeVisible();
    expect(capitals.getByText(/passed 6\/6 · exact check/)).toBeVisible();
    await userEvent.click(capitals.getByRole("button", { name: "Changes from Variant 1 (original)" }));
    expect(capitals.getByText("Reply with the city alone.", { selector: "ins", exact: false })).toBeVisible();
    await userEvent.click(capitals.getAllByRole("button", { name: "Use this version" })[0]!);
    expect(applied).toEqual(["Capital of {{input}}? Reply with the city alone."]);
    await userEvent.click(capitals.getByRole("button", { name: "Delete Variant 1 (original)" }));
    await vi.waitFor(() => expect(deleted).toEqual(["a"]));
  });

  it("has one sentence and one button when empty", async () => {
    const { improve, dialog } = mount([]);
    await dialog.findByText(/No saved versions yet\./);
    await userEvent.click(dialog.getByRole("button", { name: "Open Improve prompt" }));
    expect(improve).toHaveBeenCalled();
  });
});
