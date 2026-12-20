import { describe, expect, it } from "vitest";
import type { AccessKey } from "../../src/lib/api/schemas";
import { applyKeyRules } from "./key-rules";

const key = (overrides: Partial<AccessKey> = {}): AccessKey => ({
  id: "key_1", name: "k", note: null, prefix: "sk-mr-abc", createdAt: 0, lastUsedAt: null, privacy: "any", defaultRoute: null, ...overrides,
});
const local = ["ollama"];

describe("access key rules", () => {
  it("leaves requests alone without a key or rules", () => {
    expect(applyKeyRules({ model: "auto" }, null, local)).toEqual({ model: "auto" });
    expect(applyKeyRules({ model: "auto" }, key(), local)).toEqual({ model: "auto" });
  });

  it("uses the key's default route only for auto", () => {
    expect(applyKeyRules({ model: "auto" }, key({ defaultRoute: "router/cheapest" }), local).model).toBe("router/cheapest");
    expect(applyKeyRules({ model: "router/auto" }, key({ defaultRoute: "router/cascade" }), local).model).toBe("router/cascade");
    expect(applyKeyRules({ model: "acme/one" }, key({ defaultRoute: "router/cheapest" }), local).model).toBe("acme/one");
  });

  it("adds zero retention on top of the caller's provider preferences", () => {
    expect(applyKeyRules({ model: "m", provider: { order: ["p1"], zdr: false } }, key({ privacy: "zdr" }), local))
      .toEqual({ model: "m", provider: { order: ["p1"], zdr: true } });
  });

  it("limits a local-only key to local providers, and refuses when none is left", () => {
    expect(applyKeyRules({ model: "m" }, key({ privacy: "local" }), local).provider).toEqual({ only: ["ollama"] });
    expect(applyKeyRules({ model: "m", provider: { only: ["ollama", "p1"] } }, key({ privacy: "local" }), local).provider)
      .toEqual({ only: ["ollama"] });
    expect(() => applyKeyRules({ model: "m", provider: { only: ["p1"] } }, key({ privacy: "local" }), local)).toThrow("local models only");
  });
});
