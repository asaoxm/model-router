/**
 * Runs the part of Study 2 that looks back (docs/study-2-plan.md):
 *
 *   npx tsx training/towers/place-study-run.ts <folder with epoch.zip and modelsdev.json> [output.json]
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readEpochArchive } from "../../server/catalog/local/zip";
import { epochModels, type IndexedModel } from "../../server/catalog/watch/epoch";
import { parseModelsDev } from "../../server/catalog/watch/sources";
import { PRICE_LIMITS, WAYS, groupFlip, groupInterval, holm, lookBack, mean, picks, type Placed } from "./place-study";

const HASHES = { "epoch.zip": "2776e8a995d4a38de4d2023bbad3b456f2370a3d902818870572ff15da2152f5", "modelsdev.json": "07979a772ec92cb72f67a04e88312cb5db60751e8e7f67e9a7f54139c664035c" };
const [folder, output] = process.argv.slice(2);
if (!folder) throw new Error("Usage: npx tsx training/towers/place-study-run.ts <folder> [output.json]");
const read = (name: keyof typeof HASHES) => {
  const bytes = readFileSync(join(folder, name));
  if (createHash("sha256").update(bytes).digest("hex") !== HASHES[name]) throw new Error(`${name} is not the file named in the plan.`);
  return bytes;
};
const archive = readEpochArchive(read("epoch.zip"));
const load = (listing: Buffer): IndexedModel[] => epochModels(archive.metadata, archive.scores, parseModelsDev(JSON.parse(listing.toString("utf8"))));
const models = load(read("modelsdev.json"));

const GUESSES = ["ours", "priceGroup", "previous", "average"] as const;
type Guess = (typeof GUESSES)[number];
const miss = (row: Placed, by: Guess) => Math.abs(row.actual - row[by]);
const against = (rows: readonly Placed[], other: Guess) => rows.map((row) => ({ group: row.maker, value: miss(row, "ours") - miss(row, other) }));
const two = (value: number) => Number(value.toFixed(2));
const range = (rows: { group: string; value: number }[]) => groupInterval(rows).map(two);

const { placed, unplaced } = lookBack(models);
const chosen = picks(models);
const waiting = chosen.map(({ month, loss }) => ({ group: month, value: loss.app - loss.wait }));
const p = [groupFlip(against(placed, "priceGroup")), groupFlip(against(placed, "previous")), groupFlip(waiting)];
const corrected = holm(p);

const errors = (rows: readonly Placed[]) => ({ n: rows.length, ...Object.fromEntries(GUESSES.map((by) => [by, rows.length ? two(mean(rows.map((row) => miss(row, by)))) : null])), inRange: rows.length ? two(mean(rows.map(({ inRange }) => Number(inRange)))) : null });
const october = lookBack(load(readFileSync("catalog/research/raw/modelsdev.json"))).placed.filter(({ month }) => month <= "2026-10");
const octoberNames = new Set(october.map(({ name }) => name));

const result = {
  placed: placed.length, makers: new Set(placed.map(({ maker }) => maker)).size, unplaced,
  error: Object.fromEntries(GUESSES.map((by) => [by, { mean: two(mean(placed.map((row) => miss(row, by)))), interval: range(placed.map((row) => ({ group: row.maker, value: miss(row, by) }))) }])),
  bias: { mean: two(mean(placed.map((row) => row.ours - row.actual))), interval: range(placed.map((row) => ({ group: row.maker, value: row.ours - row.actual }))) },
  range80: { share: two(mean(placed.map(({ inRange }) => Number(inRange)))), interval: range(placed.map((row) => ({ group: row.maker, value: Number(row.inRange) }))) },
  mainTests: [["ours minus price group", against(placed, "priceGroup")], ["ours minus previous model", against(placed, "previous")], ["app minus wait (loss)", waiting]].map(([name, rows], at) => ({
    name, difference: two(mean((rows as { value: number }[]).map(({ value }) => value))), interval: range(rows as { group: string; value: number }[]), p: p[at], corrected: corrected[at],
  })),
  loss: Object.fromEntries([...PRICE_LIMITS, "all" as const].map((limit) => {
    const rows = chosen.filter((row) => limit === "all" || row.limit === limit);
    return [String(limit), { n: rows.length, ...Object.fromEntries(WAYS.map((way) => [way, two(mean(rows.map(({ loss }) => loss[way])))])) }];
  })),
  exploratory: {
    quarters: Object.fromEntries(["2025-07", "2025-10", "2026-01", "2026-04", "2026-07", "2026-10"].map((from, at, all) => [from, errors(placed.filter(({ month }) => month >= from && month < (all[at + 1] ?? "9")))])),
    octoberPrices: errors(october), sameModelsTodaysPrices: errors(placed.filter(({ name }) => octoberNames.has(name))),
    newMaker: errors(placed.filter(({ newMaker }) => newMaker)), knownMaker: errors(placed.filter(({ newMaker }) => !newMaker)),
    sized: errors(placed.filter(({ sized }) => sized)), notSized: errors(placed.filter(({ sized }) => !sized)),
  },
  worst: [...placed].sort((a, b) => miss(b, "ours") - miss(a, "ours")).slice(0, 10).map(({ name, month, actual, ours }) => ({ name, month, actual, ours: two(ours) })),
};
console.log(JSON.stringify(result, null, 1));
if (output) writeFileSync(output, `${JSON.stringify({ ...result, rows: placed, picks: chosen.map((row) => ({ ...row, limit: String(row.limit) })) })}\n`);
