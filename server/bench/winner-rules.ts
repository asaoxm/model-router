/**
 * Routing rules from benchmark winners (decision 0035). A model may route a
 * task type only after a benchmark shows it clearly better than every other
 * candidate: exact McNemar per pair, Holm-corrected across the pairs. The
 * user approves each rule; rules are kept in the bench store and put in front
 * of the loaded policy's rules. Pure, except for the store refresh.
 */
import type { TaskType } from "../router/classify";
import type { PolicyConfig, PolicyRule } from "../router/policy";
import type { BenchItem, BenchTask } from "./core/schemas";
import { compareCandidates } from "./compare";
import { holm } from "./stats/holm";

export interface WinnerRule {
  id: string;
  createdAt: number;
  runId: string;
  taskType: TaskType;
  modelId: string;
  /** What the benchmark showed, from a template, for the rule list and trace. */
  evidence: string;
}

export interface WinnerEligibility {
  eligible: boolean;
  comparisons: Array<{ other: string; winnerScore: number; otherScore: number; tasks: number; pValue: number; adjustedPValue: number }>;
  /** Template text: why the model can or cannot route this task type. */
  reason: string;
}

const RULE_PREFIX = "benchmark-winner:";
const modelOf = (key: string) => key.replace(/^model:/, "");

export function winnerEligibility(input: {
  items: readonly BenchItem[];
  tasks: readonly BenchTask[];
  candidateKeys: readonly string[];
  winnerKey: string;
  seed?: number;
}): WinnerEligibility {
  if (!input.winnerKey.startsWith("model:")) {
    return { eligible: false, comparisons: [], reason: "Only a specific model can route a task type, not a router." };
  }
  const others = input.candidateKeys.filter((key) => key !== input.winnerKey);
  if (!others.length) return { eligible: false, comparisons: [], reason: "A benchmark with one candidate cannot show a winner." };
  const raw = others.map((other) => ({ other, comparison: compareCandidates({ items: input.items, tasks: input.tasks, a: input.winnerKey, b: other, seed: input.seed }) }));
  const missing = raw.find((entry) => !entry.comparison);
  if (missing) return { eligible: false, comparisons: [], reason: `${modelOf(input.winnerKey)} and ${modelOf(missing.other)} have no finished tasks in common.` };
  const adjusted = holm(raw.map((entry) => entry.comparison!.pValue));
  const comparisons = raw.map((entry, index) => ({
    other: modelOf(entry.other), winnerScore: entry.comparison!.scoreA, otherScore: entry.comparison!.scoreB,
    tasks: entry.comparison!.tasks, pValue: entry.comparison!.pValue, adjustedPValue: adjusted[index] ?? 1,
  }));
  const unclear = comparisons.filter((entry) => !(entry.winnerScore > entry.otherScore && entry.adjustedPValue < 0.05));
  const name = modelOf(input.winnerKey);
  if (unclear.length) {
    return {
      eligible: false, comparisons,
      reason: `${name} is not clearly better than ${unclear.map((entry) => entry.other).join(", ")} in this run. Add tasks or run again before routing on it.`,
    };
  }
  return { eligible: true, comparisons, reason: `${name} is clearly better than every other candidate in this run (exact test, Holm-corrected).` };
}

/** The loaded policy with winner rules in front: newest first, one per task type. */
export function applyWinnerRules(base: PolicyConfig, rules: readonly WinnerRule[]): PolicyConfig {
  const seen = new Set<TaskType>();
  const front: PolicyRule[] = [];
  for (const rule of [...rules].sort((a, b) => b.createdAt - a.createdAt)) {
    if (seen.has(rule.taskType)) continue;
    seen.add(rule.taskType);
    front.push({ name: `${RULE_PREFIX}${rule.id}`, when: { taskType: [rule.taskType] }, use: { chain: [rule.modelId] } });
  }
  return { ...base, rules: [...front, ...base.rules.filter((rule) => !rule.name.startsWith(RULE_PREFIX))] };
}
