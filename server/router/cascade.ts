/**
 * Quality-checked cascade (decision 0039): answer with a small model first,
 * check the answer without an answer key, and ask a larger model once when a
 * check fails. Pure functions; the gateway runs the two plans.
 */
import type { RequestAssessment } from "./assess";

export const CASCADE_MODEL = "router/cascade";
/** Small tiers first, then large. Both are default virtual models. */
export const CASCADE_CHEAP = "router/tiny";
export const CASCADE_STRONG = "router/large";

export type CascadeStart =
  | { model: typeof CASCADE_CHEAP; check: true; note: string }
  | { model: typeof CASCADE_CHEAP; check: false; note: string }
  | { model: typeof CASCADE_STRONG; check: false; note: string };

/**
 * Where a cascade request starts. Complex requests and requests with images
 * skip the small model. Streams stay pass-through, so they are never checked.
 */
export function cascadeStart(input: { complexity: RequestAssessment["complexity"]; hasImages: boolean; stream: boolean }): CascadeStart {
  if (input.complexity === "complex") return { model: CASCADE_STRONG, check: false, note: "Complex request: went straight to a large model." };
  if (input.hasImages) return { model: CASCADE_STRONG, check: false, note: "Image input: went straight to a large model." };
  if (input.stream) return { model: CASCADE_CHEAP, check: false, note: "Streaming: answered by a small model without a quality check." };
  return { model: CASCADE_CHEAP, check: true, note: "Answered by a small model first." };
}

export type CheckFailure = "empty" | "cut_off" | "invalid_json" | "refusal";

export type AnswerCheck = { ok: true } | { ok: false; reason: CheckFailure; message: string };

const FAILURE_TEXT: Record<CheckFailure, string> = {
  empty: "The answer was empty.",
  cut_off: "The answer was cut off at the token limit.",
  invalid_json: "JSON was asked for, but the answer was not valid JSON.",
  refusal: "The model declined to answer.",
};

const REFUSAL = /^(?:i'?m sorry|i am sorry|sorry,? (?:but )?i|i can(?:no|')t|i cannot|i am unable|i'm unable|i won'?t be able|as an ai\b)/i;

/**
 * Cheap checks that need no answer key. A weak-but-valid answer passes: only
 * these mechanical failures escalate.
 */
export function checkAnswer(body: Record<string, unknown>, input: { wantsJson: boolean }): AnswerCheck {
  const choice = (body.choices as Array<Record<string, unknown>> | undefined)?.[0];
  const message = (choice?.message ?? {}) as Record<string, unknown>;
  const toolCalls = Array.isArray(message.tool_calls) && message.tool_calls.length > 0;
  const content = typeof message.content === "string" ? message.content.trim() : "";
  const fail = (reason: CheckFailure): AnswerCheck => ({ ok: false, reason, message: FAILURE_TEXT[reason] });

  if (choice?.finish_reason === "length") return fail("cut_off");
  if (toolCalls) return { ok: true };
  if (typeof message.refusal === "string" && message.refusal.trim()) return fail("refusal");
  if (!content) return fail("empty");
  if (input.wantsJson && !parsesAsJson(content)) return fail("invalid_json");
  if (content.length < 400 && REFUSAL.test(content)) return fail("refusal");
  return { ok: true };
}

/** Accepts bare JSON or one fenced ```json block, as models often return. */
function parsesAsJson(text: string): boolean {
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n?```$/i.exec(text);
  try {
    JSON.parse(fenced ? fenced[1]! : text);
    return true;
  } catch {
    return false;
  }
}
