import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { PropsWithChildren } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { modelSchema, type Model } from "@/lib/api/schemas";
import { ModelPicker } from "./model-picker";

function model(id: string, name: string): Model {
  return modelSchema.parse({
    id, author: id.split("/")[0], slug: id.split("/")[1], name, description: null,
    contextWindow: 32_768, maxOutput: null, capabilities: [], inputPricePerMTok: 0, outputPricePerMTok: 0,
    providerCount: 1, ready: true, tier: "small", releasedAt: 0,
  });
}

const qwen = model("ollama/qwen3.5-2b", "qwen3.5:2b");
const cloud = model("openai/gpt-5-mini", "GPT-5 mini");

function page(items: Model[]) {
  return Response.json({ items, total: items.length, nextCursor: null });
}

afterEach(() => vi.unstubAllGlobals());

describe("Model picker", { timeout: 20_000 }, () => {
  it("lists local Ollama models in their own section and selects one", async () => {
    const send = vi.fn(async (url: string) => page(url.includes("provider=ollama") ? [qwen] : [qwen, cloud]));
    vi.stubGlobal("fetch", send);
    const onChange = vi.fn();
    const client = new QueryClient();
    const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    render(<ModelPicker value="router/smart" onChange={onChange} />, { wrapper });

    await userEvent.click(screen.getByRole("button", { name: /Model:/ }));
    const list = within(await screen.findByRole("listbox", { name: "Model options" }));
    // Section heading plus the row's badge.
    expect(await list.findAllByText("Local")).toHaveLength(2);
    // The local model appears once, under Local, not again under Models.
    expect(await list.findByText("gpt-5-mini")).toBeInTheDocument();
    expect(list.getAllByRole("option", { name: /qwen3\.5/ })).toHaveLength(1);

    await userEvent.click(list.getByRole("option", { name: /qwen3\.5:2b/ }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith("ollama/qwen3.5-2b");
  });
});
