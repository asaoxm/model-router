/**
 * Runs prompt variants on the user's own examples against one pinned model.
 * Portable: execution is an injected port, so the same code runs on Node,
 * Workers and in the demo.
 *
 * Money safety mirrors benchmarks. The request must carry a limit, which
 * must cover the estimate plus one call's worst case. Every attempt reserves
 * its worst case before it is sent, and a refused reservation stops the run.
 * AI grader calls are model calls like any other: estimated, held and counted
 * against the same limit.
 */
import { halvingPlan, type PromptTestInput, type PromptTestResult } from "../../src/lib/api/schemas";
import { messagesTokenBound, promptTokenBound } from "../bench/token-bound";
import type { BenchTask, ScorerSpec } from "../bench/core/schemas";
import type { BenchExecutor } from "../bench/engine/engine";
import { scoreOutput } from "../bench/scorers";
import { JudgeParseError, buildJudgeMessages, parseJudgeOutput } from "../bench/scorers/judge";
import { holm } from "../bench/stats/holm";
import { mcnemarExact } from "../bench/stats/mcnemar";
import { wilsonInterval } from "../bench/stats/wilson";
import { costPico, picoFromUsd, usdFromPico, type TokenPricing } from "../core/money";
import { estimateTokensV2 } from "../router/tokens";
import { findLeaks } from "./prompt-leak";

export type ParsedPromptTest = Required<Pick<PromptTestInput, "maxTokens">> & Omit<PromptTestInput, "maxTokens">;

export interface PromptTestEndpoint {
  providerId: string;
  pricing: TokenPricing;
  contextLength: number;
}

const OUTPUT_LIMIT = 2_000;
/** The grader replies with one short JSON object. */
export const JUDGE_MAX_TOKENS = 256;
/**
 * Used only for the pre-run minimum, before the answer exists: a typical upper
 * size of a token in bytes. Each grader call is held at the real size of its
 * prompt, so a larger answer cannot exceed the limit; the run stops instead.
 */
const ANSWER_BYTES_PER_TOKEN = 8;
const TOKEN_LIMIT_NOTE = "No answer within the token limit. The model may have spent it reasoning. Raise the limit.";
/** Chat framing tokens added to each message estimate. */
const FRAMING_TOKENS = 8;
export { promptTokenBound } from "../bench/token-bound";

/** Fills `{{input}}`, or appends the example after a blank line when the variant has no placeholder. */
export function renderVariant(variant: string, input: string): string {
  return variant.includes("{{input}}") ? variant.replaceAll("{{input}}", input) : `${variant}\n\n${input}`.trim();
}

export type Exclusion = "seen" | "leak";

/**
 * Pairs a variant is not scored on: examples it was built from, and examples
 * whose answer or input it contains. The original is scored on every example.
 */
export function promptTestExclusions(input: Pick<ParsedPromptTest, "variants" | "examples" | "check" | "seen">): Map<string, Exclusion> {
  const excluded = new Map<string, Exclusion>();
  for (const [variant, text] of input.variants.entries()) {
    if (variant === 0) continue;
    for (const example of input.seen?.[variant] ?? []) excluded.set(`${variant}:${example}`, "seen");
    for (const leak of findLeaks(text, input.variants[0]!, input.examples, input.check)) {
      if (!excluded.has(`${variant}:${leak.example}`)) excluded.set(`${variant}:${leak.example}`, "leak");
    }
  }
  return excluded;
}

/** Every pair that is run, in example-major order. */
function scoredPairs(input: ParsedPromptTest) {
  const excluded = promptTestExclusions(input);
  const pairs: Array<{ variant: number; example: number; text: string; content: string; expected: string }> = [];
  for (const [example, entry] of input.examples.entries()) {
    for (const [variant, text] of input.variants.entries()) {
      if (excluded.has(`${variant}:${example}`)) continue;
      pairs.push({ variant, example, text, content: renderVariant(text, entry.input), expected: entry.expected });
    }
  }
  return pairs;
}

/** The grader's messages for one answer. */
export function judgeMessages(input: ParsedPromptTest, content: string, expected: string, output: string) {
  return buildJudgeMessages({
    rubricId: input.judge?.rubric ?? "correctness",
    task: [{ role: "user", content }],
    expected,
    output,
  });
}


/**
 * Expected cost if every call uses its whole output budget. With an AI grader,
 * each answer is also graded, and the grader reads the whole answer.
 */
export function estimatePromptTestPico(input: ParsedPromptTest, endpoint: PromptTestEndpoint, judge?: PromptTestEndpoint): number {
  const pairCost = ({ content, expected }: { content: string; expected: string }) => {
    let cost = costPico({ promptTokens: estimateTokensV2(content) + FRAMING_TOKENS, completionTokens: input.maxTokens }, endpoint.pricing);
    if (judge) {
      const graderPrompt = judgeMessages(input, content, expected, "").reduce(
        (sum, message) => sum + estimateTokensV2(message.content) + FRAMING_TOKENS, 0) + input.maxTokens;
      cost += costPico({ promptTokens: graderPrompt, completionTokens: JUDGE_MAX_TOKENS }, judge.pricing);
    }
    return cost;
  };
  const pairs = scoredPairs(input);
  if (input.plan !== "halving") return pairs.reduce((total, pair) => total + pairCost(pair), 0);
  // Survivors are not known in advance: price the original and the costliest versions that could go on.
  const { screen, survivors } = halvingPlan(input.variants.length, input.examples.length);
  const screening = pairs.filter((pair) => pair.example < screen).reduce((total, pair) => total + pairCost(pair), 0);
  const rest = input.variants.map((_, variant) => pairs
    .filter((pair) => pair.variant === variant && pair.example >= screen).reduce((total, pair) => total + pairCost(pair), 0));
  return screening + rest[0]! + rest.slice(1).sort((a, b) => b - a).slice(0, survivors - 1).reduce((total, cost) => total + cost, 0);
}

/** The most one call can hold while it runs: its prompt-token bound plus the output budget. */
export function worstCaseCallPico(input: ParsedPromptTest, endpoint: PromptTestEndpoint, judge?: PromptTestEndpoint): number {
  let largest = 0;
  for (const { content, expected } of scoredPairs(input)) {
    largest = Math.max(largest, costPico({
      promptTokens: Math.min(endpoint.contextLength, promptTokenBound(content)), completionTokens: input.maxTokens,
    }, endpoint.pricing));
    if (judge) {
      const bound = messagesTokenBound(judgeMessages(input, content, expected, "")) + input.maxTokens * ANSWER_BYTES_PER_TOKEN;
      largest = Math.max(largest, costPico({
        promptTokens: Math.min(judge.contextLength, bound), completionTokens: JUDGE_MAX_TOKENS,
      }, judge.pricing));
    }
  }
  return largest;
}

/** The smallest limit that lets the whole test run. */
export function minimumBudgetPico(input: ParsedPromptTest, endpoint: PromptTestEndpoint, judge?: PromptTestEndpoint): number {
  return estimatePromptTestPico(input, endpoint, judge) + worstCaseCallPico(input, endpoint, judge);
}

export function scorerFor(check: Exclude<ParsedPromptTest["check"], "judge">, expected: string): { spec: ScorerSpec; task: BenchTask } {
  // JSON equality is a schema with one constant: the benchmark scores it the same way.
  const spec: ScorerSpec = check === "contains" ? { kind: "contains", value: expected }
    : check === "regex" ? { kind: "regex", pattern: expected }
      : check === "json" ? { kind: "json-schema", schema: { const: JSON.parse(expected) as unknown } } : { kind: "exact" };
  return { spec, task: { expected } as BenchTask };
}

const percent = (value: number) => `${Math.round(value * 100)}%`;

export async function runPromptTest(
  input: ParsedPromptTest,
  endpoint: PromptTestEndpoint,
  executor: BenchExecutor,
  /** The grader's provider option; required when the check is "judge". */
  judgeEndpoint?: PromptTestEndpoint,
): Promise<PromptTestResult> {
  const grading = input.check === "judge";
  if (grading && (!input.judge || !judgeEndpoint)) throw new Error("An AI grader check needs a grader model and provider.");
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

  /** One grader call, retried once on a malformed reply. Never throws. */
  const grade = async (content: string, expected: string, output: string, variantIndex: number, exampleIndex: number) => {
    const messages = judgeMessages(input, content, expected, output);
    let costPico = 0;
    let lastError = "The AI grader returned no result.";
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await executor.execute({
        benchItemId: `prompt-test:judge:${variantIndex}:${exampleIndex}:${attempt}`,
        candidate: { kind: "model", modelId: input.judge!.model, providerId: judgeEndpoint!.providerId },
        messages,
        promptTokenBound: messagesTokenBound(messages),
        disableLocalThinking: true,
        maxTokens: JUDGE_MAX_TOKENS,
        temperature: 0,
        pinProvider: true,
        providerId: judgeEndpoint!.providerId,
        repeatIdx: 0,
        reserveSpend,
      });
      costPico += result.costPico;
      if (result.error) {
        if (result.error.code === "budget_exhausted") {
          return { passed: null, error: "Not graded: the spending limit was reached.", rationale: null, costPico, stopped: true };
        }
        lastError = `The AI grader failed: ${result.error.message}`;
        if (!result.error.retryable) break;
        continue;
      }
      try {
        const verdict = parseJudgeOutput(result.output);
        return { passed: verdict.pass, error: null, rationale: verdict.rationale, costPico, stopped: false };
      } catch (error) {
        // A malformed reply is usually a one-off formatting slip; ask once more.
        lastError = error instanceof JudgeParseError ? `The AI grader's reply was not usable: ${error.message}` : String(error);
      }
    }
    return { passed: null, error: lastError, rationale: null, costPico, stopped: false };
  };

  const items: PromptTestResult["items"] = [];
  const costs = input.variants.map(() => 0);
  const timings: number[][] = input.variants.map(() => []);
  const excluded = promptTestExclusions(input);
  type Item = PromptTestResult["items"][number];

  /** Runs and scores one version on one example. Never throws. */
  const runPair = async (variantIndex: number, exampleIndex: number): Promise<Omit<Item, "variant" | "example">> => {
    const exclusion = excluded.get(`${variantIndex}:${exampleIndex}`);
    if (exclusion) {
      return {
        passed: null, output: "", excluded: exclusion,
        error: exclusion === "seen" ? "Not scored: this version was built from this example."
          : "Not scored: this version contains this example's answer or input.",
      };
    }
    if (stoppedAtBudget) return { passed: null, output: "", error: "Skipped: the spending limit was reached." };
    const example = input.examples[exampleIndex]!;
    const content = renderVariant(input.variants[variantIndex]!, example.input);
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
      return { passed: null, output: "", error: result.error.message };
    }
    timings[variantIndex]!.push(result.totalMs);
    if (!result.output.trim() && result.finishReason === "length") {
      // Thinking models can spend the whole budget before they answer. Count it as a failure, and say why.
      return { passed: false, output: "", error: TOKEN_LIMIT_NOTE };
    }
    const output = result.output.slice(0, OUTPUT_LIMIT);
    if (input.check === "judge") {
      const graded = await grade(content, example.expected, result.output, variantIndex, exampleIndex);
      costs[variantIndex]! += graded.costPico;
      if (graded.stopped) stoppedAtBudget = true;
      return { passed: graded.passed, output, error: graded.error, rationale: graded.rationale };
    }
    const { spec, task } = scorerFor(input.check, example.expected);
    const score = await scoreOutput(spec, task, result.output);
    return { passed: score.score >= 1, output, error: null };
  };

  /** Example-major order: a budget stop leaves every version with the same examples, so pairs stay balanced. */
  const runRound = async (from: number, to: number, versions: readonly number[], screening: boolean) => {
    for (let example = from; example < to; example++) {
      for (const variant of versions) {
        items.push({ variant, example, ...(await runPair(variant, example)), ...(screening ? { screening: true } : {}) });
      }
    }
  };

  const all = input.variants.map((_, index) => index);
  const halving = input.plan === "halving";
  const plan = halvingPlan(input.variants.length, input.examples.length);
  let kept = all;
  if (halving) {
    await runRound(0, plan.screen, all, true);
    // Rank by screening pass rate, then cost: the original always goes on as the baseline.
    const rate = (variant: number) => {
      const done = items.filter((item) => item.variant === variant && item.passed !== null);
      return done.length ? done.filter((item) => item.passed).length / done.length : -1;
    };
    const ranked = all.slice(1).sort((a, b) => rate(b) - rate(a) || costs[a]! - costs[b]! || a - b);
    kept = [0, ...ranked.slice(0, plan.survivors - 1).sort((a, b) => a - b)];
    await runRound(plan.screen, input.examples.length, kept, false);
    for (let example = plan.screen; example < input.examples.length; example++) {
      for (const variant of all.filter((index) => !kept.includes(index))) {
        items.push({ variant, example, passed: null, output: "", excluded: "dropped", error: "Not run: dropped after screening." });
      }
    }
  } else {
    await runRound(0, input.examples.length, all, false);
  }

  // Screening answers chose the survivors, so the verdict uses only the examples after them.
  const counted = (item: Item) => !item.screening && !item.excluded;
  const outcome = (variant: number, example: number) =>
    items.find((item) => item.variant === variant && item.example === example && counted(item))?.passed ?? null;
  const pairs = input.variants.map((_, variant) => {
    if (variant === 0 || !kept.includes(variant)) return null;
    let wins = 0;
    let losses = 0;
    let paired = 0;
    for (const [example] of input.examples.entries()) {
      const base = outcome(0, example);
      const other = outcome(variant, example);
      if (base === null || other === null) continue;
      paired++;
      if (other && !base) wins++;
      if (base && !other) losses++;
    }
    return { wins, losses, paired, pValue: mcnemarExact(losses, wins) };
  });
  const adjusted = holm(pairs.flatMap((pair) => (pair ? [pair.pValue] : [])));

  let adjustedIndex = 0;
  const variants: PromptTestResult["variants"] = input.variants.map((_, index) => {
    const mine = items.filter((item) => item.variant === index && counted(item));
    const excludedCount = items.filter((item) => item.variant === index && item.excluded && item.excluded !== "dropped").length;
    const screened = items.filter((item) => item.variant === index && item.screening && item.passed !== null);
    const completed = mine.filter((item) => item.passed !== null);
    const passes = completed.filter((item) => item.passed).length;
    const interval = wilsonInterval(passes, completed.length);
    const sorted = [...timings[index]!].sort((a, b) => a - b);
    const pair = pairs[index];
    let comparison: PromptTestResult["variants"][number]["comparison"] = null;
    if (pair) {
      const adjustedPValue = adjusted[adjustedIndex++] ?? 1;
      const verdict = adjustedPValue < 0.05 ? (pair.wins > pair.losses ? "clearly-better" : "clearly-worse") : "no-clear-difference";
      comparison = {
        wins: pair.wins, losses: pair.losses, pValue: pair.pValue, adjustedPValue, verdict,
        ...(verdict === "no-clear-difference" && pair.wins > pair.losses
          ? { moreExamplesNeeded: moreExamplesNeeded(pair.wins, pair.losses, pair.paired, adjusted.length) } : {}),
      };
    }
    return {
      index, passes, completed: completed.length, skipped: mine.length - completed.length,
      low: interval?.low ?? null, high: interval?.high ?? null,
      costUsd: usdFromPico(costs[index]!),
      medianMs: sorted.length ? sorted[Math.floor(sorted.length / 2)]! : null,
      ...(excludedCount ? { excluded: excludedCount } : {}),
      ...(halving ? { screening: { passes: screened.filter((item) => item.passed).length, completed: screened.length, kept: kept.includes(index) } } : {}),
      comparison,
    };
  });

  return {
    modelId: input.modelId,
    providerId: endpoint.providerId,
    judge: grading ? { modelId: input.judge!.model, providerId: judgeEndpoint!.providerId, rubric: input.judge!.rubric ?? "correctness" } : null,
    estimatedCostUsd: usdFromPico(estimatePromptTestPico(input, endpoint, grading ? judgeEndpoint : undefined)),
    spentUsd: usdFromPico(spent + held),
    stoppedAtBudget,
    variants,
    items,
    recommended: recommendedVariant(variants),
    summary: summarize(variants, stoppedAtBudget)
      + (halving ? ` ${input.variants.length - kept.length} version${input.variants.length - kept.length === 1 ? " was" : "s were"} dropped after screening on the first ${plan.screen} example${plan.screen === 1 ? "" : "s"}; the comparison uses the other ${input.examples.length - plan.screen}.` : "")
      + (items.some((item) => item.excluded === "seen" || item.excluded === "leak") ? " Versions are not scored on examples they were built from or give away." : "")
      + (items.some((item) => item.error === TOKEN_LIMIT_NOTE) ? " Some answers hit the token limit before replying; raise it and run again." : "")
      + (grading ? ` Graded by ${input.judge!.model}, an AI grader; check its reasons under Show answers.` : ""),
  };
}

/**
 * About how many more paired examples, at the observed rates, a better version
 * needs before the difference is clear: exact McNemar under 0.05 after the
 * worst-case Holm factor. Null when it is not better, or needs over `max` more.
 */
export function moreExamplesNeeded(wins: number, losses: number, pairs: number, comparisons: number, max = 1_000): number | null {
  if (wins <= losses || pairs === 0) return null;
  const discordant = (wins + losses) / pairs;
  const share = wins / (wins + losses);
  for (let total = pairs + 1; total <= pairs + max; total++) {
    const changed = Math.round(total * discordant);
    const won = Math.round(changed * share);
    if (changed > 0 && mcnemarExact(changed - won, won) * Math.max(1, comparisons) < 0.05) return total - pairs;
  }
  return null;
}

/** The highest-passing clearly-better variant, or null: only then is a switch worth recommending. */
export function recommendedVariant(variants: PromptTestResult["variants"]): number | null {
  const better = variants.filter((variant) => variant.comparison?.verdict === "clearly-better" && variant.completed > 0);
  better.sort((a, b) => b.passes / b.completed - a.passes / a.completed || a.costUsd - b.costUsd || a.index - b.index);
  return better[0]?.index ?? null;
}

function moreText(more: number | null | undefined): string {
  if (more === undefined) return "Add examples to tell them apart.";
  if (more === null) return "The difference is too small to show clearly with any practical number of examples.";
  return `About ${more} more example${more === 1 ? "" : "s"} like these would show a difference this size clearly.`;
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
      : ` Variant ${best.index + 1} passed ${describe(best)}, but with these examples there is no clear difference. ${moreText(best.comparison.moreExamplesNeeded)}`;
  return lead + verdict + (stopped ? " The run stopped at the spending limit." : "");
}
