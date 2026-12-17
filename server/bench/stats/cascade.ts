/**
 * Cascade replay over a finished benchmark run. Pure and portable.
 *
 * A cheap model answers first. Its answer is kept when it passes a check that
 * never looks at the answer key. Otherwise the strong model's stored answer is
 * used, and both calls are paid for. Because both answers already exist in the
 * run, the replay costs nothing and is exactly paired with the fixed models.
 */
import type { BenchItem, BenchTask } from "../core/schemas";
import { extractChoice } from "../scorers/choice";
import { scoreJsonSchema } from "../scorers/json-schema";
import { extractNumber } from "../scorers/numeric";
import { holm } from "./holm";
import { mcnemarExact } from "./mcnemar";
import { wilsonInterval, type Interval } from "./wilson";

/**
 * Answer-free acceptance: the reply must exist, must not be cut off, and must
 * have the shape the task asks for. It never compares against `expected`.
 */
export function acceptsWithoutKey(task: Pick<BenchTask, "scorer">, item: Pick<BenchItem, "output" | "finishReason" | "error">): boolean {
  const output = item.output?.trim() ?? "";
  if (item.error || !output || item.finishReason === "length") return false;
  switch (task.scorer.kind) {
    case "numeric":
      return extractNumber(output) !== null;
    case "choice": {
      const choice = extractChoice(output);
      return Boolean(choice.letter) && !choice.ambiguous;
    }
    case "json-schema":
      // Schema validation checks shape, not the answer.
      return scoreJsonSchema(task.scorer.schema, output).score >= 1;
    default:
      return true;
  }
}

export interface PolicyOutcome {
  passes: number;
  tasks: number;
  interval: Interval | null;
  costPico: number;
}

export interface CascadeComparison {
  /** Tasks where the cascade passed and the other policy failed. */
  wins: number;
  losses: number;
  pValue: number;
  adjustedPValue: number;
  verdict: "clearly-better" | "clearly-worse" | "no-clear-difference";
}

export interface CascadeReport {
  cheap: string;
  strong: string;
  pairedTasks: number;
  escalated: number;
  cascade: PolicyOutcome;
  cheapOnly: PolicyOutcome;
  strongOnly: PolicyOutcome;
  vsStrong: CascadeComparison;
  vsCheap: CascadeComparison;
  text: string;
}

const passed = (item: BenchItem) => typeof item.score === "number" && item.score >= 1;

function outcome(results: readonly boolean[], costPico: number): PolicyOutcome {
  const passes = results.filter(Boolean).length;
  return { passes, tasks: results.length, interval: wilsonInterval(passes, results.length), costPico };
}

function compare(cascade: readonly boolean[], other: readonly boolean[]): Omit<CascadeComparison, "adjustedPValue" | "verdict"> {
  let wins = 0;
  let losses = 0;
  cascade.forEach((value, index) => {
    if (value && !other[index]) wins++;
    if (!value && other[index]) losses++;
  });
  return { wins, losses, pValue: mcnemarExact(losses, wins) };
}

const verdict = (comparison: { wins: number; losses: number }, adjusted: number): CascadeComparison["verdict"] =>
  adjusted < 0.05 ? (comparison.wins > comparison.losses ? "clearly-better" : "clearly-worse") : "no-clear-difference";

/**
 * Chooses the pair to replay among a run's model candidates; routers are left
 * out. The cheapest model answers first. The fallback is the model that passed
 * the most of the rest. Cost and passes are per finished item, so a candidate
 * that finished fewer items is not favored. Ties: on cost, the model with fewer
 * passes goes first, so the cascade escalates towards the stronger one; on
 * passes, the cheaper model is the fallback; then key order. Returns null with
 * fewer than two models.
 */
export function pickCascadePair(
  items: readonly Pick<BenchItem, "candidateKey" | "costPico" | "score" | "state">[],
): { cheap: string; strong: string } | null {
  const stats = new Map<string, { cost: number; passes: number; done: number }>();
  for (const item of items) {
    if (!item.candidateKey.startsWith("model:") || item.state !== "done") continue;
    const entry = stats.get(item.candidateKey) ?? { cost: 0, passes: 0, done: 0 };
    entry.cost += item.costPico;
    entry.passes += typeof item.score === "number" && item.score >= 1 ? 1 : 0;
    entry.done += 1;
    stats.set(item.candidateKey, entry);
  }
  const models = [...stats.entries()].map(([key, entry]) => ({ key, cost: entry.cost / entry.done, rate: entry.passes / entry.done }));
  if (models.length < 2) return null;
  const byKey = (a: { key: string }, b: { key: string }) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  const cheap = [...models].sort((a, b) => a.cost - b.cost || a.rate - b.rate || byKey(a, b))[0]!;
  const strong = models.filter((model) => model.key !== cheap.key).sort((a, b) => b.rate - a.rate || a.cost - b.cost || byKey(a, b))[0]!;
  return { cheap: cheap.key, strong: strong.key };
}

/** Returns null when the two candidates share no completed tasks. */
export function replayCascade(input: {
  items: readonly BenchItem[];
  tasks: readonly BenchTask[];
  cheap: string;
  strong: string;
}): CascadeReport | null {
  const tasks = new Map(input.tasks.map((task) => [task.id, task]));
  const first = (key: string) => new Map(input.items
    .filter((item) => item.candidateKey === key && item.repeatIdx === 0 && item.state === "done")
    .map((item) => [item.taskId, item]));
  const cheapItems = first(input.cheap);
  const strongItems = first(input.strong);
  const shared = [...cheapItems.keys()].filter((taskId) => strongItems.has(taskId) && tasks.has(taskId)).sort();
  if (!shared.length) return null;

  const cascade: boolean[] = [];
  const cheapOnly: boolean[] = [];
  const strongOnly: boolean[] = [];
  let cascadeCost = 0;
  let cheapCost = 0;
  let strongCost = 0;
  let escalated = 0;
  for (const taskId of shared) {
    const cheap = cheapItems.get(taskId)!;
    const strong = strongItems.get(taskId)!;
    cheapOnly.push(passed(cheap));
    strongOnly.push(passed(strong));
    cheapCost += cheap.costPico;
    strongCost += strong.costPico;
    if (acceptsWithoutKey(tasks.get(taskId)!, cheap)) {
      cascade.push(passed(cheap));
      cascadeCost += cheap.costPico;
    } else {
      escalated++;
      cascade.push(passed(strong));
      cascadeCost += cheap.costPico + strong.costPico;
    }
  }

  const vsStrong = compare(cascade, strongOnly);
  const vsCheap = compare(cascade, cheapOnly);
  const [adjustedStrong = 1, adjustedCheap = 1] = holm([vsStrong.pValue, vsCheap.pValue]);
  const report: Omit<CascadeReport, "text"> = {
    cheap: input.cheap,
    strong: input.strong,
    pairedTasks: shared.length,
    escalated,
    cascade: outcome(cascade, cascadeCost),
    cheapOnly: outcome(cheapOnly, cheapCost),
    strongOnly: outcome(strongOnly, strongCost),
    vsStrong: { ...vsStrong, adjustedPValue: adjustedStrong, verdict: verdict(vsStrong, adjustedStrong) },
    vsCheap: { ...vsCheap, adjustedPValue: adjustedCheap, verdict: verdict(vsCheap, adjustedCheap) },
  };
  return { ...report, text: cascadeText(report) };
}

const share = (part: number, whole: number) => (whole ? `${Math.round((100 * part) / whole)}%` : "0%");
const WORDS = { "clearly-better": "clearly better than", "clearly-worse": "clearly worse than", "no-clear-difference": "not clearly different from" } as const;

/** Template text only. */
function cascadeText(report: Omit<CascadeReport, "text">): string {
  const costShare = report.strongOnly.costPico > 0
    ? ` at ${share(report.cascade.costPico, report.strongOnly.costPico)} of the strong model's cost`
    : "";
  return `The cascade passed ${report.cascade.passes}/${report.pairedTasks}${costShare}, escalating ${report.escalated} ${report.escalated === 1 ? "task" : "tasks"} `
    + `(${share(report.escalated, report.pairedTasks)}). The strong model alone passed ${report.strongOnly.passes} and the cheap model alone `
    + `${report.cheapOnly.passes}. The cascade is ${WORDS[report.vsStrong.verdict]} the strong model and `
    + `${WORDS[report.vsCheap.verdict]} the cheap model.`;
}
