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

/** Floors and ceilings an editor must meet; a run below them fails the gate. */
export const optimizerGateSchema = z.object({
  vague: z.object({
    questionRecallMin: z.number().min(0).max(1),
    needlessQuestionsMax: z.number().min(0).max(1),
    preservedMin: z.number().min(0).max(1),
  }).strict(),
  repair: z.object({
    usableMin: z.number().min(0).max(1),
  }).strict(),
}).strict();
export type OptimizerGate = z.infer<typeof optimizerGateSchema>;

const share = (value: Rate) => (value.total ? value.count / value.total : null);

/** Every gate the summaries miss, in plain words; empty when all pass. Rates with no cases are not judged. */
export function checkOptimizerGate(gate: OptimizerGate, vague: PromptEvalSummary, repair: RepairEvalSummary | null): string[] {
  const misses: string[] = [];
  const below = (name: string, value: Rate, floor: number) => {
    const observed = share(value);
    if (observed !== null && observed < floor) misses.push(`${name} is ${pct(value)}, below ${Math.round(floor * 100)}%.`);
  };
  below("Question recall on vague drafts", vague.questionRecall, gate.vague.questionRecallMin);
  below("Preserved details", vague.preserved, gate.vague.preservedMin);
  const needless = share(vague.needlessQuestions);
  if (needless !== null && needless > gate.vague.needlessQuestionsMax) {
    misses.push(`Needless questions are ${pct(vague.needlessQuestions)}, above ${Math.round(gate.vague.needlessQuestionsMax * 100)}%.`);
  }
  if (repair) below("Usable fixes", repair.usable, gate.repair.usableMin);
  return misses;
}

/** A prompt that failed some examples, for scoring the fix-from-failures editor. */
export const repairCaseSchema = z.object({
  id: z.string().min(1),
  prompt: z.string().min(1),
  check: z.enum(["contains", "exact", "regex", "judge"]),
  examples: z.array(z.object({ input: z.string(), expected: z.string() }).strict()).min(2),
  /** The original's failed answers, by example index; the editor sees these. */
  failures: z.array(z.object({ example: z.number().int().min(0), output: z.string() }).strict()).min(1),
  why: z.string().min(1),
}).strict();
export type RepairCase = z.infer<typeof repairCaseSchema>;

export function parseRepairCases(jsonl: string): RepairCase[] {
  return jsonl.split(/\r?\n/).filter((line) => line.trim()).map((line, index) => {
    const parsed = repairCaseSchema.safeParse(JSON.parse(line));
    if (!parsed.success) throw new Error(`Line ${index + 1}: ${parsed.error.issues[0]?.message ?? "invalid case"}`);
    return parsed.data;
  });
}

export interface RepairOutcome {
  id: string;
  /** A fixed version came through every check: changed, placeholder kept, details kept, no leak. */
  usable: boolean;
  note: string | null;
}

export interface RepairEvalSummary {
  cases: number;
  usable: Rate;
  text: string;
}

export function summarizeRepairEval(outcomes: readonly RepairOutcome[]): RepairEvalSummary {
  const usable = rate(outcomes.filter((outcome) => outcome.usable).length, outcomes.length);
  return { cases: outcomes.length, usable, text: `Made a usable fix for ${pct(usable)} failing prompts.` };
}
