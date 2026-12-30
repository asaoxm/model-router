import { describe, expect, it } from "vitest";
import { isModifiedCopy, makerOf, modelGroup, originalIds, usualOffer } from "./model-identity";
import type { CatalogEndpoint } from "../catalog/schema";

const offer = (providerId: string, price: number) => ({
  modelId: "openai/gpt-6.1-terra",
  endpoint: { id: `${providerId}/x`, providerId, pricing: { promptPico: price, completionPico: price * 5 } } as CatalogEndpoint,
});

describe("model identity", () => {
  it("finds the maker behind a reseller", () => {
    expect(["runware/deepseek-v4.1-flash-latest", "z-ai/glm-5.3", "claude-sonnet-5", "~openai/gpt-astra-latest", "tofino-3"].map(makerOf))
      .toEqual(["deepseek", "zhipuai", "anthropic", "openai", ""]);
  });

  it("groups dates, resales and speed settings, but not sizes or versions", () => {
    const same = ["deepseek/deepseek-v4.1-flash-1214", "runware/deepseek-v4.1-flash-latest", "deepseek-v4.1-flash-1017-ultrafast", "deepseek/deepseek-v4.1-flash:thinking"];
    expect(new Set(same.map(modelGroup)).size).toBe(1);
    const different = ["anthropic/claude-opus-5-5", "anthropic/claude-opus-5-6", "qwen/qwen3.5-4b", "qwen/qwen3.5-9b", "zhipuai/glm-5.3", "zhipuai/glm-5.3-flash"];
    expect(new Set(different.map(modelGroup)).size).toBe(different.length);
    expect(modelGroup("anthropic/claude-haiku-4-5-20251001")).toBe(modelGroup("claude-haiku-4.5"));
  });

  it("prefers the maker's own id with a fixed name", () => {
    expect(originalIds(["runware/deepseek-v4.1-flash-latest", "deepseek/deepseek-v4.1-flash-latest", "deepseek/deepseek-v4.1-flash-1214"]))
      .toEqual(["deepseek/deepseek-v4.1-flash-1214"]);
    expect(originalIds(["alibaba/glm-9-prime"])).toEqual(["alibaba/glm-9-prime"]);
  });

  it("recognises changed copies", () => {
    for (const id of ["x/glm-5.3-flash-cybersecurity", "x/kimi-k3.1-pro-abliterated", "openai/gpt-6.3-astra-healthcare"]) expect(isModifiedCopy(id), id).toBe(true);
    for (const id of ["openai/gpt-6.3-astra", "meta/llama-3.2-3b-instruct", "anthropic/claude-opus-5-6"]) expect(isModifiedCopy(id), id).toBe(false);
  });

  it("shows the maker's price, then the middle one, and never an unproven $0", () => {
    expect(usualOffer([offer("cheap", 1), offer("openai", 10), offer("other", 20)]).endpoint.providerId).toBe("openai");
    expect(usualOffer([offer("plan", 0), offer("a", 1), offer("b", 5), offer("c", 9)]).endpoint.providerId).toBe("b");
  });
});
