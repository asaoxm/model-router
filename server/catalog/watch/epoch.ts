/**
 * Reads the Epoch Capabilities Index (Epoch AI, CC BY 4.0) from the files in https://epoch.ai/data/benchmark_data.zip.
 * Used by the trainer (training/towers) and by the daily check, so both read it in the same way.
 */
import { abilityKey, familyKey, type AbilityFacts, type AbilityTable } from "../../router/value/ability";
import type { ModelsDevModel, Payload } from "../build";

export interface IndexedModel { name: string; organization: string; index: number; versions: string[]; facts: AbilityFacts }

export function parseCsv(text: string): Record<string, string>[] {
  const rows = text.replace(/^\uFEFF/, "").split(/\r?\n(?=(?:[^"]*"[^"]*")*[^"]*$)/).filter(Boolean)
    .map((line) => [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map((cell) => (cell[1] ?? cell[2] ?? "").replaceAll('""', '"')));
  const [header = [], ...body] = rows;
  return body.map((row) => Object.fromEntries(header.map((column, at) => [column, row[at] ?? ""])));
}

export function epochModels(metadataCsv: string, scoresCsv: string, payload: Payload): IndexedModel[] {
  const versions = new Map<string, string[]>();
  for (const row of parseCsv(metadataCsv)) {
    if (!row.model_version || !row.model_group) continue;
    // `_high`, `_32K` and similar are effort settings of the same model.
    const version = row.model_version.replace(/_(?:none|minimal|low|medium|high|xhigh|max|unknown|\d+K)$/i, "");
    versions.set(row.model_group, [...new Set([...(versions.get(row.model_group) ?? []), version])]);
  }
  const listings = new Map<string, ModelsDevModel[]>();
  for (const provider of Object.values(payload)) {
    for (const [id, model] of Object.entries(provider.models ?? {})) {
      const key = abilityKey(id);
      listings.set(key, [...(listings.get(key) ?? []), model]);
    }
  }
  return parseCsv(scoresCsv).map((row) => {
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
export function familyDates(payload: Payload): Record<string, string> {
  const dates = new Map<string, string>();
  for (const provider of Object.values(payload)) {
    for (const [id, model] of Object.entries(provider.models ?? {})) {
      const key = familyKey(id);
      const month = /^\d{4}-\d{2}/.exec(model.release_date ?? "")?.[0];
      if (key && month && month < (dates.get(key) ?? "9999")) dates.set(key, month);
    }
  }
  return Object.fromEntries([...dates].sort(([a], [b]) => a < b ? -1 : 1));
}

/** Release month of every listed model by `abilityKey`; the earliest listing wins. */
export function releaseDates(payload: Payload): Record<string, string> {
  const dates = new Map<string, string>();
  for (const provider of Object.values(payload)) {
    for (const [id, model] of Object.entries(provider.models ?? {})) {
      const month = /^\d{4}-\d{2}/.exec(model.release_date ?? "")?.[0];
      if (month && month < (dates.get(abilityKey(id)) ?? "9999")) dates.set(abilityKey(id), month);
    }
  }
  return Object.fromEntries([...dates].sort(([a], [b]) => a < b ? -1 : 1));
}

export type ScoreTables = Pick<AbilityTable, "index" | "families" | "released">;

/** More than any score moved in the week of 24 to 30 December 2026 (1.8 points). */
const MAX_MOVE = 10;

/**
 * The scores to use from now on. The trained weights expect the scale they were trained on, so a list that lost
 * many models or moved as a whole is refused, and one score that jumps keeps its old value.
 */
export function updateScores(old: ScoreTables, fresh: ScoreTables): { tables: ScoreTables; kept: string[] } {
  const known = Object.keys(old.index);
  const common = known.filter((key) => fresh.index[key] !== undefined);
  const moves = common.map((key) => fresh.index[key]! - old.index[key]!).sort((a, b) => a - b);
  if (common.length < known.length * 0.9 || Math.abs(moves[Math.floor(moves.length / 2)] ?? 0) > 2) throw new Error("Epoch's scores changed as a whole. The old ones stay in use.");
  if (Object.values(fresh.index).some((index) => !Number.isFinite(index) || index < 0 || index > 400)) throw new Error("Epoch's list holds a score that cannot be right.");
  const kept = common.filter((key) => Math.abs(fresh.index[key]! - old.index[key]!) > MAX_MOVE);
  return {
    tables: { index: { ...fresh.index, ...Object.fromEntries(kept.map((key) => [key, old.index[key]!])) }, families: { ...fresh.families, ...old.families }, released: { ...fresh.released, ...old.released } },
    kept,
  };
}
