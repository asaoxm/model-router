/**
 * Reads the Epoch Capabilities Index (Epoch AI, CC BY 4.0) from the unpacked
 * https://epoch.ai/data/benchmark_data.zip and learns to estimate it from catalog facts.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { abilityInputs, abilityKey, familyKey, type AbilityFacts } from "../../server/router/value/ability";
import { ridgeFit } from "./unseen-router";

export interface IndexedModel { name: string; organization: string; index: number; versions: string[]; facts: AbilityFacts }

function csv(path: string): Record<string, string>[] {
  const rows = readFileSync(path, "utf8").replace(/^\uFEFF/, "").split(/\r?\n(?=(?:[^"]*"[^"]*")*[^"]*$)/).filter(Boolean)
    .map((line) => [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map((cell) => (cell[1] ?? cell[2] ?? "").replaceAll('""', '"')));
  const [header = [], ...body] = rows;
  return body.map((row) => Object.fromEntries(header.map((column, at) => [column, row[at] ?? ""])));
}

interface Listing { release_date?: string; reasoning?: boolean; cost?: { output?: number } }

export function readEpochIndex(folder: string, modelsDevPath = "catalog/research/raw/modelsdev.json"): IndexedModel[] {
  const versions = new Map<string, string[]>();
  for (const row of csv(join(folder, "model_metadata.csv"))) {
    if (!row.model_version || !row.model_group) continue;
    // `_high`, `_32K` and similar are effort settings of the same model.
    const version = row.model_version.replace(/_(?:none|minimal|low|medium|high|xhigh|max|unknown|\d+K)$/i, "");
    versions.set(row.model_group, [...new Set([...(versions.get(row.model_group) ?? []), version])]);
  }
  const listings = new Map<string, Listing[]>();
  for (const provider of Object.values(JSON.parse(readFileSync(modelsDevPath, "utf8")) as Record<string, { models?: Record<string, Listing> }>)) {
    for (const [id, model] of Object.entries(provider.models ?? {})) {
      const key = abilityKey(id);
      listings.set(key, [...(listings.get(key) ?? []), model]);
    }
  }
  return csv(join(folder, "epoch_capabilities_index", "eci_scores.csv")).map((row) => {
    const name = row.Model!;
    const names = [name.replace(/ \(.*\)$/, ""), ...(versions.get(name) ?? [])];
    const offers = [...new Set(names.map(abilityKey))].flatMap((key) => listings.get(key) ?? []);
    const prices = offers.map((offer) => offer.cost?.output ?? 0).filter((price) => price > 0).sort((a, b) => a - b);
    return {
      name, organization: row.Organization || name, index: Number(row.eci), versions: versions.get(name) ?? [],
      facts: {
        names, released: row.date!, reasoning: offers.filter((offer) => offer.reasoning).length * 2 > offers.length,
        ...(prices.length ? { outputPerMTok: prices[Math.floor(prices.length / 2)]! } : {}),
      },
    };
  });
}

/** Undated display names are used only when a single release carries them. */
export function indexTable(models: readonly IndexedModel[]): Record<string, number> {
  const table = new Map<string, number>();
  const shared = new Map<string, number>();
  for (const { name } of models) { const key = abilityKey(name.replace(/ \(.*\)$/, "")); shared.set(key, (shared.get(key) ?? 0) + 1); }
  for (const model of models) {
    const plain = abilityKey(model.name.replace(/ \(.*\)$/, ""));
    if (shared.get(plain) === 1 || !/\(/.test(model.name)) table.set(plain, model.index);
  }
  // Exact API ids win over display names. `gpt-5-chat` is filed under GPT-5 but is a different model.
  for (const model of models) for (const version of model.versions) if (!/gpt-5-chat/.test(version)) table.set(abilityKey(version), model.index);
  return Object.fromEntries([...table].sort(([a], [b]) => a < b ? -1 : 1));
}

/** First release month of every family whose members are named by size. */
export function familyDates(modelsDevPath = "catalog/research/raw/modelsdev.json"): Record<string, string> {
  const dates = new Map<string, string>();
  for (const provider of Object.values(JSON.parse(readFileSync(modelsDevPath, "utf8")) as Record<string, { models?: Record<string, Listing> }>)) {
    for (const [id, model] of Object.entries(provider.models ?? {})) {
      const key = familyKey(id);
      const month = /^\d{4}-\d{2}/.exec(model.release_date ?? "")?.[0];
      if (key && month && month < (dates.get(key) ?? "9999")) dates.set(key, month);
    }
  }
  return Object.fromEntries([...dates].sort(([a], [b]) => a < b ? -1 : 1));
}

/** Release month of every listed model by `abilityKey`; the earliest listing wins. */
export function releaseDates(modelsDevPath = "catalog/research/raw/modelsdev.json"): Record<string, string> {
  const dates = new Map<string, string>();
  for (const provider of Object.values(JSON.parse(readFileSync(modelsDevPath, "utf8")) as Record<string, { models?: Record<string, Listing> }>)) {
    for (const [id, model] of Object.entries(provider.models ?? {})) {
      const month = /^\d{4}-\d{2}/.exec(model.release_date ?? "")?.[0];
      if (month && month < (dates.get(abilityKey(id)) ?? "9999")) dates.set(abilityKey(id), month);
    }
  }
  return Object.fromEntries([...dates].sort(([a], [b]) => a < b ? -1 : 1));
}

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
