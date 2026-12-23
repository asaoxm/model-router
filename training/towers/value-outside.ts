/**
 * Outside check of the shipped value artifact, through the gateway's own code. Neither the
 * models nor the prompts below were in its training panel.
 *
 *   npx tsx training/towers/value-outside.ts <AutoBench folder>
 *
 * 1. AutoBench router benchmark (CC BY 4.0): 252 open questions, 20 cloud models of 2025-26,
 *    judge scores from 1 to 5 and the billed cost.
 * 2. The local 528-prompt test set: eight Ollama builds, all free to run.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pairedBootstrapCI } from "../../server/bench/stats/bootstrap";
import { loadCatalogIndex } from "../../server/catalog/load";
import type { SizeClass } from "../../server/catalog/schema";
import { assessRequest } from "../../server/router/assess";
import { classify } from "../../server/router/classify";
import { rankSmartCandidates } from "../../server/router/smart";
import type { Candidate, RouteContext } from "../../server/router/stages";
import { defaultPolicy } from "../../server/router/policy";
import type { UtilityPreset } from "../../server/router/utility";
import { ANSWER_VALUE_USD, createValueRouter, parseValueArtifact } from "../../server/router/value/rank";
import { TEST_SET_DIRECTORY } from "./test-set-data";

const folder = process.argv[2];
if (!folder) throw new Error("Usage: npx tsx training/towers/value-outside.ts <AutoBench folder>");
const router = createValueRouter(parseValueArtifact(readFileSync("catalog/research/router-value.v1.json", "utf8")));
const catalog = loadCatalogIndex(readFileSync("catalog/snapshot.json", "utf8"), readFileSync("catalog/research/routing-catalog.json", "utf8"));
const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const SEED = 20261222;

interface Entry { id: string; reasoning: boolean; inputPerMTok: number; outputPerMTok: number; released?: string; sizeClass?: SizeClass; local: boolean }
interface Trial { text: string; quality: number[]; costUsd: number[] }

function ranks(values: readonly number[]): number[] {
  return values.map((value) => values.filter((other) => other < value).length + (values.filter((other) => other === value).length - 1) / 2);
}
function correlation(a: readonly number[], b: readonly number[]): number {
  const [x, y] = [a.map((v) => v - mean(a)), b.map((v) => v - mean(b))];
  return mean(x.map((v, i) => v * y[i]!)) / Math.sqrt(mean(x.map((v) => v * v)) * mean(y.map((v) => v * v)));
}

/** A catalog holding only the trial's models, each with one paid or local offer. */
function trialContext(entries: readonly Entry[], preset?: UtilityPreset): { candidates: Candidate[]; ctx: RouteContext } {
  const candidates = entries.map((entry): Candidate => ({ modelId: entry.id, endpoint: {
    id: `test:${entry.id}`, modelId: entry.id, providerId: "test", upstreamModelId: entry.id,
    pricing: { promptPico: Math.round(entry.inputPerMTok * 1e6), completionPico: Math.round(entry.outputPerMTok * 1e6) },
    contextLength: 128_000, supportedParameters: entry.reasoning ? ["reasoning"] : [], inputModalities: ["text"], status: "active",
    source: { name: "test", fetchedAt: "2026-12-22", confidence: "high" },
  } }));
  const known = new Map(entries.map((entry) => [entry.id, { id: entry.id, name: entry.id, sizeClass: entry.sizeClass, ...catalog.getModel(entry.id), ...(entry.released ? { releaseDate: entry.released } : {}) }]));
  const lookup = Object.create(catalog, {
    getModel: { value: (id: string) => known.get(id) },
    getEndpoints: { value: (id: string) => candidates.filter((candidate) => candidate.modelId === id).map(({ endpoint }) => endpoint) },
  }) as typeof catalog;
  const policy = defaultPolicy();
  return { candidates, ctx: {
    catalog: lookup, policy: { ...policy, defaults: { ...policy.defaults, utility: preset ?? "balanced" } }, configuredProviders: new Set(["test"]),
    ...(preset ? { value: router } : {}), seed: 1, now: Date.parse("2026-12-22"),
  } };
}

function smartPicks(entries: readonly Entry[], trials: readonly Trial[], preset?: UtilityPreset): number[] {
  const { candidates, ctx } = trialContext(entries, preset);
  return trials.map(({ text }) => {
    const messages = [{ role: "user", content: text }];
    const features = classify({ messages });
    const first = rankSmartCandidates(candidates, ctx, assessRequest(messages, features), features.promptTokensEst, [], false, { text }).ordered[0]!;
    return entries.findIndex((entry) => entry.id === first.modelId);
  });
}

function run(title: string, entries: readonly Entry[], trials: readonly Trial[], presets: readonly UtilityPreset[]): void {
  const M = entries.map((_, m) => m);
  const { ctx } = trialContext(entries, "balanced");
  const abilities = entries.map((entry) => router.profile(ctx.catalog, entry.id)?.ability ?? null);
  const quality = M.map((m) => mean(trials.map((trial) => trial.quality[m]!)));
  const spend = M.map((m) => mean(trials.map((trial) => trial.costUsd[m]!)));
  console.log(`\n${title}: ${trials.length} prompts, ${entries.length} models`);
  console.log(`  rank agreement of ability with results ${correlation(ranks(abilities.map((a) => a?.index ?? 0)), ranks(quality)).toFixed(2)}`);
  for (const m of [...M].sort((a, b) => quality[b]! - quality[a]!)) console.log(`    ${entries[m]!.id.padEnd(38)} ability ${abilities[m]?.index.toFixed(0) ?? "?"} ${(abilities[m]?.source ?? "unknown").padEnd(9)} quality ${(100 * quality[m]!).toFixed(1)}, $${(1000 * spend[m]!).toFixed(2)} per 1,000`);
  const before = smartPicks(entries, trials);
  for (const preset of presets) {
    const value = ANSWER_VALUE_USD[preset];
    const best = M.reduce((a, b) => value * quality[b]! - spend[b]! > value * quality[a]! - spend[a]! ? b : a);
    const base = trials.map(() => best);
    const net = (choice: readonly number[]) => trials.map((trial, t) => 100 * (trial.quality[choice[t]!]! - trial.costUsd[choice[t]!]! / value));
    const against = net(base);
    console.log(`  ${preset}, a right answer is worth $${value}`);
    for (const [name, picks] of [["best single model, known afterwards", base], ["Smart with value predictions", smartPicks(entries, trials, preset)], ["Smart before", before]] as const) {
      const gain = pairedBootstrapCI(net(picks).map((a, t) => ({ a, b: against[t]! })), { seed: SEED, resamples: 2000 })!;
      const counts = new Map<string, number>();
      for (const m of picks) counts.set(entries[m]!.id, (counts.get(entries[m]!.id) ?? 0) + 1);
      const top = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([id, n]) => `${id.split("/").at(-1)} ${n}`).join(", ");
      console.log(`    ${name.padEnd(36)} quality ${(100 * mean(picks.map((m, t) => trials[t]!.quality[m]!))).toFixed(1)}, $${(1000 * mean(picks.map((m, t) => trials[t]!.costUsd[m]!))).toFixed(2)} per 1,000, net ${gain.mean.toFixed(1)} (${gain.interval.low.toFixed(1)} to ${gain.interval.high.toFixed(1)})  [${top}]`);
    }
  }
}

function csv(path: string): Record<string, string>[] {
  const rows: string[][] = []; let row: string[] = []; let cell = ""; let quoted = false;
  const text = readFileSync(path, "utf8");
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quoted) { if (char !== '"') cell += char; else if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
    else if (char === '"') quoted = true;
    else if (char === ",") { row.push(cell); cell = ""; }
    else if (char === "\n") { row.push(cell.replace(/\r$/, "")); rows.push(row); row = []; cell = ""; }
    else cell += char;
  }
  const [header = [], ...body] = rows;
  return body.map((fields) => Object.fromEntries(header.map((name, at) => [name, fields[at] ?? ""])));
}

{
  const pool = JSON.parse(readFileSync(join(folder, "pool.json"), "utf8")) as { answer_models: string[]; openrouter_ids: string[] };
  type Listing = { release_date?: string; reasoning?: boolean; cost?: { input?: number; output?: number } };
  const listings = JSON.parse(readFileSync("catalog/research/raw/modelsdev.json", "utf8")) as Record<string, { models?: Record<string, Listing> }>;
  const entries = pool.openrouter_ids.map((id): Entry => {
    const offers = Object.values(listings).flatMap(({ models = {} }) => Object.entries(models)).filter(([key]) => key.toLowerCase().split("/").at(-1) === id.split("/")[1]);
    const priced = offers.map(([, offer]) => offer).filter((offer) => (offer.cost?.output ?? 0) > 0).sort((a, b) => a.cost!.output! - b.cost!.output!);
    const middle = priced[Math.floor(priced.length / 2)];
    if (!middle) throw new Error(`No listed price for ${id}.`);
    return { id, reasoning: offers.some(([, offer]) => offer.reasoning), inputPerMTok: middle.cost!.input ?? 0, outputPerMTok: middle.cost!.output!, released: middle.release_date!, local: false };
  });
  const cells = new Map(csv(join(folder, "matrix.csv")).map((row) => [`${row.prompt_id}|${row.model}`, row]));
  const trials = csv(join(folder, "questions.csv")).flatMap((question): Trial[] => {
    const row = pool.answer_models.map((model) => cells.get(`${question.prompt_id}|${model}`));
    if (row.some((cell) => !cell?.score || !cell.cost)) return [];
    return [{ text: question.question!, quality: row.map((cell) => (Number(cell!.score) - 1) / 4), costUsd: row.map((cell) => Number(cell!.cost)) }];
  });
  run("AutoBench 2026", entries, trials, ["cheapest", "balanced", "quality"]);
}
{
  const answers = "training/data/exports/routerlm-agreement/test/";
  const tasks = (JSON.parse(readFileSync(join(TEST_SET_DIRECTORY, "dataset.json"), "utf8")) as { tasks: { id: string; prompt: string }[] }).tasks;
  const shards = Array.from({ length: 8 }, (_, at) => {
    const read = (path: string) => JSON.parse(readFileSync(path, "utf8")) as { model: string; answers: { taskId: string; score: number }[] };
    const base = read(`${answers}answers-${at}.json`);
    return { tag: base.model, scores: new Map([...base.answers, ...read(`${answers}maths-work/answers-${at}.json`).answers].map((row) => [row.taskId, row.score])) };
  });
  const sizeClass = (tag: string): SizeClass => /350m|0\.8b|:2b/.test(tag) ? "tiny" : "small";
  run("Eight local models", shards.map(({ tag }): Entry => ({ id: tag, reasoning: false, inputPerMTok: 0, outputPerMTok: 0, sizeClass: sizeClass(tag), local: true })),
    tasks.map((task) => ({ text: task.prompt, quality: shards.map(({ scores }) => scores.get(task.id)!), costUsd: shards.map(() => 0) })), ["balanced"]);
}
