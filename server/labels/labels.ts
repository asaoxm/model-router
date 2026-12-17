/**
 * Preference labels: which answer a user picked when Playground compared the
 * shortlist side by side. Portable: no Node or Worker APIs.
 */
import { z } from "zod";
import { wilsonInterval } from "../bench/stats/wilson";

export interface LabelCandidate {
  modelId: string;
  providerId: string | null;
}

export interface PreferenceLabel {
  /** The Playground turn id, so picking again replaces the label. */
  id: string;
  createdAt: number;
  /** SHA-256 of the prompt; the text itself is kept only with LOG_PROMPTS=true. */
  promptHash: string;
  /** Task class from `assessRequest`, the key recommendations are grouped by. */
  task: string;
  candidates: LabelCandidate[];
  winnerModelId: string;
  prompt: string | null;
}

export const MAX_LABEL_PROMPT_CHARS = 12_000;

/** Request body for `POST /admin/api/labels`. Validated once, at the boundary. */
export const labelInputSchema = z
  .object({
    id: z.string().trim().min(1).max(100),
    prompt: z.string().min(1).max(MAX_LABEL_PROMPT_CHARS).refine((value) => Boolean(value.trim()), "Enter a prompt."),
    candidates: z
      .array(z.object({ modelId: z.string().trim().min(1).max(200), providerId: z.string().trim().min(1).max(100).optional() }))
      .min(2)
      .max(3),
    winnerModelId: z.string().trim().min(1).max(200),
  })
  .strict()
  .superRefine((input, ctx) => {
    const ids = input.candidates.map((candidate) => candidate.modelId);
    if (new Set(ids).size !== ids.length) ctx.addIssue({ code: "custom", message: "Each candidate must be a different model.", path: ["candidates"] });
    if (ids.some((id) => id.startsWith("router/"))) {
      ctx.addIssue({ code: "custom", message: "Candidates must be concrete models, not routes.", path: ["candidates"] });
    }
    if (!ids.includes(input.winnerModelId)) {
      ctx.addIssue({ code: "custom", message: "The winner must be one of the candidates.", path: ["winnerModelId"] });
    }
  });
export type LabelInput = z.infer<typeof labelInputSchema>;

export interface PreferenceTally {
  wins: number;
  comparisons: number;
  /** Wins expected by chance: the sum of 1 / (candidates) over its comparisons. */
  chanceWins: number;
}

/** task → modelId → tally. A read-only snapshot handed to routing. */
export type PreferenceIndex = ReadonlyMap<string, ReadonlyMap<string, PreferenceTally>>;

/** Each label is one comparison for every candidate and one win for the winner. */
export function buildPreferenceIndex(labels: readonly PreferenceLabel[]): PreferenceIndex {
  const index = new Map<string, Map<string, PreferenceTally>>();
  for (const label of labels) {
    const byModel = index.get(label.task) ?? new Map<string, PreferenceTally>();
    index.set(label.task, byModel);
    for (const candidate of label.candidates) {
      const tally = byModel.get(candidate.modelId) ?? { wins: 0, comparisons: 0, chanceWins: 0 };
      byModel.set(candidate.modelId, {
        wins: tally.wins + (candidate.modelId === label.winnerModelId ? 1 : 0),
        comparisons: tally.comparisons + 1,
        chanceWins: tally.chanceWins + 1 / label.candidates.length,
      });
    }
  }
  return index;
}

/** Comparisons a model needs for a task before picks affect ranking. */
export const MIN_PREFERENCE_COMPARISONS = 3;
/** Score points for a Wilson lower bound one unit above chance. See decision 0024. */
export const PREFERENCE_WEIGHT = 16;

export interface PreferenceSignal {
  wins: number;
  comparisons: number;
  chanceWins: number;
  /** Conservative win rate: the Wilson 95% lower bound. */
  lower: number;
  /** Added to the Smart static score. Positive or negative. */
  term: number;
}

/** Pure: the ranking adjustment for one model on one task, or null below the minimum. */
export function preferenceSignal(index: PreferenceIndex | undefined, task: string, modelId: string): PreferenceSignal | null {
  const tally = index?.get(task)?.get(modelId);
  if (!tally || tally.comparisons < MIN_PREFERENCE_COMPARISONS) return null;
  const lower = wilsonInterval(tally.wins, tally.comparisons)?.low ?? 0;
  // Compared with the chance rate, so two-way and three-way picks weigh fairly.
  return { ...tally, lower, term: PREFERENCE_WEIGHT * (lower - tally.chanceWins / tally.comparisons) };
}

export interface LabelSummaryRow {
  task: string;
  modelId: string;
  wins: number;
  comparisons: number;
  chanceWins: number;
  /** Wilson 95% interval on the win rate. */
  low: number;
  high: number;
  /** True once picks affect Smart static ranking for this task. */
  active: boolean;
}

export function summarizeLabels(index: PreferenceIndex): LabelSummaryRow[] {
  const rows: LabelSummaryRow[] = [];
  for (const [task, byModel] of index) {
    for (const [modelId, tally] of byModel) {
      const interval = wilsonInterval(tally.wins, tally.comparisons);
      rows.push({
        task, modelId, ...tally,
        low: interval?.low ?? 0, high: interval?.high ?? 1,
        active: tally.comparisons >= MIN_PREFERENCE_COMPARISONS,
      });
    }
  }
  return rows.sort((a, b) => a.task.localeCompare(b.task) || b.wins - a.wins || a.modelId.localeCompare(b.modelId));
}
