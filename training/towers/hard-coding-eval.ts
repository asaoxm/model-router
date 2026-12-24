/**
 * Measures routing on the hard-coding test set: the shipped Smart router, an untuned local model,
 * fixed models, and how much a perfect reader of the task could add.
 *
 *   npx tsx training/towers/hard-coding-eval.ts
 *
 * Anything fitted here is fitted and scored on the `dev` tasks only, by repository.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRng } from "../../server/core/rng";
import type { CatalogEndpoint } from "../../server/catalog/schema";
import { loadCatalogIndex } from "../../server/catalog/load";
import { assessRequest } from "../../server/router/assess";
import { classify } from "../../server/router/classify";
import { defaultPolicy } from "../../server/router/policy";
import { rankSmartCandidates } from "../../server/router/smart";
import type { Candidate, RouteContext } from "../../server/router/stages";
import type { UtilityPreset } from "../../server/router/utility";
import { chanceOf, readPrompt } from "../../server/router/value/predict";
import { createValueRouter, parseValueArtifact } from "../../server/router/value/rank";
import { HARD_CODING, type HardCell, type HardData, type HardSetup, type HardTask, type SetId } from "./hard-coding-data";

const WORTHS = [1, 5, 20];
const SEED = 20261224;
const catalog = loadCatalogIndex(readFileSync("catalog/snapshot.json", "utf8"), readFileSync("catalog/research/routing-catalog.json", "utf8"));
const router = createValueRouter(parseValueArtifact(readFileSync("catalog/research/router-value.v1.json", "utf8")));
const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const middle = (values: readonly number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
function groupBy<T, K>(values: readonly T[], key: (value: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const value of values) { const group = groups.get(key(value)); if (group) group.push(value); else groups.set(key(value), [value]); }
  return groups;
}
const argmax = (values: readonly number[]) => values.reduce((best, value, at) => value > values[best]! ? at : best, 0);

export interface PricedSetup extends HardSetup { endpoint: CatalogEndpoint; inputUsd: number; cachedUsd: number; outputUsd: number; ability: number; reasoning: boolean; meanCostUsd: number }

/** List prices are the middle paid offer in the catalog, per token. */
export function loadSetups(data: HardData): PricedSetup[] {
  const priced = data.setups.map((setup) => {
    const offers = catalog.getEndpoints(setup.modelId).filter(({ pricing }) => pricing.completionPico > 0);
    const profile = router.profile(catalog, setup.modelId);
    if (!offers.length || !profile) throw new Error(`No price or ability for ${setup.modelId}.`);
    const endpoint = [...offers].sort((a, b) => a.pricing.completionPico - b.pricing.completionPico)[Math.floor(offers.length / 2)]!;
    const cached = offers.flatMap(({ pricing }) => pricing.cacheReadPico ? [pricing.cacheReadPico] : []);
    const promptPico = middle(offers.map(({ pricing }) => pricing.promptPico));
    return { ...setup, endpoint: { ...endpoint, id: `study:${setup.config}`, providerId: "study", pricing: { promptPico, completionPico: endpoint.pricing.completionPico, ...(cached.length ? { cacheReadPico: middle(cached) } : {}) } },
      inputUsd: promptPico / 1e12, cachedUsd: (cached.length ? middle(cached) : promptPico) / 1e12, outputUsd: endpoint.pricing.completionPico / 1e12,
      ability: profile.ability.index, reasoning: profile.reasoning, meanCostUsd: 0 };
  });
  for (const setup of priced) setup.meanCostUsd = mean(data.cells.filter((cell) => cell.set === setup.set && cell.config === setup.config).map((cell) => cellCost(cell, setup, usualCachedShare(data, setup.set))));
  return priced;
}

const shares = new Map<SetId, number>();
/** Many attempts did not record cached input, so all of it would be charged in full. They get the middle share of the set's other models. */
export function usualCachedShare(data: HardData, set: SetId): number {
  const known = shares.get(set);
  if (known !== undefined) return known;
  const share = middle(data.setups.filter((setup) => setup.set === set && setup.cachedKnown).map(({ config }) => {
    const cells = data.cells.filter((cell) => cell.set === set && cell.config === config);
    const recorded = cells.filter((cell) => cell.cached > 0);
    return mean(recorded.map((cell) => cell.cached)) / mean(recorded.map((cell) => cell.input));
  }));
  shares.set(set, share);
  return share;
}

/** USD for one attempt, averaged over the attempts. */
export function cellCost(cell: HardCell, setup: Pick<PricedSetup, "inputUsd" | "cachedUsd" | "outputUsd">, usualShare: number): number {
  const cached = cell.cached > 0 ? Math.min(cell.cached, cell.input) : cell.input * usualShare;
  return ((cell.input - cached) * setup.inputUsd + cached * setup.cachedUsd + cell.output * setup.outputUsd) / cell.passes.length;
}

/** Logistic regression by gradient steps on standardised inputs, with a small ridge. */
export function fitLogistic(rows: readonly { x: readonly number[]; y: number }[], ridge = 1, steps = 400): (x: readonly number[]) => number {
  const D = rows[0]!.x.length;
  const centre = Array.from({ length: D }, (_, d) => mean(rows.map((row) => row.x[d]!)));
  const spread = centre.map((value, d) => Math.sqrt(mean(rows.map((row) => (row.x[d]! - value) ** 2))) || 1);
  const scale = (x: readonly number[]) => x.map((value, d) => (value - centre[d]!) / spread[d]!);
  const inputs = rows.map((row) => scale(row.x));
  const weights = new Array<number>(D).fill(0);
  let bias = 0;
  const at = (x: readonly number[]) => 1 / (1 + Math.exp(-(bias + x.reduce((sum, value, d) => sum + value * weights[d]!, 0))));
  for (let step = 0; step < steps; step++) {
    const gradient = new Array<number>(D).fill(0);
    let offset = 0;
    inputs.forEach((x, i) => {
      const miss = rows[i]!.y - at(x);
      offset += miss;
      for (let d = 0; d < D; d++) gradient[d]! += miss * x[d]!;
    });
    const rate = 4 / rows.length / Math.max(1, D / 3);
    bias += rate * offset;
    for (let d = 0; d < D; d++) weights[d]! += rate * (gradient[d]! - ridge * weights[d]!);
  }
  return (x) => at(scale(x));
}

/** Mean difference with a 95% interval, resampling whole repositories. */
export function repoInterval(differences: readonly number[], repos: readonly string[]): { mean: number; low: number; high: number } {
  const groups = [...groupBy(differences.map((_, at) => at), (at) => repos[at]!).values()].map((group) => ({ sum: group.reduce((sum, at) => sum + differences[at]!, 0), n: group.length }));
  const rng = createRng(SEED);
  const draws = Array.from({ length: 2000 }, () => {
    let sum = 0, n = 0;
    for (let i = 0; i < groups.length; i++) { const group = groups[rng.int(groups.length)]!; sum += group.sum; n += group.n; }
    return sum / n;
  }).sort((a, b) => a - b);
  return { mean: mean(differences), low: draws[50]!, high: draws[1949]! };
}

export interface Trial { task: HardTask; pass: number[]; runs: (0 | 1)[][]; cost: number[] }

/** `agentWork` is what the gateway sets when a request carries the tools of a coding agent. */
export function smartPicks(setups: readonly PricedSetup[], trials: readonly Pick<Trial, "task">[], preset: UtilityPreset, agentWork = false): { pick: number; predictedCost: number }[] {
  const candidates = setups.map((setup): Candidate => ({ modelId: setup.modelId, endpoint: setup.endpoint }));
  const policy = defaultPolicy();
  const ctx: RouteContext = { catalog, policy: { ...policy, defaults: { ...policy.defaults, utility: preset } }, configuredProviders: new Set(["study"]), value: router, seed: 1, now: Date.parse("2026-12-24") };
  return trials.map(({ task }) => {
    const messages = [{ role: "user", content: task.text }];
    const features = classify({ messages });
    const { ordered, recommendations } = rankSmartCandidates(candidates, ctx, assessRequest(messages, features), features.promptTokensEst, [], false, { text: task.text, agentWork });
    return { pick: setups.findIndex((setup) => setup.modelId === ordered[0]!.modelId), predictedCost: recommendations[0]!.estimatedCostUsd! };
  });
}

function main(): void {
  const data = JSON.parse(readFileSync(join(HARD_CODING, "dataset.json"), "utf8")) as HardData;
  const all = loadSetups(data);
  const readingsPath = join(HARD_CODING, "readings-qwen3.5-4b-q4-K-M.json");
  type Reading = { taskId: string; files: number; difficulty: number; strong: number; small: number; pick: string };
  const readings = new Map((existsSync(readingsPath) ? JSON.parse(readFileSync(readingsPath, "utf8")) as Reading[] : []).map((reading) => [reading.taskId, reading]));
  const pct = (value: number) => (100 * value).toFixed(1);

  for (const set of ["python", "multilingual", "longtail"] as const) {
    const setups = all.filter((setup) => setup.set === set);
    const M = setups.map((_, m) => m);
    const cells = new Map(data.cells.filter((cell) => cell.set === set).map((cell) => [`${cell.taskId}\n${cell.config}`, cell]));
    const share = usualCachedShare(data, set);
    const trials = data.tasks.filter((task) => task.set === set).map((task): Trial => {
      const row = setups.map((setup) => cells.get(`${task.id}\n${setup.config}`)!);
      return { task, runs: row.map((cell) => cell.passes), pass: row.map((cell) => mean(cell.passes)), cost: row.map((cell, m) => cellCost(cell, setups[m]!, share)) };
    });
    const recorded = (m: number) => mean(trials.map(({ task }) => Number(cells.get(`${task.id}\n${setups[m]!.config}`)!.cached > 0)));
    console.log(`\n=== ${set}: ${trials.length} tasks, ${setups.length} models, usual cached share ${pct(share)}%`);
    for (const m of [...M].sort((a, b) => mean(trials.map((t) => t.pass[b]!)) - mean(trials.map((t) => t.pass[a]!)))) {
      console.log(`  ${setups[m]!.modelId.padEnd(34)} ability ${setups[m]!.ability.toFixed(0)}  solved ${pct(mean(trials.map((t) => t.pass[m]!)))}%  $${mean(trials.map((t) => t.cost[m]!)).toFixed(2)} a task${recorded(m) > 0.95 ? "" : ` (cached input recorded for ${pct(recorded(m))}% of tasks)`}`);
    }
    const solvedBy = trials.map((t) => mean(t.pass));
    console.log(`  tasks no model solved ${solvedBy.filter((p) => p === 0).length}, every run solved ${solvedBy.filter((p) => p === 1).length}`);

    const repos = (some: readonly Trial[]) => some.map((t) => t.task.repo);
    const net = (t: Trial, m: number, worth: number) => 100 * (t.pass[m]! - t.cost[m]! / worth);
    const report = (name: string, some: readonly Trial[], picks: readonly number[], base: number, worth: number) => {
      const gain = repoInterval(some.map((t, i) => net(t, picks[i]!, worth) - net(t, base, worth)), repos(some));
      const counts = [...groupBy(picks, (m) => m)].map(([m, list]) => [setups[m]!.modelId.split("/")[1]!, list.length] as const).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([id, n]) => `${id} ${n}`).join(", ");
      console.log(`    ${name.padEnd(44)} solved ${pct(mean(some.map((t, i) => t.pass[picks[i]!]!)))}%, $${mean(some.map((t, i) => t.cost[picks[i]!]!)).toFixed(2)}, net ${gain.mean.toFixed(1)} (${gain.low.toFixed(1)} to ${gain.high.toFixed(1)})  [${counts}]`);
    };
    const best = (some: readonly Trial[], worth: number) => argmax(M.map((m) => mean(some.map((t) => net(t, m, worth)))));
    const smart = (["cheapest", "balanced", "quality"] as const).map((preset) => ({ preset, picks: smartPicks(setups, trials, preset) }));
    for (const { preset, picks } of smart) console.log(`  Smart ${preset}: expects $${mean(picks.map((p) => p.predictedCost)).toFixed(4)} a task, really $${mean(trials.map((t, i) => t.cost[picks[i]!.pick]!)).toFixed(2)}`);
    const outlooks = trials.map(({ task }) => readPrompt(task.text, router.artifact));
    const chance = (t: number, m: number) => { const profile = router.profile(catalog, setups[m]!.modelId)!; return chanceOf(outlooks[t]!, profile.ability, profile.reasoning, router.artifact); };
    const solved = M.map((m) => mean(trials.map((t) => t.pass[m]!)));
    const expected = M.map((m) => mean(trials.map((_, i) => chance(i, m))));
    const order = (values: readonly number[]) => values.map((value) => values.filter((other) => other < value).length + (values.filter((other) => other === value).length - 1) / 2);
    const agreement = (a: readonly number[], b: readonly number[]) => {
      const [x, y] = [a.map((v) => v - mean(a)), b.map((v) => v - mean(b))];
      return mean(x.map((v, i) => v * y[i]!)) / Math.sqrt(mean(x.map((v) => v * v)) * mean(y.map((v) => v * v)));
    };
    const top = argmax(setups.map((s) => s.ability));
    console.log(`  Smart expects ${pct(mean(expected))}% solved over all models, really ${pct(mean(solved))}%; for ${setups[top]!.modelId} ${pct(expected[top]!)}% and ${pct(solved[top]!)}%`);
    console.log(`  rank agreement of published ability with solved tasks ${agreement(order(setups.map((s) => s.ability)), order(solved)).toFixed(2)}`);
    // Costs come from the other half of the tasks, so no task helps to price itself.
    const half = (split: string) => M.map((m) => mean(trials.filter((t) => t.task.split !== split).map((t) => t.cost[m]!)));
    const usualCost = { dev: half("dev"), test: half("test") };
    for (const worth of WORTHS) {
      const base = best(trials, worth);
      console.log(`  a solved task is worth $${worth}; net is points against the best single model, ${setups[base]!.modelId} (known afterwards)`);
      report("best single model", trials, trials.map(() => base), base, worth);
      report("highest published ability", trials, trials.map(() => argmax(setups.map((s) => s.ability))), base, worth);
      for (const { preset, picks } of smart) report(`Smart, ${preset}`, trials, picks.map((p) => p.pick), base, worth);
      report("Smart's chances with real run costs", trials, trials.map((t, i) => argmax(M.map((m) => chance(i, m) - usualCost[t.task.split][m]! / worth))), base, worth);
      if (trials.every((t) => readings.has(t.task.id))) report("untuned Qwen names the model", trials, trials.map((t) => setups.findIndex((s) => s.modelId === readings.get(t.task.id)!.pick)), base, worth);
      // Chosen on the first run or two, scored on the rest: a fair ceiling, not one inflated by luck.
      const seen = (t: Trial, m: number) => mean(t.runs[m]!.slice(0, 2));
      const later = trials.map((t): Trial => ({ ...t, pass: t.runs.map((runs) => mean(runs.slice(2))) })).map((t, i) => ({ t, at: argmax(M.map((m) => (seen(trials[i]!, m) * 2 + mean(trials.map((o) => o.pass[m]!))) / 3 - t.cost[m]! / worth)) })).filter(({ t }) => t.runs.every((runs) => runs.length > 2));
      report(`two trial runs of every model (${later.length} tasks)`, later.map(({ t }) => t), later.map(({ at }) => at), base, worth);
    }

    // How predictable is success from the text alone? Dev tasks only, five folds by repository.
    // Success is counted on the third run onwards, so a signal may use the first two without seeing the answer.
    const dev = trials.map((t, i) => ({ t: { ...t, pass: t.runs.map((runs) => mean(runs.slice(2))) }, i })).filter(({ t }) => t.task.split === "dev" && t.runs.every((runs) => runs.length > 2));
    const names = [...new Set(dev.map(({ t }) => t.task.repo))].sort();
    const foldOf = (repo: string) => names.indexOf(repo) % 5;
    const signals: Record<string, ((i: number, m: number) => number[]) | null> = {
      "model averages only": () => [],
      "issue length": (i) => [Math.log(trials[i]!.task.text.length)],
      "current router's reading": (i) => [outlooks[i]!.reasoning.ease],
      "untuned Qwen's reading": dev.every(({ t }) => readings.has(t.task.id)) ? (i) => { const r = readings.get(trials[i]!.task.id)!; return [Math.log(r.files), r.difficulty, r.strong, r.small]; } : null,
      // How often all models solved it in their first two runs: what a very good judge of difficulty would know.
      "very good judge of difficulty": (i) => [mean(trials[i]!.runs.map((runs) => mean(runs.slice(0, 2))))],
      // The same, plus this model's own first two runs: which model suits the task, not only how hard it is.
      "judge of difficulty and model fit": (i, m) => [mean(trials[i]!.runs.map((runs) => mean(runs.slice(0, 2)))), mean(trials[i]!.runs[m]!.slice(0, 2))],
    };
    console.log(`  predicting success on ${dev.length} dev tasks, ${names.length} repositories, five folds`);
    for (const [name, signal] of Object.entries(signals)) {
      if (!signal) continue;
      const predicted = new Map<number, number[]>();
      const costs = new Map<number, number[]>();
      for (let fold = 0; fold < 5; fold++) {
        const train = dev.filter(({ t }) => foldOf(t.task.repo) !== fold);
        const average = M.map((m) => mean(train.map(({ t }) => t.pass[m]!)));
        const usual = M.map((m) => mean(train.map(({ t }) => t.cost[m]!)));
        const level = (m: number) => { const p = Math.min(0.98, Math.max(0.02, average[m]!)); return Math.log(p / (1 - p)); };
        const inputs = (i: number, m: number) => { const s = signal(i, m); return [level(m), ...s, ...s.map((value) => value * level(m))]; };
        const model = fitLogistic(train.flatMap(({ t, i }) => M.map((m) => ({ x: inputs(i, m), y: t.pass[m]! }))));
        for (const { t, i } of dev) if (foldOf(t.task.repo) === fold) { predicted.set(i, M.map((m) => model(inputs(i, m)))); costs.set(i, usual); }
      }
      const loss = mean(dev.flatMap(({ t, i }) => M.map((m) => { const p = Math.min(0.99, Math.max(0.01, predicted.get(i)![m]!)); return -(t.pass[m]! * Math.log(p) + (1 - t.pass[m]!) * Math.log(1 - p)); })));
      const some = dev.map(({ t }) => t);
      const gains = WORTHS.map((worth) => {
        const base = best(some, worth);
        const g = repoInterval(dev.map(({ t, i }) => net(t, argmax(M.map((m) => predicted.get(i)![m]! - costs.get(i)![m]! / worth)), worth) - net(t, base, worth)), repos(some));
        return `$${worth}: ${g.mean.toFixed(1)} (${g.low.toFixed(1)} to ${g.high.toFixed(1)})`;
      });
      console.log(`    ${name.padEnd(34)} log loss ${loss.toFixed(3)}; net ${gains.join(", ")}`);
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
