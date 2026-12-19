import { picoFromUsd, type PriceLookup, type TokenPricing } from "../../core/money";
import type { BenchTask, RunConfig } from "../core/schemas";
import { sampleTasks } from "../core/factory";

export interface EstimateBreakdown {
  candidateKey: string;
  items: number;
  costPico: number;
  priced: boolean;
}

export interface Estimate {
  tasks: number;
  items: number;
  costPico: number;
  estimatedUsd: number;
  estimatedMinutes: number;
  judgeCostPico: number;
  breakdown: EstimateBreakdown[];
  unpricedCandidates: string[];
  caveats: string[];
}

/**
 * A deliberately rough pre-run estimate. It uses the catalog price and a token
 * estimator, so it is labeled "about" everywhere it is shown. The mandatory
 * budget, not this number, is what protects the user.
 */
export function estimateRun(input: {
  tasks: readonly BenchTask[];
  config: RunConfig;
  pricing: PriceLookup;
  tokenEstimate: (messages: BenchTask["messages"]) => number;
  judgePricing?: TokenPricing | null;
  tokensPerSecond?: number;
  overheadMsPerItem?: number;
}): Estimate {
  const tasks = sampleTasks(input.tasks, input.config.taskLimit, input.config.sampleSeed);
  const tasksPerCandidate = tasks.length * input.config.repeats;
  const breakdown: EstimateBreakdown[] = [];
  const unpriced: string[] = [];
  let costPico = 0;
  let items = 0;

  for (const candidate of input.config.candidates) {
    if (candidate.kind === "router") {
      // A router's price depends on what it chooses, so no honest static price.
      unpriced.push(candidate.routerId);
      items += tasksPerCandidate;
      breakdown.push({ candidateKey: `router:${candidate.routerId}`, items: tasksPerCandidate, costPico: 0, priced: false });
      continue;
    }
    // A pinned candidate is served only by its provider, so price that endpoint.
    const pricing = input.pricing(candidate.modelId, input.config.pinProvider ? candidate.providerId : undefined);
    if (!pricing) {
      unpriced.push(candidate.modelId);
      items += tasksPerCandidate;
      breakdown.push({ candidateKey: `model:${candidate.modelId}`, items: tasksPerCandidate, costPico: 0, priced: false });
      continue;
    }
    const perItem = tasks.reduce((sum, task) => {
      const promptTokens = input.tokenEstimate(task.messages);
      return sum + promptTokens * pricing.promptPico + input.config.maxTokens * pricing.completionPico + (pricing.requestPico ?? 0);
    }, 0) * input.config.repeats;
    costPico += perItem;
    items += tasksPerCandidate;
    breakdown.push({ candidateKey: `model:${candidate.modelId}`, items: tasksPerCandidate, costPico: perItem, priced: true });
  }

  let judgeCostPico = 0;
  if (input.config.judge && input.judgePricing) {
    // A head-to-head run grades every task twice (both presentation orders);
    // a score run grades only judge-scored tasks, once per candidate.
    const judgeCalls =
      input.config.mode === "pairwise"
        ? tasks.length * 2
        : tasks.filter((task) => task.scorer.kind === "judge").length * input.config.repeats * input.config.candidates.length;
    judgeCostPico =
      judgeCalls *
      (input.judgePricing.promptPico * (input.config.maxTokens + 500) + input.judgePricing.completionPico * 512 + (input.judgePricing.requestPico ?? 0));
    costPico += judgeCostPico;
  }

  const tokensPerSecond = input.tokensPerSecond ?? 50;
  const overhead = input.overheadMsPerItem ?? 500;
  const generationSeconds = (input.config.maxTokens / tokensPerSecond) * (items + (input.config.judge ? items * 0.3 : 0));
  const minutes = (generationSeconds + (items * overhead) / 1_000) / Math.max(1, input.config.concurrency);

  const caveats = [
    "An estimate from catalog prices and an approximate token count, not a quote.",
    "Prompt tokens are estimated; provider-reported usage decides the real spend.",
  ];
  if (unpriced.length > 0) {
    caveats.push(`No static price for ${unpriced.join(", ")}; its cost is not included.`);
  }
  if (input.config.judge && !input.judgePricing) {
    caveats.push("AI grader cost is not included because its price is unknown.");
  }

  return {
    tasks: tasks.length,
    items,
    costPico,
    estimatedUsd: costPico / 1_000_000_000_000,
    estimatedMinutes: Math.max(1, Math.round(minutes)),
    judgeCostPico,
    breakdown,
    unpricedCandidates: unpriced,
    caveats,
  };
}

/** The wizard defaults the hard limit to 1.5x the estimate. */
export function defaultBudgetUsd(estimate: Estimate, multiplier = 1.5): number {
  const minimum = 0.01;
  return Math.max(minimum, Number(((estimate.estimatedUsd * multiplier) || minimum).toFixed(4)));
}

export { picoFromUsd };
