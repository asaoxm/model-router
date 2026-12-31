/**
 * Replays the daily check for new models on saved lists: hides every model released in the last 30 days, runs the
 * check, and counts what it finds. Needs no internet, no key and no model call.
 *
 *   npx tsx scripts/check-new-models.ts <folder with modelsdev.json and epoch.zip> [sample file]
 *
 * The sample file gets 100 joins (one offer to one model) to check by hand.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildSnapshot } from "../server/catalog/build";
import { readEpochArchive } from "../server/catalog/local/zip";
import { loadCatalogIndex } from "../server/catalog/load";
import type { CatalogSnapshot } from "../server/catalog/schema";
import { SOURCES, parseModelsDev } from "../server/catalog/watch/sources";
import { usualSuggestions } from "../server/catalog/watch/suggestions";
import { memoryWatchStore } from "../server/catalog/watch/memory";
import { CatalogWatch } from "../server/catalog/watch/watcher";
import { createRng } from "../server/core/rng";
import { isModifiedCopy, modelGroup } from "../server/router/model-identity";
import { defaultPolicy } from "../server/router/policy";
import { createValueRouter, isSpecialPurpose, parseValueArtifact } from "../server/router/value/rank";

const [folder, sampleFile] = process.argv.slice(2);
if (!folder) throw new Error("Usage: npx tsx scripts/check-new-models.ts <folder> [sample file]");
const files: Record<string, string> = { [SOURCES.modelsDev.url]: "modelsdev.json", [SOURCES.epoch.url]: "epoch.zip" };
const saved = (name: string) => readFileSync(join(folder, name));
const text = (name: string) => JSON.parse(saved(name).toString("utf8")) as unknown;
const DAY = 86_400_000;

const payload = parseModelsDev(text("modelsdev.json"));
/** The day after the newest release on the list. Announced dates in the future do not count. */
const dates = Object.values(payload).flatMap(({ models }) => Object.values(models ?? {}).map(({ release_date }) => Date.parse(release_date ?? ""))).filter((date) => date <= Date.now());
const now = dates.reduce((a, b) => Math.max(a, b), 0) + DAY;
const { snapshot: all } = buildSnapshot(payload, new Date(now).toISOString());
const cut = new Date(now - 30 * DAY).toISOString().slice(0, 10);
const hidden = new Set(all.models.filter(({ releaseDate }) => releaseDate !== undefined && releaseDate >= cut).map(({ id }) => id));
const endpoints = all.endpoints.filter(({ modelId }) => !hidden.has(modelId));
const models = all.models.filter(({ id }) => !hidden.has(id));
const before: CatalogSnapshot = { ...all, version: "replay", generatedAt: now - 30 * DAY, models, endpoints, counts: { ...all.counts, models: models.length, endpoints: endpoints.length } };

const artifact = parseValueArtifact(readFileSync("catalog/research/router-value.v1.json", "utf8"));
const overlay = readFileSync("catalog/research/routing-catalog.json", "utf8");
const store = memoryWatchStore();
const clock = { now: () => now };
let running: Parameters<ConstructorParameters<typeof CatalogWatch>[0]["use"]>[0] | null = null;
const prepare = (snapshot: CatalogSnapshot) => ({ catalog: loadCatalogIndex(JSON.stringify(snapshot), overlay), value: createValueRouter(artifact) });
const watch = new CatalogWatch({
  clock, store, readEpochArchive, prepare, configured: () => new Set(), hasSecret: () => false, shippedScores: artifact.ability, log: console.log,
  download: async (url) => { const name = files[url]; if (!name) throw new Error("Not saved."); return saved(name); },
  current: () => running, use: (next) => { running = next; },
  suggestions: ({ catalog, value }) => usualSuggestions({ catalog, value, policy: defaultPolicy(), configuredProviders: new Set() }, clock),
}, before);
await watch.check();

const live = (await store.loadCatalog("live"))!;
const found = new Set(live.models.map(({ id }) => id));
const { news } = await store.loadState();
const announced = new Set(news.map(({ group }) => group));
const known = new Set(models.map(({ id }) => modelGroup(id)));
const quiet = new Map<string, string[]>();
const explain = (id: string) => isModifiedCopy(id) ? "changed copy" : isSpecialPurpose(id) ? "special purpose" : /^~|-latest/.test(id) ? "moving name" : known.has(modelGroup(id)) ? "new id of a known model" : !all.models.find((model) => model.id === id)!.modalities.output.includes("text") ? "no text output" : "OTHER";
for (const id of hidden) if (![modelGroup(id), `${modelGroup(id)}-preview`].some((group) => announced.has(group))) quiet.set(explain(id), [...(quiet.get(explain(id)) ?? []), id]);
console.log(`hidden since ${cut}: ${hidden.size} ids. In the catalog again: ${[...hidden].filter((id) => found.has(id)).length}. Announced as new: ${news.length} models.`);
for (const [why, ids] of quiet) console.log(`not announced, ${why} (${ids.length}): ${ids.join(", ")}`);
console.log(news.map(({ modelId, suggestedFor }) => modelId + (suggestedFor.length ? ` (now suggested for ${suggestedFor.join(", ")})` : "")).join("\n"));

if (sampleFile) {
  const random = createRng(20261230);
  const joins = live.endpoints.filter(({ modelId, upstreamModelId }) => hidden.has(modelId) && upstreamModelId.toLowerCase() !== modelId.toLowerCase());
  const order = joins.map((entry) => [random.next(), entry] as const).sort((a, b) => a[0] - b[0]).slice(0, 100);
  writeFileSync(sampleFile, order.map(([, { id, modelId }]) => `${id}\t${modelId}\n`).join(""));
  console.log(`${joins.length} joins under another name; ${order.length} written to ${sampleFile}`);
}
