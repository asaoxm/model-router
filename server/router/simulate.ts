/**
 * Routing simulator (decision 0040): replay the routing features of past
 * requests under each preset, with no model calls. Pure: the caller supplies
 * the planner and the latency estimate.
 */
import type { RequestSample } from "../gateway/request-log";
import type { RouteAttempt } from "./plan";

export interface SimPreset {
  id: string;
  label: string;
  model: string;
}

export const SIM_PRESETS: readonly SimPreset[] = [
  { id: "cheapest", label: "Cheapest", model: "router/cheapest" },
  { id: "fastest", label: "Fastest", model: "router/fastest" },
  { id: "smart", label: "Smart static", model: "router/smart" },
  { id: "large", label: "Large models", model: "router/large" },
];

/** Distinct feature groups planned per preset; the rest are counted, not simulated. */
export const MAX_SIM_GROUPS = 100;

export type SimFeatures = NonNullable<RequestSample["features"]>;

export interface SimGroup {
  features: SimFeatures;
  requests: number;
  promptTokens: number;
  completionTokens: number;
}

export interface SimRow {
  id: string;
  label: string;
  costPico: number;
  /** Requests a preset could route. */
  routable: number;
  unroutable: number;
  /** Mean over requests with a latency measurement; null when none has one. */
  latencyMs: number | null;
  latencyCoverage: number;
  topModels: Array<{ modelId: string; share: number }>;
}

export interface SimResult {
  /** Requests in the window, and how many were replayed. */
  requests: number;
  simulated: number;
  actual: SimRow;
  presets: SimRow[];
  notes: string[];
}

export function groupSamples(samples: readonly RequestSample[]): { groups: SimGroup[]; skipped: number } {
  const groups = new Map<string, SimGroup>();
  let skipped = 0;
  for (const sample of samples) {
    if (!sample.features) {
      skipped++;
      continue;
    }
    const key = JSON.stringify(sample.features);
    const group = groups.get(key) ?? { features: sample.features, requests: 0, promptTokens: 0, completionTokens: 0 };
    group.requests++;
    group.promptTokens += sample.promptTokens;
    group.completionTokens += sample.completionTokens;
    groups.set(key, group);
  }
  const sorted = [...groups.values()].sort((a, b) => b.requests - a.requests);
  const kept = sorted.slice(0, MAX_SIM_GROUPS);
  skipped += sorted.slice(MAX_SIM_GROUPS).reduce((sum, group) => sum + group.requests, 0);
  return { groups: kept, skipped };
}

function topModels(counts: Map<string, number>, total: number): SimRow["topModels"] {
  return [...counts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([modelId, count]) => ({ modelId, share: total ? count / total : 0 }));
}

export function simulateRouting(input: {
  samples: readonly RequestSample[];
  presets?: readonly SimPreset[];
  plan(model: string, features: SimFeatures): RouteAttempt | null;
  /** Estimated latency of one request on an endpoint; null when unmeasured. */
  latency(endpointId: string, outputTokens: number): number | null;
}): SimResult {
  const { groups, skipped } = groupSamples(input.samples);
  const simulated = groups.reduce((sum, group) => sum + group.requests, 0);
  const keys = new Set(groups.map((group) => JSON.stringify(group.features)));
  const replayed = input.samples.filter((sample) => sample.features && keys.has(JSON.stringify(sample.features)));

  const actualModels = new Map<string, number>();
  for (const sample of replayed) actualModels.set(sample.servedModel, (actualModels.get(sample.servedModel) ?? 0) + 1);
  const succeeded = replayed.filter((sample) => sample.status === "ok");
  const actual: SimRow = {
    id: "actual",
    label: "What happened",
    costPico: replayed.reduce((sum, sample) => sum + sample.costPico, 0),
    routable: succeeded.length,
    unroutable: replayed.length - succeeded.length,
    latencyMs: succeeded.length ? Math.round(succeeded.reduce((sum, sample) => sum + sample.latencyMs, 0) / succeeded.length) : null,
    latencyCoverage: replayed.length ? succeeded.length / replayed.length : 0,
    topModels: topModels(actualModels, replayed.length),
  };

  const presets = (input.presets ?? SIM_PRESETS).map((preset): SimRow => {
    let costPico = 0;
    let routable = 0;
    let latencySum = 0;
    let measured = 0;
    const models = new Map<string, number>();
    for (const group of groups) {
      const attempt = input.plan(preset.model, group.features);
      if (!attempt) continue;
      routable += group.requests;
      models.set(attempt.modelId, (models.get(attempt.modelId) ?? 0) + group.requests);
      costPico += group.promptTokens * attempt.pricing.promptPico
        + group.completionTokens * attempt.pricing.completionPico
        + group.requests * (attempt.pricing.requestPico ?? 0);
      const latency = input.latency(attempt.endpointId, Math.round(group.completionTokens / group.requests));
      if (latency !== null) {
        latencySum += latency * group.requests;
        measured += group.requests;
      }
    }
    return {
      id: preset.id,
      label: preset.label,
      costPico,
      routable,
      unroutable: simulated - routable,
      latencyMs: measured ? Math.round(latencySum / measured) : null,
      latencyCoverage: simulated ? measured / simulated : 0,
      topModels: topModels(models, routable),
    };
  });

  const notes = [
    "Estimates use each request's recorded token counts and today's catalog prices. No model was called.",
    "Prompt text is not stored, so presets that read the prompt's wording (Smart static) are approximate.",
  ];
  if (skipped) notes.push(`${skipped} request${skipped === 1 ? " was" : "s were"} not replayed: logged before routing features were kept, or outside the ${MAX_SIM_GROUPS} most common kinds.`);
  return { requests: input.samples.length, simulated, actual, presets, notes };
}
