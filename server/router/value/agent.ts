/**
 * What one whole coding-agent task costs and how often it succeeds. An agent rereads its work at
 * every step, so a task uses millions of input tokens however short the first message is.
 *
 * The numbers are fitted by `training/towers/agent-fit.ts` on real GitHub issues (decision 0048).
 * Token use did not follow a model's ability or maker, so every model gets the same typical task.
 * Nothing here depends on the length of the conversation, so the choice holds from step to step.
 */
import { costPico, usdFromPico, type TokenPricing } from "../../core/money";
import type { UtilityPreset } from "../utility";
import type { Ability } from "./ability";

/** Tokens in one typical task, summed over all of its requests. */
export const AGENT_TASK = { freshInput: 230_000, cachedInput: 3_480_000, output: 27_000 } as const;

/** What one finished task is worth in USD. A repository change is worth more than one reply. */
export const AGENT_TASK_VALUE_USD: Readonly<Record<UtilityPreset, number>> = { cheapest: 1, balanced: 5, quality: 20 };

/** Log odds of finishing a task at ability 150, and per 10 index points above it. */
const SOLVED = { at150: -0.412, per10: 0.911 } as const;

/** Cached input is charged in full where the provider lists no cache price, or a doubtful $0 one. */
export function agentTaskCostUsd(pricing: TokenPricing & { cacheReadPico?: number | undefined }): number {
  const cached = { promptPico: pricing.cacheReadPico || pricing.promptPico, completionPico: 0 };
  return usdFromPico(costPico({ promptTokens: AGENT_TASK.freshInput, completionTokens: AGENT_TASK.output }, { promptPico: pricing.promptPico, completionPico: pricing.completionPico })
    + costPico({ promptTokens: AGENT_TASK.cachedInput, completionTokens: 0 }, cached));
}

export function agentChance({ index, sd }: Ability): number {
  const spread = SOLVED.per10 * sd / 10;
  return 1 / (1 + Math.exp(-(SOLVED.at150 + SOLVED.per10 * (index - 150) / 10) / Math.sqrt(1 + Math.PI * spread * spread / 8)));
}
