import { readFileSync } from "node:fs";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { describe, expect, it, vi } from "vitest";
import { LOCAL_PROMPT_TEST_LIMITS, halvingPlan, promptTestCalls, promptTestInputSchema, promptTestResultSchema } from "../../src/lib/api/schemas";
import type { BenchExecutor, ExecResult } from "../bench/engine/engine";
import { loadCatalogIndex } from "../catalog/load";
import { MemoryBenchStore } from "../bench/core/memory";
import { errorResponseBody } from "../core/errors";
import { picoPerTokenFromPerMTok } from "../core/money";
import { defaultPolicy } from "../router/policy";
import { createPromptTestApi } from "../gateway/prompt-test-api";
import {
  JUDGE_MAX_TOKENS, estimatePromptTestPico, minimumBudgetPico, moreExamplesNeeded, promptTokenBound, recommendedVariant, renderVariant, runPromptTest,
  worstCaseCallPico,
  type PromptTestEndpoint,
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

describe("JSON check", () => {
  it("passes JSON equal to the expected JSON in any key order, even inside a fence", async () => {
    const examples = [
      { input: "Ann, 31", expected: '{"name":"Ann","age":31}' },
      { input: "Bo, 4", expected: '{"name":"Bo","age":4}' },
    ];
    const replies: Record<string, string> = {
      "Ann, 31": '```json\n{"age": 31, "name": "Ann"}\n```',
      "Bo, 4": '{"name": "Bo", "age": "4"}',
    };
    const run: BenchExecutor = { execute: async (request) => ({
      output: replies[request.messages[0]!.content.split("\n\n").at(-1)!] ?? "", finishReason: "stop", servedModel: "m",
      ttfbMs: 1, totalMs: 1, tokensIn: 1, tokensOut: 1, costPico: 0,
    }) };
    const result = await runPromptTest(parse({ examples, check: "json", variants: ["Extract as JSON.", "Extract name and age as JSON."] }), free, run);
    expect(result.items.filter((item) => item.variant === 0).map((item) => item.passed)).toEqual([true, false]);
  });

  it("needs a JSON object or array as each expected answer", () => {
    expect(promptTestInputSchema.safeParse({ ...parse(), check: "json", examples: [{ input: "x", expected: "Paris" }] }).success).toBe(false);
    expect(promptTestInputSchema.safeParse({ ...parse(), check: "json", examples: [{ input: "x", expected: "[1,2]" }] }).success).toBe(true);
  });
});

describe("moreExamplesNeeded", () => {
  it("matches the exact test: 5 to 0 needs one more example, two comparisons need two", () => {
    expect(moreExamplesNeeded(5, 0, 5, 1)).toBe(1);
    expect(moreExamplesNeeded(5, 0, 5, 2)).toBe(2);
    // Half the examples differ, 3 to 1: at that rate it takes many more.
    expect(moreExamplesNeeded(3, 1, 8, 1)).toBeGreaterThan(20);
    expect(moreExamplesNeeded(1, 1, 4, 1)).toBeNull();
    expect(moreExamplesNeeded(0, 2, 4, 1)).toBeNull();
    expect(moreExamplesNeeded(51, 49, 100, 1)).toBeNull();
  });

  it("is said in the summary when a better version is not yet clear", async () => {
    const examples = Array.from({ length: 4 }, (_, index) => ({ input: `Country ${index}`, expected: `City ${index}` }));
    const result = await runPromptTest(parse({ examples }), free, executor());
    expect(result.variants[1]!.comparison).toMatchObject({ wins: 4, losses: 0, verdict: "no-clear-difference", moreExamplesNeeded: 2 });
    expect(result.summary).toMatch(/About 2 more examples like these would show a difference this size clearly\./);
  });
});

describe("successive halving", () => {
  it("screens every version on the first third, keeps the better half, and compares only on the rest", async () => {
    const examples = Array.from({ length: 6 }, (_, index) => ({ input: `Country ${index}`, expected: `City ${index}` }));
    const variants = ["Answer: {{input}}", "Reply: {{input}}", "Answer: nope {{input}}", "Reply now: {{input}}", "Answer: no {{input}}"];
    const input = parse({ examples, variants, plan: "halving" });
    expect(halvingPlan(5, 6)).toEqual({ screen: 2, survivors: 3 });
    expect(promptTestCalls(input)).toBe(5 * 2 + 3 * 4);
    const run = executor();
    const result = await runPromptTest(input, free, run);
    expect(run.execute).toHaveBeenCalledTimes(22);
    // "Answer:" versions fail like the original; the two "Reply" versions go on.
    expect(result.variants.map((variant) => variant.screening?.kept)).toEqual([true, true, false, true, false]);
    expect(result.variants[1]).toMatchObject({ passes: 4, completed: 4, comparison: { wins: 4, losses: 0 } });
    expect(result.variants[2]).toMatchObject({ completed: 0, comparison: null, screening: { passes: 0, completed: 2 } });
    expect(result.items.filter((item) => item.excluded === "dropped")).toHaveLength(8);
    expect(result.items.filter((item) => item.screening)).toHaveLength(10);
    expect(result.summary).toMatch(/2 versions were dropped after screening on the first 2 examples; the comparison uses the other 4\./);
    // Holm over two comparisons, not four.
    expect(result.variants[1]!.comparison!.adjustedPValue).toBeCloseTo(0.25);
  });

  it("prices only the original and the costliest versions that could go on", () => {
    const examples = Array.from({ length: 6 }, (_, index) => ({ input: `Country ${index}`, expected: `City ${index}` }));
    const variants = ["a {{input}}", "b {{input}}", "c {{input}}", "d {{input}}", "e {{input}}"];
    const halving = estimatePromptTestPico(parse({ examples, variants, plan: "halving" }), priced);
    const all = estimatePromptTestPico(parse({ examples, variants }), priced);
    expect(halving).toBeLessThan(all);
    expect(halving).toBeGreaterThan(all * (22 / 30) * 0.95);
  });

  it("needs three versions and three examples", () => {
    expect(promptTestInputSchema.safeParse({ ...parse(), plan: "halving" }).success).toBe(false);
    expect(promptTestInputSchema.safeParse({ ...parse({ variants: ["a", "b", "c"] }), plan: "halving", examples: parse().examples.slice(0, 2) }).success).toBe(false);
  });
});

describe("examples a version has seen or gives away", () => {
  it("are not run or scored for that version, and seen calls do not count toward the cap", async () => {
    const examples = Array.from({ length: 6 }, (_, index) => ({ input: `Country ${index}`, expected: `City ${index}` }));
    // 3 × 6 = 18 calls, less the 2 seen: within the cap either way, but the seen pairs are never sent.
    const input = parse({
      examples,
      variants: ["Answer: {{input}}", "Reply with the capital. {{input}}", "Reply with the capital, e.g. City 4. {{input}}"],
      seen: [[], [0, 1], []],
    });
    const run = executor();
    const result = await runPromptTest(input, free, run);
    expect(run.execute).toHaveBeenCalledTimes(18 - 2 - 1);
    expect(result.items.filter((item) => item.excluded === "seen").map((item) => item.example)).toEqual([0, 1]);
    expect(result.items.find((item) => item.excluded === "leak")).toMatchObject({ variant: 2, example: 4 });
    expect(result.variants[1]).toMatchObject({ completed: 4, passes: 4, excluded: 2, skipped: 0 });
    expect(result.variants[1]!.comparison).toMatchObject({ wins: 4, losses: 0 });
    expect(result.variants[2]).toMatchObject({ completed: 5, excluded: 1 });
    expect(result.summary).toMatch(/not scored on examples they were built from or give away/);
    // The estimate prices only the calls that are made.
    expect(estimatePromptTestPico(input, priced)).toBeLessThan(estimatePromptTestPico({ ...input, seen: undefined, variants: input.variants.slice(0, 2).concat("Other {{input}}") }, priced));
  });

  it("are rejected for the original, and must be real examples", () => {
    expect(promptTestInputSchema.safeParse({ ...parse(), seen: [[0], []] }).success).toBe(false);
    expect(promptTestInputSchema.safeParse({ ...parse(), seen: [[], [12]] }).success).toBe(false);
    // 3 × 10 = 30 calls is too many, but not when 10 of them are seen.
    expect(promptTestInputSchema.safeParse({ ...parse(), variants: ["a", "b", "c"], seen: [[], [0, 1, 2, 3, 4], [5, 6, 7, 8, 9]] }).success).toBe(true);
  });
});

describe("prompt variants", () => {
  it("fills the placeholder or appends the example", () => {
    expect(renderVariant("Translate: {{input}} please", "hola")).toBe("Translate: hola please");
    expect(renderVariant("Translate to English.", "hola")).toBe("Translate to English.\n\nhola");
  });

  it("validates the request at the boundary", () => {
    expect(promptTestInputSchema.safeParse({ ...parse(), budgetUsd: undefined }).success).toBe(false);
    expect(promptTestInputSchema.safeParse({ ...parse(), variants: ["only one"] }).success).toBe(false);
    expect(promptTestInputSchema.safeParse({ ...parse(), variants: ["a", "b", "c"] }).success).toBe(true); // 30 calls: the API decides
    expect(promptTestInputSchema.safeParse({ ...parse(), variants: Array.from({ length: 9 }, (_, i) => `v${i}`), examples: parse().examples.slice(0, 1) }).success).toBe(false);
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
    expect(result.recommended).toBe(1);
    expect(result.summary).toMatch(/^The original passed 0\/10 .* Variant 2 passed 10\/10 .* is clearly better\.$/);
  });

  it("says no clear difference when there are too few examples", async () => {
    const result = await runPromptTest(parse({ examples: parse().examples.slice(0, 3) }), free, executor());
    expect(result.variants[1]!.comparison).toMatchObject({ wins: 3, losses: 0, verdict: "no-clear-difference" });
    // Passing more without a clear difference is not a reason to switch.
    expect(result.recommended).toBeNull();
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

describe("recommendedVariant", () => {
  const variant = (index: number, passes: number, verdict: "clearly-better" | "clearly-worse" | "no-clear-difference" | null, costUsd = 0) => ({
    index, passes, completed: 10, skipped: 0, low: null, high: null, costUsd, medianMs: null,
    comparison: verdict ? { wins: 0, losses: 0, pValue: 0, adjustedPValue: 0, verdict } : null,
  });

  it("picks the highest-passing clearly better version, then the cheaper one", () => {
    expect(recommendedVariant([variant(0, 2, null), variant(1, 8, "clearly-better"), variant(2, 9, "clearly-better")])).toBe(2);
    expect(recommendedVariant([variant(0, 2, null), variant(1, 9, "clearly-better", 0.02), variant(2, 9, "clearly-better", 0.01)])).toBe(2);
  });

  it("never recommends a version that is not clearly better", () => {
    expect(recommendedVariant([variant(0, 2, null), variant(1, 9, "no-clear-difference"), variant(2, 1, "clearly-worse")])).toBeNull();
  });
});

describe("AI grader check", () => {
  const graderEndpoint: PromptTestEndpoint = { providerId: "openai", pricing: { promptPico: 2, completionPico: 3 }, contextLength: 128_000 };
  const judged = (overrides: Record<string, unknown> = {}) => parse({
    check: "judge", judge: { model: "openai/gpt-4o-mini" }, examples: parse().examples.slice(0, 2), ...overrides,
  });
  /** The candidate behaves as in `executor`; the grader passes answers that name the reference city. */
  function withGrader(grader?: (attempt: number) => Partial<ExecResult>) {
    let graderCalls = 0;
    const execute = vi.fn<BenchExecutor["execute"]>(async (request) => {
      if (request.messages[0]?.role === "system") {
        const user = request.messages[1]!.content;
        const reference = /EXPECTED ANSWER: "(.*)"/.exec(user)?.[1] ?? "";
        const pass = (user.split("CANDIDATE ANSWER:\n")[1] ?? "").includes(reference);
        const base: ExecResult = {
          output: JSON.stringify({ score: pass ? 5 : 1, pass, rationale: pass ? "Names the right city." : "Does not answer." }),
          finishReason: "stop", servedModel: "openai/gpt-4o-mini", ttfbMs: 5, totalMs: 10, tokensIn: 50, tokensOut: 20, costPico: 7,
        };
        return { ...base, ...grader?.(graderCalls++) };
      }
      return executor().execute(request);
    });
    return { execute };
  }

  it("validates the grader at the boundary and never lets the tested model grade itself", () => {
    expect(promptTestInputSchema.safeParse({ ...judged(), judge: undefined }).success).toBe(false);
    const self = promptTestInputSchema.safeParse({ ...judged(), judge: { model: "ollama/qwen3.5-2b" } });
    expect(self.success).toBe(false);
    expect(self.error?.issues[0]?.message).toMatch(/can't be the model being tested/);
    expect(judged().judge).toEqual({ model: "openai/gpt-4o-mini", rubric: "correctness" });
  });

  it("grades every answer with a pinned, bounded grader call and records its reasons and cost", async () => {
    const run = withGrader();
    const result = promptTestResultSchema.parse(await runPromptTest(judged(), free, run, graderEndpoint));
    expect(run.execute).toHaveBeenCalledTimes(8);
    const graderCall = run.execute.mock.calls.find(([request]) => request.messages[0]?.role === "system")![0];
    expect(graderCall).toMatchObject({
      candidate: { kind: "model", modelId: "openai/gpt-4o-mini", providerId: "openai" },
      pinProvider: true, providerId: "openai", temperature: 0, maxTokens: JUDGE_MAX_TOKENS, disableLocalThinking: true,
    });
    expect(graderCall.promptTokenBound).toBe(graderCall.messages.reduce((sum, message) => sum + promptTokenBound(message.content), 0));
    expect(graderCall.messages[1]!.content).toContain('EXPECTED ANSWER: "City 0"');
    expect(result.judge).toEqual({ modelId: "openai/gpt-4o-mini", providerId: "openai", rubric: "correctness" });
    expect(result.variants.map((variant) => variant.passes)).toEqual([0, 2]);
    expect(result.items.find((item) => item.variant === 1)?.rationale).toBe("Names the right city.");
    // Grader cost counts toward the variant and the spend: 2 graded answers × 7 pico each.
    expect(result.variants.map((variant) => variant.costUsd)).toEqual([14 / 1e12, 14 / 1e12]);
    expect(result.summary).toMatch(/Graded by openai\/gpt-4o-mini, an AI grader/);
  });

  it("asks once more after a malformed reply, then reports the item as not graded", async () => {
    const once = await runPromptTest(judged(), free, withGrader((attempt) => (attempt === 0 ? { output: "not json" } : {})), graderEndpoint);
    expect(once.items.every((item) => item.passed !== null)).toBe(true);
    const never = await runPromptTest(judged(), free, withGrader(() => ({ output: "not json" })), graderEndpoint);
    expect(never.items.every((item) => item.passed === null && /reply was not usable/.test(item.error ?? ""))).toBe(true);
    expect(never.variants.every((variant) => variant.completed === 0)).toBe(true);
  });

  it("stops at the spending limit when a grader call cannot be held", async () => {
    const result = await runPromptTest(judged(), free, withGrader(() => ({
      output: "", error: { code: "budget_exhausted", message: "Spending limit reached.", retryable: false },
    })), graderEndpoint);
    expect(result.stoppedAtBudget).toBe(true);
    expect(result.items[0]).toMatchObject({ passed: null, error: "Not graded: the spending limit was reached." });
    expect(result.items.slice(1).every((item) => item.passed === null)).toBe(true);
  });

  it("includes grading in the estimate and the minimum limit", () => {
    const input = judged({ maxTokens: 100 });
    expect(estimatePromptTestPico(input, priced, graderEndpoint)).toBeGreaterThan(estimatePromptTestPico(input, priced));
    expect(minimumBudgetPico(input, priced, graderEndpoint)).toBe(
      estimatePromptTestPico(input, priced, graderEndpoint) + worstCaseCallPico(input, priced, graderEndpoint));
    // The grader reads the whole answer, so its worst case grows with the answer budget.
    expect(worstCaseCallPico(judged({ maxTokens: 1_000 }), free, graderEndpoint))
      .toBeGreaterThan(worstCaseCallPico(judged({ maxTokens: 100 }), free, graderEndpoint));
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

  it("suggests versions without calling any model, and validates the request", async () => {
    const run = executor();
    const app = new Hono();
    app.route("/", createPromptTestApi({
      routing: { catalog, policy: defaultPolicy(), configuredProviders: new Set([endpoint.providerId]) }, executor: run,
    }));
    app.onError((error, c) => {
      const { status, body: errorBody } = errorResponseBody(error);
      return c.json(errorBody, status as ContentfulStatusCode);
    });
    const post = (payload: unknown) => app.request("/admin/api/prompts/suggest", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
    });
    const ok = await post({ prompt: "Capital of {{input}}", check: "exact", slots: 2 });
    expect(ok.status).toBe(200);
    const result = await ok.json() as { suggestions: Array<{ strategy: string }>; notes: string[] };
    expect(result.suggestions.map((s) => s.strategy)).toEqual(["answer-only"]);
    expect(result.notes[0]).toMatch(/local prompt editor/);
    expect(run.execute).not.toHaveBeenCalled();
    expect((await post({ prompt: " ", check: "exact", slots: 1 })).status).toBe(400);
    expect((await post({ prompt: "x", check: "exact", slots: 4 })).status).toBe(400); // the Worker's 4 versions
    expect((await post({ prompt: "x", check: "exact", slots: 1, editorModel: "qwen9:400b" })).status).toBe(400);
  });

  it("enforces this gateway's limits, and reports them with the local editors", async () => {
    // The Worker default: 3 versions × 10 examples = 30 calls is over 20.
    const worker = await api(executor())({ ...body, variants: ["a {{input}}", "b {{input}}", "c {{input}}"], examples: parse().examples });
    expect(worker.status).toBe(400);
    expect(((await worker.json()) as { error: { message: string } }).error.message).toMatch(/needs 30 calls; this gateway allows 20.*local gateway/);

    const app = new Hono();
    app.route("/", createPromptTestApi({
      routing: { catalog, policy: defaultPolicy(), configuredProviders: new Set([endpoint.providerId]) },
      executor: executor(), limits: LOCAL_PROMPT_TEST_LIMITS,
      editors: { defaultModel: "qwen3.5:2b", list: async () => [{ model: "llama3:8b", digest: "abc" }, { model: "qwen3.5:2b", digest: "def" }] },
    }));
    const local = await app.request("/admin/api/prompts/test", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...body, variants: ["a {{input}}", "b {{input}}", "c {{input}}"], examples: parse().examples }),
    });
    expect(local.status).toBe(200);
    expect(await (await app.request("/admin/api/prompts/limits")).json()).toEqual({
      ...LOCAL_PROMPT_TEST_LIMITS, editors: [{ model: "llama3:8b", digest: "abc" }, { model: "qwen3.5:2b", digest: "def" }], defaultEditor: "qwen3.5:2b",
    });
  });

  it("saves prompt versions on request, lists them newest first, and deletes one", async () => {
    const store = new MemoryBenchStore();
    const app = new Hono();
    app.route("/", createPromptTestApi({
      routing: { catalog, policy: defaultPolicy(), configuredProviders: new Set([endpoint.providerId]) }, history: store, now: () => 1_000,
    }));
    app.onError((error, c) => {
      const { status, body: errorBody } = errorResponseBody(error);
      return c.json(errorBody, status as ContentfulStatusCode);
    });
    const send = (method: string, path: string, payload?: unknown) => app.request(path, {
      method, headers: { "content-type": "application/json" }, ...(payload ? { body: JSON.stringify(payload) } : {}),
    });
    const version = { prompt: "Capital of {{input}}", label: "Variant 1 (original)", modelId: "m", check: "exact",
      passes: 1, completed: 6, verdict: null, adjustedPValue: null, recommended: false };
    const created = await send("POST", "/admin/api/prompts/history", {
      family: "Capitals", versions: [version, { ...version, prompt: "Capital of {{input}}. Reply with the city alone.", label: "Variant 2",
        passes: 6, verdict: "clearly-better", adjustedPValue: 0.03, recommended: true }],
    });
    expect(created.status).toBe(201);
    const listed = (await (await send("GET", "/admin/api/prompts/history")).json()) as { versions: Array<{ id: string; label: string; createdAt: number }> };
    expect(listed.versions.map((entry) => [entry.label, entry.createdAt])).toEqual([["Variant 2", 1_001], ["Variant 1 (original)", 1_000]]);
    expect((await send("DELETE", `/admin/api/prompts/history/${listed.versions[0]!.id}`)).status).toBe(200);
    expect((await send("DELETE", `/admin/api/prompts/history/${listed.versions[0]!.id}`)).status).toBe(404);
    expect((await send("POST", "/admin/api/prompts/history", { family: " ", versions: [version] })).status).toBe(400);
  });

  it("checks a version on other models within this gateway's call limit", async () => {
    const app = new Hono();
    app.route("/", createPromptTestApi({
      routing: { catalog, policy: defaultPolicy(), configuredProviders: new Set([endpoint.providerId]) }, executor: executor(),
    }));
    app.onError((error, c) => {
      const { status, body: errorBody } = errorResponseBody(error);
      return c.json(errorBody, status as ContentfulStatusCode);
    });
    const post = (payload: unknown) => app.request("/admin/api/prompts/carry-over", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
    });
    const check = { original: "Answer: {{input}}", version: "Reply: {{input}}", check: "contains", budgetUsd: 1, examples: parse().examples.slice(0, 4) };
    const ok = await post({ ...check, models: [endpoint.modelId, "nobody/nothing"] });
    expect(ok.status).toBe(200);
    const result = (await ok.json()) as { rows: Array<{ modelId: string; note: string | null; comparison: unknown }> };
    expect(result.rows[0]!.comparison).not.toBeNull();
    expect(result.rows[1]!.note).toMatch(/^Not run: Model nobody\/nothing is not in the catalog/);
    // 3 models × 2 versions × 4 examples = 24 calls, over the Worker's 20.
    expect((await post({ ...check, models: [endpoint.modelId, "b", "c"] })).status).toBe(400);
  });

  it("refuses unknown models and models with no ready provider", async () => {
    expect((await api(executor())({ ...body, modelId: "nobody/nothing" })).status).toBe(400);
    expect((await api(executor())({ ...body, providerId: "not-configured" })).status).toBe(400);
  });

  it("refuses an unknown AI grader before calling anything", async () => {
    const run = executor();
    const response = await api(run)({ ...body, check: "judge", judge: { model: "nobody/grader" } });
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).toMatch(/nobody\/grader is not in the catalog/);
    expect(run.execute).not.toHaveBeenCalled();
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
