/** Study 2: guessing a model's score on its release day. The rules are in docs/study-2-plan.md. Pure functions only. */
import type { IndexedModel } from "../../server/catalog/watch/epoch";
import { createRng } from "../../server/core/rng";
import { abilityInputs } from "../../server/router/value/ability";
import { estimateError, fitIndexGuess } from "./epoch-index";

export const FIRST_MONTH = "2025-07";
export const LAST_MONTH = "2026-12";
export const PRICE_LIMITS = [Infinity, 15, 5, 1] as const;
export const WAIT_DAYS = 30;
const RANGE = 1.2816;
const DAY = 86_400_000;

export const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
export const median = (values: readonly number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
const day = (date: string) => Date.parse(`${date.slice(0, 10)}T00:00:00Z`);
const iso = (time: number) => new Date(time).toISOString().slice(0, 10);
export const makerOfRow = (model: IndexedModel) => model.organization.split(",")[0]!.trim();
const released = (model: IndexedModel) => model.facts.released!;

export function months(first = FIRST_MONTH, last = LAST_MONTH): string[] {
  const all: string[] = [];
  for (let [year, month] = first.split("-").map(Number) as [number, number]; `${year}-${String(month).padStart(2, "0")}` <= last; month === 12 ? (year += 1, month = 1) : month += 1) all.push(`${year}-${String(month).padStart(2, "0")}`);
  return all;
}

/** Models whose score counts as known on `date`. */
export const knownOn = (models: readonly IndexedModel[], date: string) => models.filter((model) => day(released(model)) + WAIT_DAYS * DAY <= day(date));
const yearBefore = (models: readonly IndexedModel[], date: string) => models.filter((model) => day(released(model)) >= day(date) - 365 * DAY);

/** `Claude Opus 5.6` and `Claude Opus 5.5 (high)` share `claude opus`. */
export const familyName = (name: string) => name.toLowerCase().replace(/\(.*?\)/g, " ").split(/[\s_-]+/).map((part) => part.replace(/v?\d[\d.]*b?/g, "")).filter(Boolean).join(" ");

export function priceGroup(target: IndexedModel, past: readonly IndexedModel[]): number {
  const price = target.facts.outputPerMTok;
  if (!price) return mean(past.map(({ index }) => index));
  const near = past.filter(({ facts }) => facts.outputPerMTok).sort((a, b) => Math.abs(Math.log(a.facts.outputPerMTok! / price)) - Math.abs(Math.log(b.facts.outputPerMTok! / price)));
  return mean(near.slice(0, 10).map(({ index }) => index));
}

export function previousModel(target: IndexedModel, known: readonly IndexedModel[], past: readonly IndexedModel[]): number {
  const newest = (models: readonly IndexedModel[]) => [...models].sort((a, b) => released(b).localeCompare(released(a)) || a.name.localeCompare(b.name))[0]?.index;
  const same = known.filter((model) => makerOfRow(model) === makerOfRow(target));
  return newest(same.filter((model) => familyName(model.name) === familyName(target.name))) ?? newest(same) ?? priceGroup(target, past);
}

export interface Fit { weights: number[]; sd: number; cap: number; known: IndexedModel[]; past: IndexedModel[] }
export function fitOn(models: readonly IndexedModel[], date: string): Fit {
  const known = knownOn(models, date);
  const past = yearBefore(known, date);
  return { weights: fitIndexGuess(known), sd: estimateError(known), cap: median(past.map(({ index }) => index)), known, past };
}
export const guess = (model: IndexedModel, fit: Fit) => abilityInputs(model.facts)!.reduce((sum, value, at) => sum + value * fit.weights[at]!, 0);

export interface Placed { name: string; maker: string; month: string; actual: number; ours: number; sd: number; inRange: boolean; priceGroup: number; previous: number; average: number; newMaker: boolean; sized: boolean }

export function lookBack(models: readonly IndexedModel[]): { placed: Placed[]; unplaced: string[] } {
  const placed: Placed[] = [];
  const unplaced: string[] = [];
  for (const month of months()) {
    const fit = fitOn(models, `${month}-01`);
    for (const model of models.filter((entry) => released(entry).startsWith(month))) {
      if (!abilityInputs(model.facts)) { unplaced.push(model.name); continue; }
      const ours = guess(model, fit);
      placed.push({
        name: model.name, maker: makerOfRow(model), month, actual: model.index, ours, sd: fit.sd, inRange: Math.abs(model.index - ours) <= RANGE * fit.sd,
        priceGroup: priceGroup(model, fit.past), previous: previousModel(model, fit.known, fit.past), average: mean(fit.past.map(({ index }) => index)),
        newMaker: !fit.known.some((entry) => makerOfRow(entry) === makerOfRow(model)), sized: abilityInputs(model.facts)![5] === 1,
      });
    }
  }
  return { placed, unplaced };
}

export const WAYS = ["app", "wait", "plain", "newest", "dearest"] as const;
export type Way = (typeof WAYS)[number];
export interface Pick { month: string; limit: number; loss: Record<Way, number>; name: Record<Way, string> }

export function picks(models: readonly IndexedModel[]): Pick[] {
  return months().flatMap((month) => {
    const [year, number] = month.split("-").map(Number) as [number, number];
    const end = iso(Date.UTC(year, number, 0));
    // The estimate in use at the end of a month was fitted at its start, as in `lookBack`.
    const fit = fitOn(models, `${month}-01`);
    const known = new Set(knownOn(models, end));
    const open = yearBefore(models.filter((model) => released(model) <= end && abilityInputs(model.facts)), end);
    return PRICE_LIMITS.flatMap((limit): Pick[] => {
      const choice = open.filter(({ facts }) => limit === Infinity || (facts.outputPerMTok !== undefined && facts.outputPerMTok <= limit));
      if (!choice.some((model) => known.has(model))) return [];
      const best = Math.max(...choice.map(({ index }) => index));
      const top = (from: readonly IndexedModel[], value: (model: IndexedModel) => number) =>
        [...from].sort((a, b) => value(b) - value(a) || released(b).localeCompare(released(a)) || a.name.localeCompare(b.name))[0]!;
      const chosen: Record<Way, IndexedModel> = {
        app: top(choice, (model) => known.has(model) ? model.index : Math.min(fit.cap, guess(model, fit) - fit.sd)),
        wait: top(choice.filter((model) => known.has(model)), ({ index }) => index),
        plain: top(choice, (model) => known.has(model) ? model.index : guess(model, fit)),
        newest: top(choice, (model) => day(released(model))),
        dearest: top(choice, ({ facts }) => facts.outputPerMTok ?? 0),
      };
      const each = <T>(value: (model: IndexedModel) => T) => Object.fromEntries(WAYS.map((way) => [way, value(chosen[way])])) as Record<Way, T>;
      return [{ month, limit, loss: each(({ index }) => best - index), name: each(({ name }) => name) }];
    });
  });
}

interface Grouped { group: string; value: number }
function sums(rows: readonly Grouped[]): { sum: number; count: number }[] {
  const groups = new Map<string, { sum: number; count: number }>();
  for (const { group, value } of rows) { const entry = groups.get(group) ?? { sum: 0, count: 0 }; entry.sum += value; entry.count += 1; groups.set(group, entry); }
  return [...groups.values()];
}

/** 95% interval of the mean, drawing whole groups. */
export function groupInterval(rows: readonly Grouped[], draws = 10_000, seed = 20261230): [number, number] {
  const groups = sums(rows);
  const rng = createRng(seed);
  const means = Array.from({ length: draws }, () => {
    let sum = 0, count = 0;
    for (let at = 0; at < groups.length; at++) { const drawn = groups[rng.int(groups.length)]!; sum += drawn.sum; count += drawn.count; }
    return sum / count;
  }).sort((a, b) => a - b);
  return [means[Math.floor(draws * 0.025)]!, means[Math.floor(draws * 0.975)]!];
}

/** Two-sided p for "the mean difference is zero", flipping the sign of whole groups. */
export function groupFlip(rows: readonly Grouped[], draws = 20_000, seed = 20261230): number {
  const groups = sums(rows).map(({ sum }) => sum).filter((sum) => sum !== 0);
  if (!groups.length) return 1;
  const seen = Math.abs(groups.reduce((sum, value) => sum + value, 0)) - 1e-9;
  const total = (flip: (at: number) => boolean) => Math.abs(groups.reduce((sum, value, at) => sum + (flip(at) ? -value : value), 0));
  if (groups.length <= 14) {
    let hits = 0;
    for (let mask = 0; mask < 2 ** groups.length; mask++) if (total((at) => Boolean(mask >> at & 1)) >= seen) hits += 1;
    return hits / 2 ** groups.length;
  }
  const rng = createRng(seed);
  let hits = 1;
  for (let draw = 0; draw < draws; draw++) if (total(() => rng.next() < 0.5) >= seen) hits += 1;
  return hits / (draws + 1);
}

export function holm(values: readonly number[]): number[] {
  const order = values.map((value, at) => ({ value, at })).sort((a, b) => a.value - b.value);
  const adjusted = new Array<number>(values.length);
  let floor = 0;
  order.forEach(({ value, at }, rank) => { floor = Math.max(floor, Math.min(1, value * (values.length - rank))); adjusted[at] = floor; });
  return adjusted;
}
