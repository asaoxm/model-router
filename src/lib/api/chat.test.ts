import { afterEach, describe, expect, it, vi } from "vitest";
import { streamChat } from "./chat";

afterEach(() => vi.unstubAllGlobals());

async function sentBody(model: string): Promise<Record<string, unknown>> {
  const send = vi.fn(async (_url: string, _init: RequestInit) => new Response("nope", { status: 500 }));
  vi.stubGlobal("fetch", send);
  await streamChat({ model, messages: [{ role: "user", content: "hi" }], maxTokens: 1024, onToken: () => undefined }).catch(() => undefined);
  return JSON.parse(String(send.mock.calls[0]?.[1].body)) as Record<string, unknown>;
}

describe("streamChat", () => {
  it("turns reasoning off for local Ollama models", async () => {
    expect((await sentBody("ollama/qwen3.5-2b")).reasoning).toEqual({ effort: "none" });
  });

  it("leaves reasoning to the provider for other models", async () => {
    expect(await sentBody("openai/gpt-5-mini")).not.toHaveProperty("reasoning");
  });
});
