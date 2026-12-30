/**
 * Added after the first result of Study 2, when a literature search showed that release date alone is the known baseline.
 * Not part of the fixed rules, so everything here is exploratory.
 *
 *   npx tsx training/towers/place-study-extra.ts <folder with epoch.zip and modelsdev.json>
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readEpochArchive } from "../../server/catalog/local/zip";
import { epochModels } from "../../server/catalog/watch/epoch";
import { parseModelsDev } from "../../server/catalog/watch/sources";
import { abilityInputs } from "../../server/router/value/ability";
import { groupFlip, groupInterval, knownOn, lookBack, makerOfRow, mean, months } from "./place-study";
import { ridgeFit } from "./unseen-router";

const folder = process.argv[2];
if (!folder) throw new Error("Usage: npx tsx training/towers/place-study-extra.ts <folder>");
const archive = readEpochArchive(readFileSync(join(folder, "epoch.zip")));
const models = epochModels(archive.metadata, archive.scores, parseModelsDev(JSON.parse(readFileSync(join(folder, "modelsdev.json"), "utf8"))));

// Places in `abilityInputs`: 1 date, 2-3 price, 4-5 size, 6 reasoning.
const SETS = { "date only": [0, 1], "price only": [0, 2, 3], "date and price": [0, 1, 2, 3], "all but date": [0, 2, 3, 4, 5, 6], "all but price": [0, 1, 4, 5, 6], "all but size": [0, 1, 2, 3, 6], "all but reasoning": [0, 1, 2, 3, 4, 5], "all (the study's estimate)": [0, 1, 2, 3, 4, 5, 6] };
const missesOf = (columns: readonly number[]) => months().flatMap((month) => {
  const inputs = (facts: Parameters<typeof abilityInputs>[0]) => { const all = abilityInputs(facts); return all && columns.map((at) => all[at]!); };
  const rows = knownOn(models, `${month}-01`).filter(({ facts }) => facts.released! >= "2024-06").flatMap((model) => { const x = inputs(model.facts); return x ? [{ x, y: model.index }] : []; });
  const weights = ridgeFit(rows.map(({ x }) => x), rows.map(({ y }) => y), 1);
  return models.filter(({ facts }) => facts.released!.startsWith(month)).flatMap((model) => {
    const x = inputs(model.facts);
    return x ? [{ group: makerOfRow(model), value: Math.abs(x.reduce((sum, value, at) => sum + value * weights[at]!, 0) - model.index) }] : [];
  });
});

const full = missesOf(SETS["all (the study's estimate)"]);
const study = lookBack(models).placed;
if (study.some((row, at) => Math.abs(Math.abs(row.ours - row.actual) - full[at]!.value) > 1e-9)) throw new Error("The full set must repeat the study's own guesses.");
for (const [name, columns] of Object.entries(SETS)) {
  const misses = missesOf(columns);
  const gap = full.map((row, at) => ({ group: row.group, value: row.value - misses[at]!.value }));
  console.log(name.padEnd(28), "miss", mean(misses.map(({ value }) => value)).toFixed(2), "| estimate minus this", mean(gap.map(({ value }) => value)).toFixed(2), groupInterval(gap).map((value) => value.toFixed(2)).join(" to "), "p", groupFlip(gap).toFixed(4));
}
