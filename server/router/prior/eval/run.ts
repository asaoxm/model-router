/** @import { } from ".";
 * Eval harness for the router prior eval wave.
 *
 * It runs a single analyzed prompt (text or uploaded docs) through the same
 * router planning pipeline the gateway uses, then compares the learned/rules
 * pick against the documented baselines and emits the evaluation numbers the
 * report quotes.
 *
 * Learned routing is currently not wired in this repo beyond the existing
 * learned ranker code, so this harness records that honestly instead of
 * pretending the prior can already choose a model.
 */

import { analyzeContext, type Document } from "./analyze";
import { baselinePick, type BaselineKind } from "./baselines";
import type { Category, Tier } from "../../../research/types";
import type { CatalogIndex } from "../../../catalog/index";
import type { PolicyConfig } from "../../../router/policy";
import { ProfileIndex } from "../../../research/index";
import type { RouteRequest } from "../../stages";
import { classify, type ClassifierFeatures } from "../../classify";
import { categoryFor } from "../../learned/features";
import type { PriorArtifact } from "../artifact";
import { planComparison } from "../../plan";
import { summarizeComparison } from "../../explain";
import type { CatalogEndpoint, CatalogModel } from "../../../catalog/schema";
import { blendedPico } from "../../../catalog/index";

export interface EvalOptions {
  catalog: CatalogIndex;
  policy: PolicyConfig;
  research: ProfileIndex | undefined;
  priorArtifact?: PriorArtifact;
  request: {
    model: string;
    primary: string;
    documents?: Document[];
    provider?: RouteRequest["provider"];
    maxTokens?: number;
    taskOverride?: ClassifierFeatures["taskType"];
  };
}

export interface EvalResult {
  context: ReturnType<typeof analyzeContext>;
  taskType: ClassifierFeatures["taskType"];
  category: Category;
  planNotes: string[];
  baselinePicks: Record<BaselineKind, string | null>;
  priorAvailable: boolean;
  priorNotes: string[];
  metricsNote: string;
}

export function runEval(input: EvalOptions): EvalResult {
  const { catalog, policy, research, priorArtifact, request } = input;
  const context = analyzeContext({ primary: request.primary, documents: request.documents });
  const features = classify({
    messages: [{ role: "user", content: context.text }],
    hasTools: context.signals.hasTools,
    hasJsonSchema: context.signals.hasJsonSchema,
    hasImages: context.signals.hasImages,
  });

  const category = categoryFor(features);
  const requestForPlan: RouteRequest = {
    model: request.model,
    messages: [{ role: "user", content: context.text }],
    provider: request.provider ?? undefined,
    max_tokens: request.maxTokens,
    hasTools: context.signals.hasTools,
    hasJsonSchema: context.signals.hasJsonSchema,
    hasImages: context.signals.hasImages,
    taskOverride: request.taskOverride,
  };

  const plan = planComparison(requestForPlan, {
    catalog,
    policy,
    configuredProviders: configuredSet(catalog),
    ...(research ? { research } : {}),
    seed: 20260101,
    now: Date.now(),
  });

  const baselinePicks: Record<string, string | null> = {};
  for (const kind of BASELINES) {
    baselinePicks[kind] = bestBaselinePick(kind, catalog, policy, features);
  }

  const priorAvailable = Boolean(priorArtifact);
  const priorNotes: string[] = [];
  if (!priorArtifact) {
    priorNotes.push("No prior artifact loaded; learned ordering is not available for this run.");
  } else if (!research) {
    priorNotes.push("Prior artifact loaded but no research index; learned ordering cannot match models to evidence.");
  }

  return {
    context,
    taskType: features.taskType,
    category,
    planNotes: summarizeComparison(plan).lines,
    baselinePicks: baselinePicks as Record<BaselineKind, string | null>,
    priorAvailable,
    priorNotes,
    metricsNote: priorNotes.length ? "learned_metrics_not_run" : "learned_metrics_available",
  };
}

const BASELINES: BaselineKind[] = ["random", "always-large", "always-small", "rules"];

function bestBaselinePick(
  kind: BaselineKind,
  catalog: CatalogIndex,
  policy: PolicyConfig,
  features: ClassifierFeatures,
): string | null {
  const models = catalog.listModels() as readonly CatalogModel[];
  const candidates = models
    .map((model): { id: string; tier: Tier; pricePerMTok: number } | null => {
      const endpoints = catalog.getEndpoints(model.id) as readonly CatalogEndpoint[];
      if (endpoints.length === 0) return null;
      const price = endpoints.reduce((acc, endpoint) => Math.min(acc, blendedPico(endpoint)), Number.POSITIVE_INFINITY);
      return {
        id: model.id,
        tier: (model.sizeClass ?? "medium") as Tier,
        pricePerMTok: Number.isFinite(price) ? price : Number.POSITIVE_INFINITY,
      };
    })
    .filter((candidate): candidate is { id: string; tier: Tier; pricePerMTok: number } => candidate !== null);

  if (candidates.length === 0) return null;
  return baselinePick(kind, candidates, { features, policy, seed: 20260101 });
}

function configuredSet(catalog: { listProviders(): Array<{ id: string; kind: string }> }): Set<string> {
  const out = new Set<string>();
  for (const provider of catalog.listProviders()) {
    if (provider.kind !== "local") continue;
    out.add(provider.id);
  }
  return out;
}
