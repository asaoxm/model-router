/**
 * Three suggestions instead of a ranked list: the best result, the best value and a free one on this
 * computer. They are chosen from what the user says they can use; one line may name something outside it.
 */
import type { UtilityPreset } from "./utility";
import { makerOf } from "./model-identity";
import type { SmartRecommendation } from "./smart";

/** What someone can use: a paid app from a maker, a tool with several makers, or this gateway's own keys and local models. */
export const ACCESS = ["claude", "chatgpt", "gemini", "cursor", "keys", "local"] as const;
export type Access = (typeof ACCESS)[number];

const MAKERS: Readonly<Partial<Record<Access, readonly string[]>>> = {
  claude: ["anthropic"], chatgpt: ["openai"], gemini: ["google"], cursor: ["anthropic", "openai", "google", "xai"],
};

export type PickKind = "best" | "value" | "free";
/** Best result weighs quality as the `quality` setting does, best value as `balanced` does. */
export const PICK_UTILITY: Readonly<Record<Exclude<PickKind, "free">, UtilityPreset>> = { best: "quality", value: "balanced" };

export interface Pick { kind: PickKind; option: SmartRecommendation | null; note: string | null }
export interface Picks { picks: Pick[]; outside: SmartRecommendation | null }

export interface PickInput {
  /** Every model of the catalog, ranked for each kind. */
  best: readonly SmartRecommendation[];
  value: readonly SmartRecommendation[];
  /** Models the gateway can call now, ranked. */
  available: readonly SmartRecommendation[];
  isLocal: (providerId: string) => boolean;
  /** A local runtime answered, whether or not its models fit the task. */
  localRunning: boolean;
  /** Empty when the user has not said: then everything counts. */
  access: readonly Access[];
}

/** A model outside the user's list is worth a line only when its predicted chance is this much higher. */
const CLEARLY_BETTER = 0.05;

const placed = (option: SmartRecommendation) => option.chance !== null && option.estimatedCostUsd !== null || option.evidence === "user";

export function choosePicks({ best, value, available, isLocal, localRunning, access }: PickInput): Picks {
  const usable = (option: SmartRecommendation): boolean => access.length === 0 || access.some((entry) =>
    entry === "keys" ? option.configured && !isLocal(option.providerId)
      : entry === "local" ? option.configured && isLocal(option.providerId)
        : MAKERS[entry]!.includes(makerOf(option.modelId)));
  // Media and models without a score still give a list, so fall back to its order.
  const first = (ranked: readonly SmartRecommendation[]) => ranked.find((option) => usable(option) && placed(option)) ?? ranked.find(usable) ?? null;
  const none = access.length ? "Nothing you can use fits this task." : "No model in the catalog fits this task.";
  const local = available.find((option) => isLocal(option.providerId)) ?? null;
  const bestPick = first(best);
  const top = best.find(placed) ?? null;
  return {
    picks: [
      { kind: "best", option: bestPick, note: bestPick ? null : none },
      { kind: "value", option: first(value), note: first(value) ? null : none },
      { kind: "free", option: local, note: local ? null : localRunning ? "None of the models on this computer can do this task." : "No local model is running. Start Ollama to get one." },
    ],
    outside: top && !usable(top) && (bestPick?.chance ?? 0) + CLEARLY_BETTER <= (top.chance ?? 0) ? top : null,
  };
}
