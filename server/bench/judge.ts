import type { Clock } from "../core/clock";
import type { JudgeScore } from "./scorers";
import type { PairwiseJudgeFn } from "./pairwise";
import type { BenchMessage, BenchTask } from "./core/schemas";
import type { ReserveSpend } from "./engine/budget";
import { GatewayError } from "../core/errors";
import {
  JudgeParseError,
  buildJudgeMessages,
  buildPairwiseMessages,
  isRubricId,
  pairwiseOutcome,
  parseJudgeOutput,
  parsePairwiseOutput,
} from "./scorers/judge";

/**
 * The live AI grader. The model call is an injected effect (the real one uses
 * the same plan/execute path as a chat request), so this module stays portable
 * and unit-testable. Grading always runs at temperature 0, retries once by
 * default, and records the grader's own cost so it counts toward the budget.
 */

export interface JudgeExecuteInput {
  model: string;
  messages: BenchMessage[];
  maxTokens: number;
  temperature: number;
  reserveSpend?: ReserveSpend;
}

export interface JudgeExecResult {
  output: string;
  costPico: number;
  tokensIn: number;
  tokensOut: number;
  error?: { code?: string; message: string; retryable?: boolean; retryAfterMs?: number };
}

export interface JudgeRunnerDeps {
  clock: Clock;
  execute(input: JudgeExecuteInput): Promise<JudgeExecResult>;
  /** Extra attempts after the first. Default 1. */
  retries?: number;
  maxTokens?: number;
  /** Injected so tests do not wait out a Retry-After. */
  delay?: (ms: number) => Promise<void>;
}

export type JudgeFn = (task: BenchTask, output: string, judgeModel: string, reserveSpend?: ReserveSpend) => Promise<JudgeScore>;

export function createJudgeRunner(deps: JudgeRunnerDeps): JudgeFn {
  const attempts = Math.max(1, 1 + (deps.retries ?? 1));
  const maxTokens = deps.maxTokens ?? 512;

  return async function judge(task, output, judgeModel, reserveSpend) {
    if (task.scorer.kind !== "judge") throw new Error("Only judge-scored tasks can be graded.");
    const rubricId = task.scorer.rubricId;
    if (!isRubricId(rubricId)) throw new Error(`Unknown rubric "${rubricId}".`);

    const messages = buildJudgeMessages({
      rubricId,
      task: task.messages,
      ...(task.expected === undefined ? {} : { expected: task.expected }),
      output,
    });

    let lastError: Error | null = null;
    let spentPico = 0;
    for (let attempt = 0; attempt < attempts; attempt++) {
      const result = await deps.execute({ model: judgeModel, messages, maxTokens, temperature: 0, reserveSpend });
      spentPico += result.costPico;
      if (result.error) {
        if (result.error.code === "budget_exhausted") throw new GatewayError("budget_exhausted", result.error.message, 402);
        lastError = new Error(result.error.message);
        if (!result.error.retryable || attempt === attempts - 1) break;
        if (result.error.retryAfterMs) await (deps.delay ?? delay)(result.error.retryAfterMs);
        continue;
      }
      try {
        const parsed = parseJudgeOutput(result.output);
        return {
          score: parsed.score,
          rationale: parsed.rationale,
          costPico: spentPico,
          judgeModel,
        };
      } catch (error) {
        lastError = error instanceof JudgeParseError ? error : new Error(String(error));
        // A malformed reply is usually a one-off formatting slip; ask again.
      }
    }
    throw lastError ?? new Error("The grader returned no result.");
  };
}

/**
 * Pairwise grader: shows the same two answers in both orders and averages the
 * verdicts, so a judge that favours the first answer cannot decide the winner.
 * A split decision counts as a tie.
 */
export function createPairwiseJudge(deps: JudgeRunnerDeps): PairwiseJudgeFn {
  const attempts = Math.max(1, 1 + (deps.retries ?? 1));
  const maxTokens = deps.maxTokens ?? 512;

  return async function judgePair(input) {
    if (!isRubricId(input.rubricId)) throw new Error(`Unknown rubric "${input.rubricId}".`);
    const rubricId = input.rubricId;
    let spentPico = 0;

    const ask = async (swapped: boolean): Promise<"first" | "second" | "tie"> => {
      const messages = buildPairwiseMessages({
        rubricId,
        task: input.task.messages,
        answerA: swapped ? input.answerB : input.answerA,
        answerB: swapped ? input.answerA : input.answerB,
      });
      let lastError: Error | null = null;
      for (let attempt = 0; attempt < attempts; attempt++) {
        const result = await deps.execute({ model: input.judgeModel, messages, maxTokens, temperature: 0, reserveSpend: input.reserveSpend });
        spentPico += result.costPico;
        if (result.error) {
          if (result.error.code === "budget_exhausted") throw new GatewayError("budget_exhausted", result.error.message, 402);
          lastError = new Error(result.error.message);
          if (!result.error.retryable || attempt === attempts - 1) break;
          if (result.error.retryAfterMs) await (deps.delay ?? delay)(result.error.retryAfterMs);
          continue;
        }
        try {
          return pairwiseOutcome(parsePairwiseOutput(result.output).winner, swapped);
        } catch (error) {
          lastError = error instanceof JudgeParseError ? error : new Error(String(error));
        }
      }
      throw lastError ?? new Error("The grader returned no result.");
    };

    const forward = await ask(false);
    const reverse = await ask(true);
    return { outcome: forward === reverse ? forward : "tie", costPico: spentPico };
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
