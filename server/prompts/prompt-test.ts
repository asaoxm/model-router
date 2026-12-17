/**
 * Runs prompt variants on the user's own examples against one pinned model.
 * Portable: execution is an injected port, so the same code runs on Node,
 * Workers and in the demo.
 *
 * Money safety mirrors benchmarks. The request must carry a limit, which
 * must cover the estimate plus one call's worst case. Every attempt reserves
 * its worst case before it is sent, and a refused reservation stops the run.
 */
import type { PromptTestInput, PromptTestResult } from "../../src/lib/api/schemas";
import type { BenchTask, ScorerSpec } from "../bench/core/schemas";
import type { BenchExecutor } from "../bench/engine/engine";
import { scoreOutput } from "../bench/scorers";
import { holm } from "../bench/stats/holm";
import { mcnemarExact } from "../bench/stats/mcnemar";
import { wilsonInterval } from "../bench/stats/wilson";
import { costPico, picoFromUsd, usdFromPico, type TokenPricing } from "../core/money";
import { estimateTokensV2 } from "../router/tokens";

export type ParsedPromptTest = Required<Pick<PromptTestInput, "maxTokens">> & Omit<PromptTestInput, "maxTokens">;

export interface PromptTestEndpoint {
  providerId: string;
  pricing: TokenPricing;
  contextLength: number;
}

const OUTPUT_LIMIT = 2_000;
const TOKEN_LIMIT_NOTE = "No answer within the token limit. The model may have spent it reasoning. Raise the limit.";
/** Chat framing tokens added to each message estimate. */
const FRAMING_TOKENS = 8;
/** Generous allowance for chat-template tokens around one user message. */
const FRAMING_BOUND = 64;

/**
 * A hard upper bound on prompt tokens. Byte-level BPE and byte-fallback
 * tokenizers never emit more tokens than the text has UTF-8 bytes, so the
 * spend hold can use this instead of the whole context window.
 */
export function promptTokenBound(text: string): number {
  return new TextEncoder().encode(text).length + FRAMING_BOUND;
}

/** Fills `{{input}}`, or appends the example after a blank line when the variant has no placeholder. */
export function renderVariant(variant: string, input: string): string {
  return variant.includes("{{input}}") ? variant.replaceAll("{{input}}", input) : `${variant}\n\n${input}`.trim();
}

/** Expected cost if every call uses its whole output budget. */
export function estimatePromptTestPico(input: ParsedPromptTest, endpoint: PromptTestEndpoint): number {
  let total = 0;
  for (const variant of input.variants) {
    for (const example of input.examples) {
      const promptTokens = estimateTokensV2(renderVariant(variant, example.input)) + FRAMING_TOKENS;
      total += costPico({ promptTokens, completionTokens: input.maxTokens }, endpoint.pricing);
    }
  }
  return total;
}

/** The most one call can hold while it runs: its prompt-token bound plus the output budget. */
export function worstCaseCallPico(input: ParsedPromptTest, endpoint: PromptTestEndpoint): number {
  let largest = 0;
  for (const variant of input.variants) {
    for (const example of input.examples) {
      largest = Math.max(largest, Math.min(endpoint.contextLength, promptTokenBound(renderVariant(variant, example.input))));
    }
  }
  return costPico({ promptTokens: largest, completionTokens: input.maxTokens }, endpoint.pricing);
}

/** The smallest limit that lets the whole test run. */
export function minimumBudgetPico(input: ParsedPromptTest, endpoint: PromptTestEndpoint): number {
  return estimatePromptTestPico(input, endpoint) + worstCaseCallPico(input, endpoint);
}

export function scorerFor(check: ParsedPromptTest["check"], expected: string): { spec: ScorerSpec; task: BenchTask } {
  const spec: ScorerSpec = check === "contains" ? { kind: "contains", value: expected }
    : check === "regex" ? { kind: "regex", pattern: expected } : { kind: "exact" };
  return { spec, task: { expected } as BenchTask };
}

const percent = (value: number) => `${Math.round(value * 100)}%`;

export async function runPromptTest(
  input: ParsedPromptTest,
  endpoint: PromptTestEndpoint,
  executor: BenchExecutor,
): Promise<PromptTestResult> {
  const limit = picoFromUsd(input.budgetUsd);
  let spent = 0;
  let held = 0;
  let stoppedAtBudget = false;
  const reserveSpend = async (maximum: number) => {
    if (spent + held + maximum > limit) return null;
    held += maximum;
    return async (actual: number) => {
      held -= maximum;
      spent += actual;
    };
  };

  const items: PromptTestResult["items"] = [];
  const costs = input.variants.map(() => 0);
  const timings: number[][] = input.variants.map(() => []);
  // Example-major order: a budget stop leaves every variant with the same examples, so pairs stay balanced.
  for (const [exampleIndex, example] of input.examples.entries()) {
    for (const [variantIndex, variant] of input.variants.entries()) {
      if (stoppedAtBudget) {
        items.push({ variant: variantIndex, example: exampleIndex, passed: null, output: "", error: "Skipped: the spending limit was reached." });
        continue;
      }
      const content = renderVariant(variant, example.input);
      const result = await executor.execute({
        benchItemId: `prompt-test:${variantIndex}:${exampleIndex}`,
        candidate: { kind: "model", modelId: input.modelId, providerId: endpoint.providerId },
        messages: [{ role: "user", content }],
        promptTokenBound: promptTokenBound(content),
        // Match Playground: local models answer directly instead of spending the budget thinking.
        disableLocalThinking: true,
        maxTokens: input.maxTokens,
        temperature: 0,
        pinProvider: true,
        providerId: endpoint.providerId,
        repeatIdx: 0,
        reserveSpend,
      });
      costs[variantIndex]! += result.costPico;
      if (result.error) {
        if (result.error.code === "budget_exhausted") stoppedAtBudget = true;
        items.push({ variant: variantIndex, example: exampleIndex, passed: null, output: "", error: result.error.message });
        continue;
      }
      timings[variantIndex]!.push(result.totalMs);
      if (!result.output.trim() && result.finishReason === "length") {
        // Thinking models can spend the whole budget before they answer. Count it as a failure, and say why.
        items.push({ variant: variantIndex, example: exampleIndex, passed: false, output: "", error: TOKEN_LIMIT_NOTE });
        continue;
      }
      const { spec, task } = scorerFor(input.check, example.expected);
      const score = await scoreOutput(spec, task, result.output);
      items.push({
        variant: variantIndex, example: exampleIndex, passed: score.score >= 1,
        output: result.output.slice(0, OUTPUT_LIMIT), error: null,
      });
    }
  }

  const outcome = (variant: number, example: number) =>
    items.find((item) => item.variant === variant && item.example === example)?.passed ?? null;
  const pairs = input.variants.map((_, variant) => {
    if (variant === 0) return null;
    let wins = 0;
    let losses = 0;
    for (const [example] of input.examples.entries()) {
      const base = outcome(0, example);
      const other = outcome(variant, example);
      if (base === null || other === null) continue;
      if (other && !base) wins++;
      if (base && !other) losses++;
    }
    return { wins, losses, pValue: mcnemarExact(losses, wins) };
  });
  const adjusted = holm(pairs.flatMap((pair) => (pair ? [pair.pValue] : [])));

  let adjustedIndex = 0;
  const variants: PromptTestResult["variants"] = input.variants.map((_, index) => {
    const mine = items.filter((item) => item.variant === index);
    const completed = mine.filter((item) => item.passed !== null);
    const passes = completed.filter((item) => item.passed).length;
    const interval = wilsonInterval(passes, completed.length);
    const sorted = [...timings[index]!].sort((a, b) => a - b);
    const pair = pairs[index];
    let comparison: PromptTestResult["variants"][number]["comparison"] = null;
    if (pair) {
      const adjustedPValue = adjusted[adjustedIndex++] ?? 1;
      comparison = {
        ...pair, adjustedPValue,
        verdict: adjustedPValue < 0.05 ? (pair.wins > pair.losses ? "clearly-better" : "clearly-worse") : "no-clear-difference",
      };
    }
    return {
      index, passes, completed: completed.length, skipped: mine.length - completed.length,
      low: interval?.low ?? null, high: interval?.high ?? null,
      costUsd: usdFromPico(costs[index]!),
      medianMs: sorted.length ? sorted[Math.floor(sorted.length / 2)]! : null,
      comparison,
    };
  });

  return {
    modelId: input.modelId,
    providerId: endpoint.providerId,
    estimatedCostUsd: usdFromPico(estimatePromptTestPico(input, endpoint)),
    spentUsd: usdFromPico(spent + held),
    stoppedAtBudget,
    variants,
    items,
    summary: summarize(variants, stoppedAtBudget)
      + (items.some((item) => item.error === TOKEN_LIMIT_NOTE) ? " Some answers hit the token limit before replying; raise it and run again." : ""),
  };
}

/** Template text only. "Clearly" needs a Holm-adjusted exact McNemar p-value under 0.05. */
function summarize(variants: PromptTestResult["variants"], stopped: boolean): string {
  const original = variants[0]!;
  const describe = (variant: PromptTestResult["variants"][number]) =>
    variant.completed ? `${variant.passes}/${variant.completed}` + (variant.low !== null && variant.high !== null
      ? ` (likely ${percent(variant.low)}–${percent(variant.high)})` : "") : "no completed examples";
  const best = [...variants].sort((a, b) => (b.completed ? b.passes / b.completed : -1) - (a.completed ? a.passes / a.completed : -1)
    || a.index - b.index)[0]!;
  const lead = `The original passed ${describe(original)}.`;
  const verdict = best.index === 0 || !best.comparison
    ? " No variant did better than the original."
    : best.comparison.verdict === "clearly-better"
      ? ` Variant ${best.index + 1} passed ${describe(best)} and is clearly better.`
      : ` Variant ${best.index + 1} passed ${describe(best)}, but with these examples there is no clear difference. Add examples to tell them apart.`;
  return lead + verdict + (stopped ? " The run stopped at the spending limit." : "");
}
