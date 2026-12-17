import { describe, expect, it, vi } from "vitest";
import { CatalogIndex } from "../../server/catalog/index";
import { discoverPreviewOllama, OLLAMA_PREVIEW_PROVIDER_ID, withPreviewOllama } from "./preview-ollama-roster";

const PIN = {
  name: "qwen3.5:4b-q4_K_M",
  digest: "d8b0f5e9760cd1682034f292d7ef72ec46f432149be0df7574bf2d6e92e38c04",
};
const otherPin = {
  name: "granite4:350m",
  digest: "5eee845b49c4b72ef9e385463a1e2ea9f6f937e08b019f3bbecec12bc1927221",
};
const now = Date.UTC(2026, 10, 30);

function catalog() {
  return CatalogIndex.fromSnapshot({
    version: "base", generatedAt: now, counts: { models: 1, providers: 0, endpoints: 0 },
    source: { name: "test", url: "https://example.test", license: "test", attribution: "test" },
    models: [{ id: "test/existing", name: "Base", author: "test", aliases: ["base"], contextLength: 2_048,
      modalities: { input: ["text"], output: ["text"] } }],
    providers: [], endpoints: [],
  });
}

describe("preview-only Ollama roster", () => {
  it("discovers pinned local builds with one nonredirecting metadata request", async () => {
    const send = vi.fn<typeof fetch>(async () => Response.json({ models: [
      { ...PIN, details: { context_length: 1_000_000 }, capabilities: ["completion", "vision", "tools"] },
      otherPin,
      { name: "unknown:cloud", digest: PIN.digest },
      { name: "qwen3.5:2b", digest: "different-build" },
    ] }));
    expect(await discoverPreviewOllama(send)).toEqual([
      { tag: otherPin.name, digest: otherPin.digest, contextLength: 1_024, vision: false, tools: false },
      { tag: PIN.name, digest: PIN.digest, contextLength: 262_144, vision: true, tools: true },
    ]);
    expect(send).toHaveBeenCalledExactlyOnceWith("http://127.0.0.1:11434/api/tags", expect.objectContaining({
      method: "GET", redirect: "error", signal: expect.any(AbortSignal),
    }));
  });

  it("excludes remote metadata, conflicting duplicate tags and non-chat descriptors", async () => {
    const send = vi.fn<typeof fetch>(async () => Response.json({ models: [
      { ...PIN, capabilities: ["completion"], remote_model: "service", remote_host: "example.test" },
      otherPin,
      { ...otherPin, digest: "different-build" },
      { name: "qwen3.5:2b", digest: "0689d44085e06d165161a8a9a1731344278cfb5aade63a3c3dbdb48ab54b130a", capabilities: ["embedding"] },
    ] }));
    expect(await discoverPreviewOllama(send)).toEqual([]);
  });

  it("falls back to no detected models for unavailable and invalid replies", async () => {
    const send = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 302 }))
      .mockResolvedValueOnce(Response.json({ unexpected: true }))
      .mockRejectedValueOnce(new DOMException("expired", "TimeoutError"));
    for (let index = 0; index < 3; index++) expect(await discoverPreviewOllama(send)).toEqual([]);
  });

  it("adds a separate model and endpoint while leaving the existing catalog intact", async () => {
    const base = catalog();
    const detected = await discoverPreviewOllama(vi.fn(async () => Response.json({ models: [
      { ...PIN, details: { context_length: 4_096 }, capabilities: ["completion", "vision", "tools"] },
    ] })));
    const overlay = withPreviewOllama(base, detected, now);
    const modelId = "ollama/qwen3.5-4b-q4-k-m";
    expect(base.getProvider(OLLAMA_PREVIEW_PROVIDER_ID)).toBeNull();
    expect(base.getModel(modelId)).toBeNull();
    expect(overlay.resolveId("base")).toBe("test/existing");
    expect(overlay.counts).toEqual({ models: 2, providers: 1, endpoints: 1 });
    expect(overlay.getProvider(OLLAMA_PREVIEW_PROVIDER_ID)).toMatchObject({
      kind: "local", auth: { scheme: "none" }, dataPolicy: { zdr: false },
    });
    expect(overlay.getEndpoints(modelId)).toEqual([expect.objectContaining({
      upstreamModelId: PIN.name, contextLength: 4_096, local: true, inputModalities: ["text", "image"],
      supportedParameters: ["response_format", "tools"], pricing: { promptPico: 0, completionPico: 0 },
    })]);
    expect(withPreviewOllama(overlay, detected, now)).toBe(overlay);
  });
});
