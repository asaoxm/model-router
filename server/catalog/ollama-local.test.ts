import { describe, expect, it } from "vitest";
import { withLocalOllama } from "./ollama-local";
import { snapshotSchema } from "./schema";

const snapshot = snapshotSchema.parse({
  version: "test", generatedAt: 1,
  source: { name: "test", url: "https://example.com", license: "test", attribution: "test" },
  counts: { providers: 0, models: 0, endpoints: 0 }, providers: [], models: [], endpoints: [],
});

describe("withLocalOllama", () => {
  it("adds only discovered local models as zero-cost local endpoints", () => {
    const result = withLocalOllama(snapshot, [{ name: "qwen3.5:2b", details: { parameter_size: "2B", quantization_level: "Q4_K_M" } }], "2026-12-02");
    expect(result.providers).toContainEqual(expect.objectContaining({ id: "ollama", kind: "local" }));
    expect(result.models).toContainEqual(expect.objectContaining({ id: "ollama/qwen3.5-2b", sizeClass: "tiny" }));
    expect(result.endpoints).toContainEqual(expect.objectContaining({ upstreamModelId: "qwen3.5:2b", local: true, quantization: "int4" }));
  });

  it("leaves out our prompt editor, which cannot chat", () => {
    const result = withLocalOllama(snapshot, [{ name: "router-prompt:4b-v1" }, { name: "qwen3.5:2b" }], "2026-12-02");
    expect(result.models.map(({ name }) => name)).toEqual(["qwen3.5:2b"]);
  });
});
