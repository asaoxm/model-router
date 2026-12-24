/**
 * Live check of the value router on free cloud quotas, beside the stored answers of eight local models.
 *
 *   npx tsx training/towers/value-live.ts predict   # freeze the prompts, predictions and picks first
 *   GATEWAY_ORIGIN=… GATEWAY_TOKEN=… npx tsx training/towers/value-live.ts answer   # resumable
 *   npx tsx training/towers/value-live.ts compare
 *   GATEWAY_ORIGIN=… GATEWAY_TOKEN=… npx tsx training/towers/value-live.ts calibrate   # other short prompts, to train on
 *
 * Calls go through a running gateway with the provider pinned and no fallbacks, so provider keys
 * never reach this script. Each provider stops at a hard list-price cap.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pairedBootstrapCI } from "../../server/bench/stats/bootstrap";
import type { CatalogIndex } from "../../server/catalog/index";
import { loadCatalogIndex, parseCatalogSnapshot } from "../../server/catalog/load";
import { withLocalOllama } from "../../server/catalog/ollama-local";
import { costPico, usdFromPico } from "../../server/core/money";
import { assessRequest } from "../../server/router/assess";
import { classify } from "../../server/router/classify";
import { defaultPolicy } from "../../server/router/policy";
import { rankSmartCandidates } from "../../server/router/smart";
import type { Candidate, RouteContext } from "../../server/router/stages";
import type { UtilityPreset } from "../../server/router/utility";
import { ANSWER_VALUE_USD, createValueRouter, estimateValue, parseValueArtifact, type ValueRouter } from "../../server/router/value/rank";
import { scorePublicDevelopment, type PublicDevelopmentTask } from "./public-development";
import { pilotTasks, scorePilotAnswer } from "./pilot-tasks";
import { TEST_SET_DIRECTORY } from "./test-set-data";

export const OUT = "training/data/exports/routerlm-live-check";
const LOCAL_ANSWERS = "training/data/exports/routerlm-agreement/test";
/** Short prompts that may be trained on. None of them is in the live check. */
export const CALIBRATION = join(OUT, "calibration");
const STUDY_SET = "training/data/exports/routerlm-local-study/dataset.json";
const PER_SOURCE = 20;
/** Room for thinking. Groq's free rate limit counts the whole allowance, so it starts low and asks again only if cut. */
const MAX_TOKENS = 4_096;
const FIRST_TRY: Record<string, number> = { groq: 1_024 };
const PRESETS: UtilityPreset[] = ["cheapest", "balanced", "quality"];
export const LIVE = [
  { modelId: "openai/gpt-oss-120b", providerId: "groq" },
  { modelId: "openai/gpt-oss-20b", providerId: "groq" },
  { modelId: "alibaba/qwen3.8-27b", providerId: "groq" },
  { modelId: "google/gemma-4-26b-a4b-it", providerId: "cloudflare-workers-ai" },
  { modelId: "google/gemini-3.5-flash-lite", providerId: "google" },
  { modelId: "google/gemini-3.6-flash", providerId: "google" },
];
/** List-price ceilings. Workers AI bills $0.011 per 1,000 neurons, so $0.0077 is 700 neurons. */
const CAP_USD: Record<string, number> = { groq: 0.1, "cloudflare-workers-ai": 0.0077, google: 0.6 };

type Task = Pick<PublicDevelopmentTask, "scorer"> & { id: string; source: string; prompt: string };
export interface Frozen {
  prompts: { id: string; source: string; text: string }[];
  predictions: Record<string, { chance: number; costUsd: number; ability: number; source: string }[]>;
  picks: Record<string, string[]>;
}
export interface Answer { taskId: string; text: string; score: 0 | 1; promptTokens: number; outputTokens: number; costUsd: number; finish: string | null; limit?: number }

const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const read = <T>(path: string) => JSON.parse(readFileSync(path, "utf8")) as T;
const save = (file: string, data: unknown, folder = OUT) => { mkdirSync(folder, { recursive: true }); writeFileSync(join(folder, file), JSON.stringify(data, null, 1) + "\n"); };
const keyOf = (option: { modelId: string; providerId: string }) => `${option.modelId}@${option.providerId}`;
export const shardFile = (option: { modelId: string; providerId: string }) => `answers-${keyOf(option).replace(/[^a-z0-9.]+/gi, "-")}.json`;
const tasks = new Map(read<{ tasks: Task[] }>(join(TEST_SET_DIRECTORY, "dataset.json")).tasks.map((task) => [task.id, task]));

// The same wording and answer reading as the local models' stored maths runs (agreement.ts).
const NUMBER_ONLY = "\nReply with just the final number, without units or explanation.";
const WORK_IT_OUT = "\nWork through the problem step by step. End with a final line of the form \"Answer: <number>\", giving just the number without units.";
export function promptText(task: Pick<Task, "id" | "source" | "prompt">): string {
  if (task.source !== "gsm8k") return task.prompt;
  if (!task.prompt.endsWith(NUMBER_ONLY)) throw new Error(`Unexpected GSM8K prompt ending for ${task.id}.`);
  return task.prompt.slice(0, -NUMBER_ONLY.length) + WORK_IT_OUT;
}
function finalNumber(text: string): string {
  const answers = [...text.matchAll(/answer\s*[:：]\s*[*$\\(\s]*(-?\d[\d,]*(?:\.\d+)?)/giu)].map((match) => match[1]!);
  const picked = answers.at(-1) ?? [...text.matchAll(/-?\d[\d,]*(?:\.\d+)?/gu)].map(([match]) => match).at(-1) ?? "";
  return picked.replaceAll(",", "").replace(/\.$/u, "");
}
const scoreAnswer = (task: Task, text: string) => scorePublicDevelopment(task, task.source === "gsm8k" ? finalNumber(text) : text);

function localShards() {
  type Shard = { model: string; answers: { taskId: string; score: 0 | 1 }[] };
  return Array.from({ length: 8 }, (_, at) => {
    const base = read<Shard>(`${LOCAL_ANSWERS}/answers-${at}.json`);
    const maths = read<Shard>(`${LOCAL_ANSWERS}/maths-work/answers-${at}.json`);
    return { tag: base.model, scores: new Map([...base.answers, ...maths.answers].map((row) => [row.taskId, row.score])) };
  });
}

const loadRouter = () => createValueRouter(parseValueArtifact(readFileSync("catalog/research/router-value.v1.json", "utf8")));

export function setup() {
  const shards = localShards();
  const snapshot = withLocalOllama(parseCatalogSnapshot(readFileSync("catalog/snapshot.json", "utf8")), shards.map(({ tag }) => ({ name: tag })), "2026-12-23T00:00:00Z");
  // A placeholder account: it only fills in a URL that is never called from here.
  const catalog = loadCatalogIndex(JSON.stringify(snapshot), readFileSync("catalog/research/routing-catalog.json", "utf8"), "0".repeat(32));
  const locals = shards.map(({ tag }) => {
    const endpoint = snapshot.endpoints.find((entry) => entry.providerId === "ollama" && entry.upstreamModelId === tag);
    if (!endpoint) throw new Error(`No local endpoint for ${tag}.`);
    return { modelId: endpoint.modelId, providerId: "ollama" };
  });
  const options = [...locals, ...LIVE];
  const candidates = options.map((option): Candidate => {
    const endpoint = catalog.getEndpoints(option.modelId).find((entry) => entry.providerId === option.providerId);
    if (!endpoint) throw new Error(`No endpoint for ${keyOf(option)}.`);
    return { modelId: option.modelId, endpoint };
  });
  return { shards, catalog, options, candidates };
}

/** The gateway's own Smart ranking: one pick per prompt for each setting, and for the rules it replaced. */
export function smartPicks(prompts: Frozen["prompts"], catalog: CatalogIndex, candidates: Candidate[], router: ValueRouter): Record<string, string[]> {
  const policy = defaultPolicy();
  const picks: Record<string, string[]> = {};
  for (const [name, preset] of [...PRESETS.map((entry) => [entry, entry] as const), ["before", undefined] as const]) {
    const ctx: RouteContext = {
      catalog, policy: { ...policy, defaults: { ...policy.defaults, utility: preset ?? "balanced" } },
      configuredProviders: new Set(candidates.map(({ endpoint }) => endpoint.providerId)), ...(preset ? { value: router } : {}), seed: 1, now: Date.parse("2026-12-23"),
    };
    picks[name] = prompts.map(({ text }) => {
      const messages = [{ role: "user", content: text }];
      const features = classify({ messages });
      const first = rankSmartCandidates(candidates, ctx, assessRequest(messages, features), features.promptTokensEst, [], false, { text }).ordered[0]!;
      return keyOf({ modelId: first.modelId, providerId: first.endpoint.providerId });
    });
  }
  return picks;
}

function samplePrompts(from: readonly Task[], label: string): Frozen["prompts"] {
  const order = (id: string) => createHash("sha256").update(`${label}:${id}`).digest("hex");
  return ["gsm8k", "banking77", "squad"].flatMap((source) => from.filter((task) => task.source === source)
    .sort((a, b) => order(a.id).localeCompare(order(b.id))).slice(0, PER_SOURCE)).map((task) => ({ id: task.id, source: task.source, text: promptText(task) }));
}

function predict() {
  if (existsSync(join(OUT, "frozen.json"))) throw new Error("Predictions are already frozen.");
  const { catalog, options, candidates } = setup();
  const router = loadRouter();
  const prompts = samplePrompts([...tasks.values()], "live-check");
  const frozen: Frozen = { prompts, predictions: Object.fromEntries(options.map((option) => [keyOf(option), []])), picks: {} };
  for (const { text } of prompts) {
    const { promptTokensEst } = classify({ messages: [{ role: "user", content: text }] });
    const estimates = estimateValue(candidates.map(({ modelId, endpoint }) => ({ modelId,
      cost: (completionTokens) => usdFromPico(costPico({ promptTokens: promptTokensEst, completionTokens }, endpoint.pricing)) })),
    { text, easy: false, preset: "balanced" }, router, catalog);
    estimates.forEach((entry, at) => {
      if (!entry) throw new Error(`No prediction for ${keyOf(options[at]!)}.`);
      frozen.predictions[keyOf(options[at]!)]!.push({ chance: entry.chance, costUsd: entry.costUsd, ability: entry.ability.index, source: entry.ability.source });
    });
  }
  frozen.picks = smartPicks(prompts, catalog, candidates, router);
  save("frozen.json", frozen);
  for (const [name, picks] of Object.entries(frozen.picks)) console.log(name, tally(picks));
}

function tally(picks: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const pick of picks) counts.set(pick, (counts.get(pick) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]).map(([name, count]) => `${name} ${count}`).join(", ");
}

/** The live check itself. */
function answer() {
  // An optional third argument picks one model, such as one whose quota has come back.
  const only = process.argv[3];
  const { prompts } = read<Frozen>(join(OUT, "frozen.json"));
  // One prompt of each kind in turn, so a model that stops early still covers all three.
  const mixed = prompts.map((_, at) => prompts[(at % 3) * PER_SOURCE + Math.floor(at / 3)]!);
  return ask(mixed, only ? LIVE.filter(({ modelId }) => modelId.includes(only)) : LIVE, OUT, (id, text) => scoreAnswer(tasks.get(id)!, text));
}

/** Answers to 120 other short prompts, from the models whose free quota covers them. */
function calibrate() {
  const study = new Map(read<{ tasks: Task[] }>(STUDY_SET).tasks.map((task) => [task.id, task]));
  const pilot = new Map(pilotTasks.map((task) => [task.id, task]));
  const picked = samplePrompts([...study.values()], "calibration");
  const prompts = pilotTasks.flatMap((task, at) => [{ id: task.id, source: `pilot-${task.category}`, text: task.prompt }, picked[(at % 3) * PER_SOURCE + Math.floor(at / 3)]!]);
  save("prompts.json", prompts, CALIBRATION);
  return ask(prompts, LIVE.filter(({ modelId }) => !/gemma|gemini-3\.6/.test(modelId)), CALIBRATION,
    (id, text) => study.has(id) ? scoreAnswer(study.get(id)!, text) : scorePilotAnswer(pilot.get(id)!, text));
}

async function ask(prompts: Frozen["prompts"], models: typeof LIVE, folder: string, score: (id: string, text: string) => 0 | 1) {
  const origin = process.env.GATEWAY_ORIGIN;
  const token = process.env.GATEWAY_TOKEN;
  if (!origin || !token) throw new Error("Set GATEWAY_ORIGIN and GATEWAY_TOKEN.");
  const { catalog } = setup();
  const shards = models.map((option) => existsSync(join(folder, shardFile(option))) ? read<Answer[]>(join(folder, shardFile(option))) : []);
  const spent = (providerId: string) => models.reduce((sum, option, at) => option.providerId === providerId ? sum + shards[at]!.reduce((total, row) => total + row.costUsd, 0) : sum, 0);
  await Promise.all(models.map(async (option, at) => {
    const shard = shards[at]!;
    const pricing = catalog.getEndpoints(option.modelId).find((entry) => entry.providerId === option.providerId)!.pricing;
    // An answer cut below the full allowance is asked again. Its cost still counts towards the cap.
    const full = (row: Answer) => row.finish !== "length" || row.limit === MAX_TOKENS;
    const done = new Set(shard.filter(full).map(({ taskId }) => taskId));
    const cut = new Set(shard.filter((row) => !full(row)).map(({ taskId }) => taskId));
    let failures = 0;
    for (const { id, text } of prompts) {
      if (done.has(id)) continue;
      let limit = cut.has(id) ? MAX_TOKENS : FIRST_TRY[option.providerId] ?? MAX_TOKENS;
      for (;;) {
        if (spent(option.providerId) >= CAP_USD[option.providerId]!) { console.log(`${keyOf(option)}: stopped at the ${option.providerId} cap.`); return; }
        const response = await fetch(`${origin}/api/v1/chat/completions`, {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(120_000),
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ model: option.modelId, messages: [{ role: "user", content: text }], max_tokens: limit, temperature: 0,
            provider: { only: [option.providerId], allow_fallbacks: false } }),
        }).catch(() => null);
        const body = response?.ok ? await response.json().catch(() => null) as null | { choices: { message: { content: string | null }; finish_reason: string | null }[]; usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number } } : null;
        if (body?.choices?.[0]) {
          const reply = body.choices[0].message.content ?? "";
          // Gemini counts its thinking only in the total, and bills it as output.
          const promptTokens = body.usage.prompt_tokens;
          const outputTokens = Math.max(body.usage.completion_tokens, body.usage.total_tokens - promptTokens);
          shard.push({ taskId: id, text: reply, score: score(id, reply), promptTokens, outputTokens,
            costUsd: usdFromPico(costPico({ promptTokens, completionTokens: outputTokens }, pricing)), finish: body.choices[0].finish_reason, limit });
          save(shardFile(option), shard, folder);
          if (full(shard.at(-1)!)) break;
          limit = MAX_TOKENS;
          continue;
        }
        const status = response?.status ?? 0;
        if (status === 401 || status === 402 || status === 403 || ++failures > 25) { console.log(`${keyOf(option)}: stopped after HTTP ${status}, ${shard.length} answered.`); return; }
        await delay(12_000);
      }
    }
    console.log(`${keyOf(option)}: ${shard.length} answered, ${failures} retries.`);
  }));
  for (const providerId of Object.keys(CAP_USD)) console.log(`${providerId}: $${spent(providerId).toFixed(5)} at list price`);
}

function compare() {
  const frozen = read<Frozen>(join(OUT, "frozen.json"));
  const { shards, catalog, options: all, candidates } = setup();
  const answers = LIVE.map((option) => new Map(read<Answer[]>(join(OUT, shardFile(option))).map((row) => [row.taskId, row])));
  // A model that ran out of free quota is left out, and Smart picks again from the rest.
  const complete = answers.map((rows) => frozen.prompts.every(({ id }) => rows.has(id)));
  LIVE.forEach((option, at) => { if (!complete[at]) console.log(`Left out: ${keyOf(option)}, ${answers[at]!.size} prompts answered, ${[...answers[at]!.values()].filter((row) => row.score).length} right`); });
  const present = (_: unknown, at: number) => at < shards.length || complete[at - shards.length]!;
  const options = all.filter(present);
  const live = answers.filter((_, at) => complete[at]);
  const picksNow = smartPicks(frozen.prompts, catalog, candidates.filter(present), loadRouter());
  const kept = frozen.prompts.map((_, at) => at).filter((at) => live.every((rows) => rows.has(frozen.prompts[at]!.id)));
  const cell = (option: number, at: number) => {
    const { id } = frozen.prompts[at]!;
    const row = option < shards.length ? undefined : live[option - shards.length]!.get(id)!;
    return row ? { score: row.score, costUsd: row.costUsd } : { score: shards[option]!.scores.get(id)!, costUsd: 0 };
  };
  console.log(`${kept.length} of ${frozen.prompts.length} prompts answered by every model\n`);
  options.forEach((option, m) => {
    const cells = kept.map((at) => cell(m, at));
    const forecast = kept.map((at) => frozen.predictions[keyOf(option)]![at]!);
    const by = ["gsm8k", "banking77", "squad"].map((source) => { const rows = kept.filter((at) => frozen.prompts[at]!.source === source); return `${rows.filter((at) => cell(m, at).score).length}/${rows.length}`; });
    const cut = m < shards.length ? 0 : kept.filter((at) => live[m - shards.length]!.get(frozen.prompts[at]!.id)!.finish === "length").length;
    console.log(`${keyOf(option).padEnd(52)} ability ${forecast[0]!.ability.toFixed(0)} ${forecast[0]!.source.padEnd(9)} predicted ${(100 * mean(forecast.map((f) => f.chance))).toFixed(0)}%, right ${cells.filter((c) => c.score).length} (${by.join(" ")}), cost per 1,000 predicted $${(1000 * mean(forecast.map((f) => f.costUsd))).toFixed(2)}, real $${(1000 * mean(cells.map((c) => c.costUsd))).toFixed(2)}, cut short ${cut}`);
  });
  for (const preset of PRESETS) {
    const worth = ANSWER_VALUE_USD[preset];
    const net = (m: number, at: number) => { const { score, costUsd } = cell(m, at); return 100 * (score - costUsd / worth); };
    const totals = options.map((_, m) => mean(kept.map((at) => net(m, at))));
    const best = totals.indexOf(Math.max(...totals));
    console.log(`\n${preset}, a right answer is worth $${worth}. Best single model, known afterwards: ${keyOf(options[best]!)}`);
    for (const [name, picks] of [["best single", frozen.prompts.map(() => keyOf(options[best]!))], ["Smart now", picksNow[preset]!], ["Smart before", picksNow.before!]] as const) {
      const index = kept.map((at) => options.findIndex((option) => keyOf(option) === picks[at]));
      const gain = pairedBootstrapCI(kept.map((at, k) => ({ a: net(index[k]!, at), b: net(best, at) })), { seed: 20261223, resamples: 2000 })!;
      console.log(`  ${name.padEnd(13)} right ${kept.filter((at, k) => cell(index[k]!, at).score).length}, $${(1000 * mean(kept.map((at, k) => cell(index[k]!, at).costUsd))).toFixed(2)} per 1,000, net ${gain.mean.toFixed(1)} (${gain.interval.low.toFixed(1)} to ${gain.interval.high.toFixed(1)})  [${tally(kept.map((at) => picks[at]!))}]`);
    }
  }
}

if (process.argv[1]?.endsWith("value-live.ts")) {
  const command = process.argv[2];
  if (command === "predict") predict();
  else if (command === "answer") await answer();
  else if (command === "compare") compare();
  else if (command === "calibrate") await calibrate();
  else throw new Error("Usage: npx tsx training/towers/value-live.ts <predict|answer|compare|calibrate>");
}
