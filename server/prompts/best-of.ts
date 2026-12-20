/**
 * Best-of-N with an AI grader (decision 0042). The grader sees the answers in
 * two opposite orders; it picks a winner only when both orders agree, so a
 * grader that favours a position cannot decide. Never a candidate itself.
 */
import type { BenchExecutor } from "../bench/engine/engine";
import { messagesTokenBound } from "../bench/token-bound";
import { picoFromUsd } from "../core/money";

export const BEST_OF_MAX_TOKENS = 400;
/** Hard cap per grading: two grader calls. */
export const BEST_OF_BUDGET_USD = 0.02;
const LABELS = ["A", "B", "C", "D"] as const;
const MAX_ANSWER_CHARS = 6_000;

export interface BestOfAnswer {
  id: string;
  content: string;
}

export interface BestOfResult {
  /** Null when the two orders disagree or the grader saw no clear best. */
  winnerId: string | null;
  rationale: string;
  graderModel: string;
  costPico: number;
}

export function bestOfMessages(prompt: string, answers: readonly BestOfAnswer[]): Array<{ role: "system" | "user"; content: string }> {
  const listed = answers
    .map((answer, index) => `Answer ${LABELS[index]}:\n${answer.content.slice(0, MAX_ANSWER_CHARS)}`)
    .join("\n\n---\n\n");
  const labels = LABELS.slice(0, answers.length).join(", ");
  return [
    {
      role: "system",
      content:
        "You compare answers to the same request. Judge correctness first, then how directly and completely each answer does what was asked. " +
        "Ignore length and style unless the request asks for them. " +
        `Reply with JSON only: {"best": one of ${labels} or "tie", "reason": one short sentence}.`,
    },
    { role: "user", content: `Request:\n${prompt}\n\n${listed}` },
  ];
}

export function parseBestOf(text: string, count: number): { best: number | "tie"; reason: string } {
  const json = /\{[\s\S]*\}/.exec(text)?.[0];
  if (!json) throw new Error("The grader did not reply with JSON.");
  const parsed = JSON.parse(json) as { best?: unknown; reason?: unknown };
  const reason = typeof parsed.reason === "string" ? parsed.reason.trim().slice(0, 300) : "";
  if (parsed.best === "tie") return { best: "tie", reason };
  const index = LABELS.indexOf(String(parsed.best).trim().toUpperCase() as (typeof LABELS)[number]);
  if (index < 0 || index >= count) throw new Error("The grader named an answer that does not exist.");
  return { best: index, reason };
}

export async function runBestOf(
  input: { prompt: string; answers: readonly BestOfAnswer[]; grader: { modelId: string; providerId: string } },
  executor: BenchExecutor,
): Promise<BestOfResult> {
  if (input.answers.length < 2 || input.answers.length > LABELS.length) throw new Error("Grade between two and four answers.");
  const limit = picoFromUsd(BEST_OF_BUDGET_USD);
  let spent = 0;
  let held = 0;
  let costPico = 0;
  const reserveSpend = async (maximum: number) => {
    if (spent + held + maximum > limit) return null;
    held += maximum;
    return async (actual: number) => {
      held -= maximum;
      spent += actual;
    };
  };

  const ask = async (order: readonly BestOfAnswer[], pass: number) => {
    const messages = bestOfMessages(input.prompt, order);
    const result = await executor.execute({
      benchItemId: `best-of:${pass}`,
      candidate: { kind: "model", modelId: input.grader.modelId, providerId: input.grader.providerId },
      messages,
      promptTokenBound: messagesTokenBound(messages),
      disableLocalThinking: true,
      maxTokens: BEST_OF_MAX_TOKENS,
      temperature: 0,
      pinProvider: true,
      providerId: input.grader.providerId,
      repeatIdx: 0,
      reserveSpend,
    });
    costPico += result.costPico;
    if (result.error) {
      throw new Error(result.error.code === "budget_exhausted"
        ? "Grading stopped at its spending limit."
        : `The AI grader failed: ${result.error.message}`);
    }
    const verdict = parseBestOf(result.output, order.length);
    return { id: verdict.best === "tie" ? null : order[verdict.best]!.id, reason: verdict.reason };
  };

  const forward = await ask(input.answers, 0);
  const reverse = await ask([...input.answers].reverse(), 1);
  const agreed = forward.id !== null && forward.id === reverse.id;
  return {
    winnerId: agreed ? forward.id : null,
    rationale: agreed ? forward.reason : "The grader's pick changed when the answers were shown in a different order, so there is no clear best.",
    graderModel: input.grader.modelId,
    costPico,
  };
}
