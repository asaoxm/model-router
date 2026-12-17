/**
 * Scores the prompt editor on underspecified drafts. Pure and portable.
 *
 * A good editor asks one question when critical details are missing, and
 * leaves complete prompts alone. Rewrites must keep protected literals and
 * pass the same drift check the live editor uses.
 */
import { z } from "zod";
import { wilsonInterval, type Interval } from "../bench/stats/wilson";
import { preservesPromptDetails, type PromptRewrite } from "./prompt-optimize";

export const vagueCaseSchema = z.object({
  id: z.string().min(1),
  prompt: z.string().min(1),
  /** True when a helpful editor must ask before rewriting. */
  needsQuestion: z.boolean(),
  /** Substrings a rewrite must keep verbatim. */
  protect: z.array(z.string().min(1)).optional(),
  why: z.string().min(1),
}).strict();
export type VagueCase = z.infer<typeof vagueCaseSchema>;

export function parseVagueCases(jsonl: string): VagueCase[] {
  return jsonl.split(/\r?\n/).filter((line) => line.trim()).map((line, index) => {
    const parsed = vagueCaseSchema.safeParse(JSON.parse(line));
    if (!parsed.success) throw new Error(`Line ${index + 1}: ${parsed.error.issues[0]?.message ?? "invalid case"}`);
    return parsed.data;
  });
}

export interface CaseOutcome {
  id: string;
  needsQuestion: boolean;
  asked: boolean;
  /** Literals, numbers, constraints and script all survived the rewrite. */
  preserved: boolean;
  changed: boolean;
  source: PromptRewrite["source"];
}

export function scoreCase(testCase: VagueCase, rewrite: PromptRewrite): CaseOutcome {
  const proposed = rewrite.optimizedPrompt;
  const protectedKept = (testCase.protect ?? []).every((literal) => proposed.includes(literal));
  return {
    id: testCase.id,
    needsQuestion: testCase.needsQuestion,
    asked: rewrite.clarifyingQuestion !== null,
    preserved: protectedKept && preservesPromptDetails(testCase.prompt, proposed),
    changed: proposed.trim() !== testCase.prompt.trim(),
    source: rewrite.source,
  };
}

export interface Rate {
  count: number;
  total: number;
  interval: Interval | null;
}

const rate = (count: number, total: number): Rate => ({ count, total, interval: wilsonInterval(count, total) });

export interface PromptEvalSummary {
  cases: number;
  /** Vague drafts where the editor asked a question. Higher is better. */
  questionRecall: Rate;
  /** Complete drafts where the editor asked anyway. Lower is better. */
  needlessQuestions: Rate;
  /** Rewrites that kept every protected detail. Higher is better. */
  preserved: Rate;
  /** Complete drafts the editor changed. Informational. */
  changedClear: Rate;
  /** Cases answered by the local model rather than the basic editor. */
  modelAnswered: number;
  text: string;
}

const pct = (value: Rate) => (value.total ? `${value.count}/${value.total} (${Math.round((100 * value.count) / value.total)}%)` : "n/a");

/** Summary text comes from a template, never a model. */
export function summarizePromptEval(outcomes: readonly CaseOutcome[]): PromptEvalSummary {
  const vague = outcomes.filter((outcome) => outcome.needsQuestion);
  const clear = outcomes.filter((outcome) => !outcome.needsQuestion);
  const summary = {
    cases: outcomes.length,
    questionRecall: rate(vague.filter((outcome) => outcome.asked).length, vague.length),
    needlessQuestions: rate(clear.filter((outcome) => outcome.asked).length, clear.length),
    preserved: rate(outcomes.filter((outcome) => outcome.preserved).length, outcomes.length),
    changedClear: rate(clear.filter((outcome) => outcome.changed).length, clear.length),
    modelAnswered: outcomes.filter((outcome) => outcome.source !== "baseline").length,
  };
  return {
    ...summary,
    text: `Asked a question on ${pct(summary.questionRecall)} vague drafts and ${pct(summary.needlessQuestions)} complete ones. `
      + `Kept every protected detail in ${pct(summary.preserved)} cases. Changed ${pct(summary.changedClear)} complete drafts.`,
  };
}
