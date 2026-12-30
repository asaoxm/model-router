/** Learns to estimate the Epoch Capabilities Index from catalog facts. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Payload } from "../../server/catalog/build";
import { epochModels, familyDates as datesOfFamilies, releaseDates as datesOfReleases, type IndexedModel } from "../../server/catalog/watch/epoch";
import { abilityInputs } from "../../server/router/value/ability";
import { ridgeFit } from "./unseen-router";

export { indexTable, type IndexedModel } from "../../server/catalog/watch/epoch";

const MODELS_DEV = "catalog/research/raw/modelsdev.json";
const payload = (path: string) => JSON.parse(readFileSync(path, "utf8")) as Payload;

export function readEpochIndex(folder: string, modelsDevPath = MODELS_DEV): IndexedModel[] {
  const read = (...path: string[]) => readFileSync(join(folder, ...path), "utf8");
  return epochModels(read("model_metadata.csv"), read("epoch_capabilities_index", "eci_scores.csv"), payload(modelsDevPath));
}

export const familyDates = (modelsDevPath = MODELS_DEV) => datesOfFamilies(payload(modelsDevPath));
export const releaseDates = (modelsDevPath = MODELS_DEV) => datesOfReleases(payload(modelsDevPath));

/** Estimates the index from facts, on releases since mid-2024 because older ones follow another trend. */
export function fitIndexGuess(models: readonly IndexedModel[], hiddenOrganization?: RegExp): number[] {
  const rows = models.filter((model) => model.facts.released! >= "2024-06" && !hiddenOrganization?.test(model.organization))
    .flatMap((model) => { const inputs = abilityInputs(model.facts); return inputs ? [{ inputs, index: model.index }] : []; });
  return ridgeFit(rows.map((row) => row.inputs), rows.map((row) => row.index), 1);
}

/** Root mean square error of the estimate on makers it was not fitted on, since 2025. */
export function estimateError(models: readonly IndexedModel[]): number {
  const errors = models.flatMap((model) => {
    const inputs = model.facts.released! >= "2025-01" ? abilityInputs(model.facts) : null;
    if (!inputs) return [];
    const weights = fitIndexGuess(models, new RegExp(`^${model.organization.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`));
    return [inputs.reduce((sum, value, at) => sum + value * weights[at]!, 0) - model.index];
  });
  return Math.sqrt(errors.reduce((sum, error) => sum + error * error, 0) / errors.length);
}
