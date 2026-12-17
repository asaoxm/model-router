import type {
  Condition,
  Policy,
  Preset,
  RoutingTarget,
  Rule,
  Tier,
} from "@/lib/api/schemas";

/**
 * Console-only policy preview for the Simple editor and MSW fixtures.
 *
 * This is deliberately not the gateway router: it has no catalog, keys, hard
 * gates, provider preferences, or learned order. "Test routing" calls
 * `/admin/api/routing/explain` and must be used for any real decision.
 */

export const PRESET_TIERS: Record<Exclude<Preset, "custom">, Tier[]> = {
  balanced: ["medium", "large", "small"],
  cheapest: ["small", "medium", "large"],
  fastest: ["small", "medium", "large"],
  best_quality: ["large", "medium", "small"],
};

export interface RoutingInput {
  prompt: string;
  hasImage?: boolean;
  usesTools?: boolean;
}

export const CONDITION_LABELS: Record<Condition, string> = {
  image: "the message has an image",
  tools: "the request uses tools",
  short: "the message is short",
  code: "it looks like code",
  math: "it looks like math or reasoning",
  long: "the message is long",
};

export const TIER_LABELS: Record<Tier, string> = {
  small: "Small models",
  medium: "Medium models",
  large: "Large models",
};

export function targetLabel(target: RoutingTarget): string {
  switch (target.kind) {
    case "tier":
      return TIER_LABELS[target.tier];
    case "model":
      return target.modelId;
    case "chain":
      return target.tiers.map((t) => TIER_LABELS[t].replace(" models", "")).join(" → ");
  }
}

const CODE_PATTERN =
  /```|function\s|const\s|=>|;\s*$|SELECT\s|FROM\s|class\s|def\s|import\s|<html|npm\s|git\s|docker\s/i;
const MATH_PATTERN =
  /prove|theorem|derive|integral|equation|probability|reasons? about|step by step|\d\s*[+\-*/=]\s*\d/i;

export function detectConditions({ prompt, hasImage, usesTools }: RoutingInput): Condition[] {
  const text = prompt.trim();
  const words = text ? text.split(/\s+/).length : 0;
  const conditions: Condition[] = [];
  if (hasImage) conditions.push("image");
  if (usesTools) conditions.push("tools");
  if (text.length > 0 && words < 8) conditions.push("short");
  if (CODE_PATTERN.test(text)) conditions.push("code");
  if (MATH_PATTERN.test(text)) conditions.push("math");
  if (words > 120) conditions.push("long");
  return conditions;
}

export function ruleLabel(rule: Rule): string {
  return `When ${CONDITION_LABELS[rule.when]}, use ${targetLabel(rule.target)}`;
}

export interface RoutingPlan {
  targets: RoutingTarget[];
  signals: Condition[];
  rulesApplied: string[];
}

/**
 * Rules run first, then the style's default order. Duplicate neighbours are
 * collapsed so the trace does not repeat itself.
 */
export function planRouting(policy: Policy, input: RoutingInput): RoutingPlan {
  const signals = detectConditions(input);
  const matched = policy.rules.filter((rule) => signals.includes(rule.when));
  const defaults: RoutingTarget[] =
    policy.preset === "custom" && policy.fallbacks.length > 0
      ? policy.fallbacks.map((f) => f.target)
      : PRESET_TIERS[policy.preset === "custom" ? "balanced" : policy.preset].map((tier) => ({
          kind: "tier" as const,
          tier,
        }));

  const targets: RoutingTarget[] = [];
  const key = (t: RoutingTarget) =>
    t.kind === "tier" ? `tier:${t.tier}` : t.kind === "model" ? `model:${t.modelId}` : `chain:${t.tiers.join(",")}`;
  for (const target of [...matched.map((r) => r.target), ...defaults]) {
    if (targets.length === 0 || key(targets[targets.length - 1]!) !== key(target)) targets.push(target);
  }

  return { targets, signals, rulesApplied: matched.map(ruleLabel) };
}

export function signalLabels(signals: Condition[]): string[] {
  return signals.map((s) => CONDITION_LABELS[s]);
}

export function defaultPolicy(now = Date.now()): Policy {
  return {
    preset: "balanced",
    fallbacks: [
      { id: "fb-small", label: "Small models", target: { kind: "tier", tier: "small" } },
      { id: "fb-medium", label: "Medium models", target: { kind: "tier", tier: "medium" } },
      { id: "fb-large", label: "Large models", target: { kind: "tier", tier: "large" } },
    ],
    rules: [
      { id: "rule-image", when: "image", target: { kind: "tier", tier: "large" } },
      { id: "rule-code", when: "code", target: { kind: "chain", tiers: ["medium", "large"] } },
    ],
    advancedYaml: null,
    updatedAt: now,
  };
}
