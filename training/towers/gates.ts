import { z } from "zod";
import { verifyFreeze, type FrozenOutcome, type FrozenPrompt } from "../eval/panel";
import type { EvaluationSummary } from "../eval/metrics";

export const MIN_TRAIN_PROMPTS = 20_000;
export const MIN_TRAIN_MODELS = 8;

export const designSchema = z.object({
  version: z.literal("routerlm-wave-4-design-v1"),
  freezeSha256: z.string().regex(/^[a-f\d]{64}$/),
  pool: z.array(z.string().min(1)).min(MIN_TRAIN_MODELS).refine((ids) => new Set(ids).size === ids.length, "Use distinct canonical model IDs."),
  labelClass: z.enum(["objective", "judge-score"]),
  protocol: z.string().min(1),
  practicalGap: z.number().gt(0).lte(1),
  minimumMatchedPrompts: z.number().int().min(2),
  minimumMatchedFraction: z.number().gt(0).lte(1),
}).strict();

export type DevelopmentDesign = z.infer<typeof designSchema>;

type FrozenInput = ReturnType<typeof verifyFreeze>;

function approvedSources(data: FrozenInput): Set<string> {
  const denied = new Set(data.freeze.sources.filter((source) =>
    source.status !== "training" || !source.license?.trim() || !source.revision?.trim()).map(({ dataset }) => dataset));
  return new Set(data.freeze.sources.filter(({ dataset }) => !denied.has(dataset)).map(({ dataset }) => dataset));
}

export function admittedPanels(data: FrozenInput, canonical: ReadonlySet<string>) {
  const sources = approvedSources(data);
  const prompts = new Map<string, FrozenPrompt>();
  for (const prompt of data.corpus.prompts) {
    if (prompt.split !== "train" && prompt.split !== "development") continue;
    if (prompt.references.every((ref) => ref.use === "training" && sources.has(ref.dataset))) prompts.set(prompt.promptHash, prompt);
  }
  const grouped = new Map<string, {
    labelClass: "objective" | "judge-score"; protocol: string; cells: Map<string, FrozenOutcome | null>;
  }>();
  for (const outcome of data.corpus.outcomes) {
    if (outcome.labelClass !== "objective" && outcome.labelClass !== "judge-score") continue;
    if (!canonical.has(outcome.modelId) || !prompts.get(outcome.promptHash)?.references.some((ref) => ref.dataset === outcome.dataset)) continue;
    const { protocol, labelClass } = outcome;
    const key = JSON.stringify([protocol, labelClass]);
    const group = grouped.get(key) ?? { protocol, labelClass, cells: new Map<string, FrozenOutcome | null>() };
    const cell = JSON.stringify([outcome.promptHash, outcome.modelId]);
    const previous = group.cells.get(cell);
    group.cells.set(cell, previous === null || (previous && previous.score !== outcome.score) ? null : outcome);
    grouped.set(key, group);
  }
  return [...grouped.values()].map(({ labelClass, protocol, cells }) => {
    const train: FrozenOutcome[] = [];
    const development: FrozenOutcome[] = [];
    for (const row of cells.values()) {
      if (!row) continue;
      (prompts.get(row.promptHash)?.split === "train" ? train : development).push(row);
    }
    const datasetIds = new Set([...train, ...development].map(({ dataset }) => dataset));
    const developmentPrompts = [...prompts.values()].filter((prompt) =>
      prompt.split === "development" && prompt.references.some(({ dataset }) => datasetIds.has(dataset)));
    return { labelClass, protocol, train, development, developmentPrompts };
  });
}

export function panelCoverage(outcomes: readonly FrozenOutcome[]) {
  const byPrompt = new Map<string, Set<string>>();
  const models = new Set<string>();
  for (const { promptHash, modelId } of outcomes) {
    const scored = byPrompt.get(promptHash) ?? new Set<string>();
    scored.add(modelId);
    models.add(modelId);
    byPrompt.set(promptHash, scored);
  }
  return {
    prompts: byPrompt.size, models: models.size, outcomes: outcomes.length,
    promptsWithEightModels: [...byPrompt.values()].filter((scored) => scored.size >= MIN_TRAIN_MODELS).length,
  };
}

export function headroomGate(
  summary: Pick<EvaluationSummary, "strongestBaseline" | "strongestOracleGap" | "baselines" | "rows">,
  design: DevelopmentDesign,
  requiredBaselines: readonly string[],
) {
  const gap = summary.strongestOracleGap;
  const strongest = summary.strongestBaseline;
  const commonRows = gap?.rows ?? 0;
  const commonFraction = summary.rows === 0 ? 0 : commonRows / summary.rows;
  if (strongest?.comparedBaselines.length !== requiredBaselines.length ||
      !requiredBaselines.every((name) => strongest.comparedBaselines.includes(name) && summary.baselines[name]?.top1.scored)) {
    return { passed: false, reason: "Required baselines do not share scored development coverage.", commonRows, commonFraction };
  }
  if (commonRows < design.minimumMatchedPrompts || commonFraction < design.minimumMatchedFraction) {
    return { passed: false, reason: "Matched development coverage is below the approved design.", commonRows, commonFraction };
  }
  if (gap?.meanDifference == null || !gap.interval || gap.interval.low <= 0 || gap.meanDifference < design.practicalGap) {
    return { passed: false, reason: "The paired interval and practical effect criteria were not both met.", commonRows, commonFraction };
  }
  return { passed: true, reason: "The agreed development criteria passed.", commonRows, commonFraction };
}
