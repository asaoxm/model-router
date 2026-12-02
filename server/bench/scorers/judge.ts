/**
 * AI grader (judge). These are the deterministic parts: rubric prompts, output
 * parsing, the self-grading guard, and pairwise order swapping. The model call
 * itself is a port supplied by the engine.
 */
import type { BenchMessage, Candidate } from "../core/schemas";

export interface JudgeOutcome {
  score: 1 | 2 | 3 | 4 | 5;
  pass: boolean;
  rationale: string;
}

export class JudgeParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JudgeParseError";
  }
}

export const RUBRICS = {
  correctness: {
    title: "Correctness",
    instructions:
      "Decide whether the answer is factually and logically correct for the task. Ignore style, length and confidence. A wrong final answer is not correct even if the reasoning looks plausible.",
  },
  helpfulness: {
    title: "Helpfulness",
    instructions:
      "Decide whether the answer directly helps with the task: relevant, complete enough to act on, and free of filler. Do not reward length on its own.",
  },
  faithfulness: {
    title: "Faithfulness to the source",
    instructions:
      "Decide whether every claim in the answer is supported by the provided source. Penalize invented details and unsupported conclusions. Omissions are a problem only if they change the answer.",
  },
  instruction_following: {
    title: "Instruction following",
    instructions:
      "Decide whether the answer obeys every explicit constraint in the task (format, length, units, audience, required fields). A correct fact that breaks a constraint fails.",
  },
} as const;

export type RubricId = keyof typeof RUBRICS;

export function isRubricId(value: string): value is RubricId {
  return value in RUBRICS;
}

const FORMAT = `Reply with one JSON object and nothing else:
{"score": 1-5, "pass": true|false, "rationale": "one or two sentences"}
1 = wrong or unusable, 3 = partly right, 5 = fully correct.`;

export function buildJudgeMessages(input: {
  rubricId: RubricId;
  task: readonly BenchMessage[];
  expected?: unknown;
  output: string;
}): BenchMessage[] {
  const rubric = RUBRICS[input.rubricId];
  const expected = input.expected === undefined ? "(not provided)" : JSON.stringify(input.expected);
  return [
    { role: "system", content: `You are a strict benchmark grader. ${rubric.instructions}\n\n${FORMAT}` },
    {
      role: "user",
      content: [
        "TASK:",
        input.task.map((message) => `${message.role}: ${message.content}`).join("\n"),
        "",
        `EXPECTED ANSWER: ${expected}`,
        "",
        "CANDIDATE ANSWER:",
        input.output,
      ].join("\n"),
    },
  ];
}

/** Pairwise grading: the caller swaps A and B and averages both orders. */
export function buildPairwiseMessages(input: {
  rubricId: RubricId;
  task: readonly BenchMessage[];
  answerA: string;
  answerB: string;
}): BenchMessage[] {
  const rubric = RUBRICS[input.rubricId];
  return [
    {
      role: "system",
      content: `You are a strict benchmark grader comparing two answers. ${rubric.instructions}\nReply with one JSON object: {"winner": "A"|"B"|"tie", "rationale": "one or two sentences"}.`,
    },
    {
      role: "user",
      content: [
        "TASK:",
        input.task.map((message) => `${message.role}: ${message.content}`).join("\n"),
        "",
        "ANSWER A:",
        input.answerA,
        "",
        "ANSWER B:",
        input.answerB,
      ].join("\n"),
    },
  ];
}

/** Pull the first JSON object out of a reply, tolerating a fence or prose. */
function readJsonObject(text: string): Record<string, unknown> {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)?.[1];
  const candidate = fenced ?? text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  if (!candidate || !candidate.trim()) throw new JudgeParseError("The grader returned no JSON object.");

  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    throw new JudgeParseError("The grader returned malformed JSON.");
  }
  if (!parsed || typeof parsed !== "object") throw new JudgeParseError("The grader did not return an object.");
  return parsed as Record<string, unknown>;
}

/** Pairwise reply: `{ winner: "A"|"B"|"tie", rationale }`. */
export function parsePairwiseOutput(text: string): { winner: "A" | "B" | "tie"; rationale: string } {
  const record = readJsonObject(text);
  const winner = record.winner;
  if (winner !== "A" && winner !== "B" && winner !== "tie") {
    throw new JudgeParseError('The grader\'s winner must be "A", "B" or "tie".');
  }
  if (typeof record.rationale !== "string" || !record.rationale.trim()) {
    throw new JudgeParseError("The grader's rationale must be a non-empty string.");
  }
  return { winner, rationale: record.rationale.trim() };
}

/** Parse the fixed JSON output, tolerating a fenced block or leading prose. */
export function parseJudgeOutput(text: string): JudgeOutcome {
  const record = readJsonObject(text);
  const score = record.score;
  if (typeof score !== "number" || !Number.isInteger(score) || score < 1 || score > 5) {
    throw new JudgeParseError("The grader's score must be an integer from 1 to 5.");
  }
  if (typeof record.pass !== "boolean") throw new JudgeParseError("The grader's pass field must be a boolean.");
  if (typeof record.rationale !== "string" || !record.rationale.trim()) {
    throw new JudgeParseError("The grader's rationale must be a non-empty string.");
  }
  return { score: score as JudgeOutcome["score"], pass: record.pass, rationale: record.rationale.trim() };
}

/**
 * Self-grading guard. A model judging its own answers favors its own style, so
 * it is refused unless the run explicitly opts in.
 */
export function judgeGuard(
  judgeModel: string,
  candidates: readonly Candidate[],
  allowCandidateJudge: boolean,
): { ok: true } | { ok: false; reason: string } {
  const modelIds = candidates.filter((c) => c.kind === "model").map((c) => (c as { modelId: string }).modelId);
  if (modelIds.includes(judgeModel) && !allowCandidateJudge) {
    return {
      ok: false,
      reason: "The AI grader can't also be a candidate. Choose another model or allow self-grading explicitly.",
    };
  }
  return { ok: true };
}

/** Pairwise position bias is reduced by averaging both presentation orders. */
export function pairwiseOutcome(winner: "A" | "B" | "tie", swapped: boolean): "first" | "second" | "tie" {
  if (winner === "tie") return "tie";
  const first = swapped ? "B" : "A";
  return winner === first ? "first" : "second";
}
