import type { BenchItem, BenchTask, Candidate, RunConfig } from "./core/schemas";
import { candidateKey } from "./core/schemas";
import type { BenchJudgment } from "./core/storage";
import { mcnemarExact } from "./stats/mcnemar";
import { GatewayError } from "../core/errors";
import type { ReserveSpend } from "./engine/budget";

/**
 * Pairwise ("head to head") judging. A pairwise run has exactly two candidates
 * and an AI grader; at finalization the grader sees both answers in both orders,
 * and the verdicts are averaged. The summary is stored with the run, so reading
 * it never calls a model.
 */

export type PairwiseWinner = "first" | "second" | "tie";

export interface PairwiseCandidateRef {
  key: string;
  label: string;
}

export interface PairwiseSummary {
  first: PairwiseCandidateRef;
  second: PairwiseCandidateRef;
  /** Whole-task verdicts after averaging both presentation orders. */
  firstWins: number;
  secondWins: number;
  ties: number;
  judged: number;
  /** Tasks the grader could not judge (transport or parse errors). */
  errors: number;
  /** Tasks left unjudged because the spending limit was reached. */
  skipped: number;
  /** Two-sided exact McNemar/sign test over the discordant verdicts. */
  pValue: number;
}

export interface PairwiseJudgeInput {
  task: BenchTask;
  answerA: string;
  answerB: string;
  judgeModel: string;
  rubricId: string;
  reserveSpend?: ReserveSpend;
}

export type PairwiseJudgeFn = (input: PairwiseJudgeInput) => Promise<{
  outcome: PairwiseWinner;
  costPico: number;
}>;

function ref(candidate: Candidate): PairwiseCandidateRef {
  return {
    key: candidateKey(candidate),
    label: candidate.kind === "model" ? candidate.modelId : candidate.routerId,
  };
}

/**
 * Judge every task both candidates completed. Only the first repeat is used:
 * pairwise verdicts are per task, not per repeat. Errors are counted and the
 * task is left out of the tally rather than silently scored as a tie.
 */
/** One task's verdict, as persisted between judging chunks. */
export interface PairwiseVerdict {
  taskId: string;
  /** `null` means the grader failed for this task; it is not re-tried. */
  outcome: PairwiseWinner | null;
  costPico: number;
}

export async function judgeRunPairs(input: {
  config: RunConfig;
  items: readonly BenchItem[];
  tasks: readonly BenchTask[];
  judge: PairwiseJudgeFn;
  /** Money left under the run's hard cap; judging stops before it is passed. */
  maxCostPico?: number;
  reserveSpend?: ReserveSpend;
  /** New verdicts this call may produce; omitted means no limit. */
  maxTasks?: number;
  /** Verdicts already recorded, so a resumed finalize never grades twice. */
  existing?: readonly PairwiseVerdict[];
}): Promise<{ summary: PairwiseSummary; costPico: number; verdicts: PairwiseVerdict[]; pending: number }> {
  const [a, b] = input.config.candidates;
  const judgeConfig = input.config.judge;
  if (!a || !b) throw new Error("A pairwise run needs exactly two candidates.");
  if (!judgeConfig) throw new Error("A pairwise run needs an AI grader.");

  const keyA = candidateKey(a);
  const keyB = candidateKey(b);
  const taskById = new Map(input.tasks.map((task) => [task.id, task]));

  const pairs = new Map<string, { a?: BenchItem; b?: BenchItem }>();
  for (const item of input.items) {
    if (item.repeatIdx !== 0 || item.state !== "done" || !item.output) continue;
    if (item.candidateKey !== keyA && item.candidateKey !== keyB) continue;
    const entry = pairs.get(item.taskId) ?? {};
    if (item.candidateKey === keyA) entry.a = item;
    else entry.b = item;
    pairs.set(item.taskId, entry);
  }

  const existingByTask = new Map((input.existing ?? []).map((verdict) => [verdict.taskId, verdict]));
  let firstWins = 0;
  let secondWins = 0;
  let ties = 0;
  let errors = 0;
  let skipped = 0;
  let costPico = 0;
  let pending = 0;
  const verdicts: PairwiseVerdict[] = [];

  const tally = (outcome: PairwiseWinner | null) => {
    if (outcome === "first") firstWins += 1;
    else if (outcome === "second") secondWins += 1;
    else if (outcome === "tie") ties += 1;
    else errors += 1;
  };

  for (const [taskId, pair] of pairs) {
    const task = taskById.get(taskId);
    if (!task || !pair.a?.output || !pair.b?.output) continue;

    const recorded = existingByTask.get(taskId);
    if (recorded) {
      tally(recorded.outcome);
      continue;
    }
    // A chunk that is already at its task limit leaves the rest for the next
    // queue message so a finalize stays inside the subrequest budget.
    if (input.maxTasks !== undefined && verdicts.length >= input.maxTasks) {
      pending += 1;
      continue;
    }
    if (input.maxCostPico !== undefined && costPico >= input.maxCostPico) {
      skipped += 1;
      continue;
    }

    try {
      const result = await input.judge({
        task,
        answerA: pair.a.output,
        answerB: pair.b.output,
        judgeModel: judgeConfig.model,
        rubricId: judgeConfig.rubricId,
        reserveSpend: input.reserveSpend,
      });
      costPico += result.costPico;
      verdicts.push({ taskId, outcome: result.outcome, costPico: result.costPico });
      tally(result.outcome);
    } catch (error) {
      if (error instanceof GatewayError && error.code === "budget_exhausted") {
        skipped += 1;
        continue;
      }
      verdicts.push({ taskId, outcome: null, costPico: 0 });
      tally(null);
    }
  }

  return {
    summary: {
      first: ref(a),
      second: ref(b),
      firstWins,
      secondWins,
      ties,
      judged: firstWins + secondWins + ties,
      errors,
      skipped,
      pValue: mcnemarExact(firstWins, secondWins),
    },
    costPico,
    verdicts,
    pending,
  };
}

const PAIRWISE_ID = "pair:";
const PAIRWISE_RUBRIC = "pairwise";
const PAIRWISE_ERROR_RUBRIC = "pairwise:error";

/** Read persisted per-task verdicts back out of the judgments table. */
export function pairwiseVerdicts(judgments: readonly BenchJudgment[]): PairwiseVerdict[] {
  return judgments
    .filter((judgment) => judgment.id.startsWith(PAIRWISE_ID))
    .map((judgment) => {
      const score: number = judgment.score;
      return {
        taskId: judgment.id.slice(PAIRWISE_ID.length),
        outcome:
          judgment.rubricId === PAIRWISE_ERROR_RUBRIC
            ? null
            : score >= 1
              ? "first"
              : score <= 0
                ? "second"
                : "tie",
        costPico: judgment.costPico,
      };
    });
}

/** Store one verdict so the next chunk skips this task. */
export function pairwiseJudgment(
  runId: string,
  verdict: PairwiseVerdict,
  judgeModel: string,
  createdAt: number,
): BenchJudgment {
  return {
    id: `${PAIRWISE_ID}${verdict.taskId}`,
    runId,
    itemId: verdict.taskId,
    rubricId: verdict.outcome === null ? PAIRWISE_ERROR_RUBRIC : PAIRWISE_RUBRIC,
    judgeModel,
    passed: verdict.outcome === "first",
    score: verdict.outcome === "first" ? 1 : verdict.outcome === "second" ? 0 : 0.5,
    rationale: verdict.outcome ?? "",
    costPico: verdict.costPico,
    createdAt,
  };
}
