import { readFileSync } from "node:fs";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { describe, expect, it, vi } from "vitest";
import { promptTestInputSchema, promptTestResultSchema } from "../../src/lib/api/schemas";
import type { BenchExecutor, ExecResult } from "../bench/engine/engine";
import { loadCatalogIndex } from "../catalog/load";
import { errorResponseBody } from "../core/errors";
import { picoPerTokenFromPerMTok } from "../core/money";
import { defaultPolicy } from "../router/policy";
import { createPromptTestApi } from "../gateway/prompt-test-api";
import {
  estimatePromptTestPico, minimumBudgetPico, promptTokenBound, renderVariant, runPromptTest, worstCaseCallPico, type PromptTestEndpoint,
} from "./prompt-test";

const free: PromptTestEndpoint = { providerId: "ollama", pricing: { promptPico: 0, completionPico: 0 }, contextLength: 32_768 };
const priced: PromptTestEndpoint = {
  providerId: "openai",
  pricing: { promptPico: picoPerTokenFromPerMTok(1), completionPico: picoPerTokenFromPerMTok(4) },
  contextLength: 1_000,
};

function parse(overrides: Record<string, unknown> = {}) {
  return promptTestInputSchema.parse({
    modelId: "ollama/qwen3.5-2b",
    variants: ["Answer: {{input}}", "Reply with only the capital city. {{input}}"],
    examples: Array.from({ length: 10 }, (_, index) => ({ input: `Country ${index}`, expected: `City ${index}` })),
    check: "contains",
    budgetUsd: 1,
    ...overrides,
  });
}

/** Variant 0 always misses; any other variant answers with the expected city. */
function executor(behave?: (content: string) => Partial<ExecResult>): BenchExecutor & { execute: ReturnType<typeof vi.fn> } {
  const execute = vi.fn<BenchExecutor["execute"]>(async (request) => {
    const content = request.messages[0]!.content;
    const city = /Country (\d+)/.exec(content)?.[1];
    const base: ExecResult = {
      output: content.startsWith("Answer:") ? "I am not sure." : `City ${city}`,
      finishReason: "stop", servedModel: "ollama/qwen3.5-2b", ttfbMs: 5, totalMs: 10, tokensIn: 10, tokensOut: 3, costPico: 0,
    };
    return { ...base, ...behave?.(content) };
  });
  return { execute };
}

describe("prompt variants", () => {
  it("fills the placeholder or appends the example", () => {
    expect(renderVariant("Translate: {{input}} please", "hola")).toBe("Translate: hola please");
    expect(renderVariant("Translate to English.", "hola")).toBe("Translate to English.\n\nhola");
  });

  it("validates the request at the boundary", () => {
    expect(promptTestInputSchema.safeParse({ ...parse(), budgetUsd: undefined }).success).toBe(false);
    expect(promptTestInputSchema.safeParse({ ...parse(), variants: ["only one"] }).success).toBe(false);
    expect(promptTestInputSchema.safeParse({ ...parse(), variants: ["a", "b", "c"] }).success).toBe(false); // 30 calls
    expect(promptTestInputSchema.safeParse({ ...parse(), check: "regex", examples: [{ input: "x", expected: "(" }] }).success).toBe(false);
  });

  it("prices the estimate and worst case in exact integers", () => {
    const input = parse({ examples: [{ input: "hi", expected: "hello" }], maxTokens: 100 });
    const estimate = estimatePromptTestPico(input, priced);
    expect(Number.isSafeInteger(estimate)).toBe(true);
    // The longest rendered prompt is 36 bytes, plus 64 framing tokens; far below the 1,000-token window.
    expect(promptTokenBound("Answer: hi")).toBe(74);
    expect(promptTokenBound("Reply with only the capital city. hi")).toBe(100);
    expect(worstCaseCallPico(input, priced)).toBe(100 * picoPerTokenFromPerMTok(1) + 100 * picoPerTokenFromPerMTok(4));
    expect(promptTokenBound("é")).toBe(66);
    expect(minimumBudgetPico(input, priced)).toBe(estimate + worstCaseCallPico(input, priced));
    expect(estimatePromptTestPico(input, free)).toBe(0);
  });
});

describe("runPromptTest", () => {
  it("pins the provider, pairs examples and calls a consistent improvement clearly better", async () => {
    const run = executor();
    const result = promptTestResultSchema.parse(await runPromptTest(parse(), free, run));
    expect(run.execute).toHaveBeenCalledTimes(20);
    expect(run.execute.mock.calls[0]![0]).toMatchObject({
      promptTokenBound: promptTokenBound("Answer: Country 0"),
      disableLocalThinking: true,
      pinProvider: true, providerId: "ollama", temperature: 0, candidate: { kind: "model", modelId: "ollama/qwen3.5-2b", providerId: "ollama" },
    });
    // Example-major order: both variants see example 0 before either sees example 1.
    expect(run.execute.mock.calls.slice(0, 2).map(([request]) => request.benchItemId)).toEqual(["prompt-test:0:0", "prompt-test:1:0"]);
    expect(result.variants.map((variant) => variant.passes)).toEqual([0, 10]);
    expect(result.variants[1]!.comparison).toMatchObject({ wins: 10, losses: 0, verdict: "clearly-better" });
    expect(result.variants[1]!.comparison!.adjustedPValue).toBeLessThan(0.05);
    expect(result.summary).toMatch(/^The original passed 0\/10 .* Variant 2 passed 10\/10 .* is clearly better\.$/);
  });

  it("says no clear difference when there are too few examples", async () => {
    const result = await runPromptTest(parse({ examples: parse().examples.slice(0, 3) }), free, executor());
    expect(result.variants[1]!.comparison).toMatchObject({ wins: 3, losses: 0, verdict: "no-clear-difference" });
    expect(result.summary).toContain("no clear difference");
    expect(result.summary).not.toContain("clearly better");
  });

  it("explains empty answers cut off by the token limit", async () => {
    const run = executor(() => ({ output: "", finishReason: "length" }));
    const result = await runPromptTest(parse({ examples: parse().examples.slice(0, 2) }), free, run);
    expect(result.items.every((item) => item.passed === false && /token limit/.test(item.error ?? ""))).toBe(true);
    expect(result.summary).toMatch(/hit the token limit before replying/);
  });

  it("stops at the spending limit and skips the rest", async () => {
    const perCall = 1_000_000; // 1 micro-USD
    const run = executor();
    run.execute.mockImplementation(async (request) => {
      const settle = await request.reserveSpend!(perCall);
      if (!settle) {
        return { output: "", finishReason: "error", servedModel: "", ttfbMs: 0, totalMs: 0, tokensIn: 0, tokensOut: 0, costPico: 0,
          error: { code: "budget_exhausted", message: "The remaining budget cannot cover this attempt." } };
      }
      await settle(perCall);
      return { output: "City 0", finishReason: "stop", servedModel: "m", ttfbMs: 1, totalMs: 2, tokensIn: 1, tokensOut: 1, costPico: perCall };
    });
    const result = await runPromptTest(parse({ budgetUsd: 0.000003 }), free, run);
    expect(result.stoppedAtBudget).toBe(true);
    expect(run.execute).toHaveBeenCalledTimes(4);
    expect(result.items.filter((item) => item.passed === null)).toHaveLength(17);
    expect(result.spentUsd).toBeCloseTo(0.000003, 9);
    expect(result.summary).toMatch(/stopped at the spending limit/);
  });
});

describe("prompt test API", () => {
  const catalog = loadCatalogIndex(readFileSync("catalog/snapshot.json", "utf8"));
  const endpoint = catalog.listModels().flatMap((model) => catalog.getEndpoints(model.id))
    .find((candidate) => candidate.status === "active" && candidate.pricing.completionPico > 0 && candidate.contextLength > 0)!;

  function api(run?: BenchExecutor) {
    const app = new Hono();
    app.route("/", createPromptTestApi({
      routing: { catalog, policy: defaultPolicy(), configuredProviders: new Set([endpoint.providerId]) },
      ...(run ? { executor: run } : {}),
    }));
    app.onError((error, c) => {
      const { status, body } = errorResponseBody(error);
      return c.json(body, status as ContentfulStatusCode);
    });
    return (body: unknown) => app.request("/admin/api/prompts/test", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
  }
  const body = { ...parse({ modelId: endpoint.modelId, examples: parse().examples.slice(0, 2) }) };

  it("refuses a limit below the estimate plus one call's worst case, before calling anything", async () => {
    const run = executor();
    const response = await api(run)({ ...body, budgetUsd: 0.000001 });
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).toMatch(/spending limit of at least \$/);
    expect(run.execute).not.toHaveBeenCalled();
  });

  it("refuses unknown models and models with no ready provider", async () => {
    expect((await api(executor())({ ...body, modelId: "nobody/nothing" })).status).toBe(400);
    expect((await api(executor())({ ...body, providerId: "not-configured" })).status).toBe(400);
  });

  it("runs on the cheapest ready provider option when the limit covers it", async () => {
    const run = executor();
    const response = await api(run)({ ...body, budgetUsd: 5 });
    expect(response.status).toBe(200);
    const result = promptTestResultSchema.parse(await response.json());
    expect(result.providerId).toBe(endpoint.providerId);
    expect(run.execute).toHaveBeenCalledTimes(4);
  });
});
