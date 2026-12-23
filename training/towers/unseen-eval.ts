/**
 * Can one router choose among local and cloud models it was never trained on?
 *
 *   npx tsx training/towers/unseen-eval.ts [lexical|e5|both]
 *
 * Two-fold: each half of the 2,432 prompts is scored by a router that learned from the other
 * half. In the "never seen" rows every model is judged with its maker's models removed from
 * the training panel, so no model is ever recognized.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pairedBootstrapCI } from "../../server/bench/stats/bootstrap";
import { createRng } from "../../server/core/rng";
import { EPOCH_INDEX, PANEL_FACTS } from "./cloud-panel-facts";
import { PANEL_FOLDER, type PanelData } from "./cloud-panel-data";
import { fitLogistic, predict } from "./profile-router";
import { promptTerms, termProduct } from "../../server/router/value/terms";
import { chooseByValue, factInputs, fitOffset, KernelSmoother, kindOf, logit, ridgeFit, sigmoid } from "./unseen-router";

const representation = process.argv[2] ?? "lexical";
const SEED = 20261222;
const DRAWS = 5;
const VALUES = [0.003, 0.01, 0.03, 0.1, 0.3, 1];
const MARGINS = [0, 0.02, 0.05, 0.1, 0.15, 0.2, 0.3, 9];

const data = JSON.parse(readFileSync(join(PANEL_FOLDER, "dataset.json"), "utf8")) as PanelData;
const facts = data.models.map((name) => PANEL_FACTS[name] ?? (() => { throw new Error(`No facts for ${name}.`); })());
const kinds = facts.map(kindOf);
const index = data.models.map((name) => EPOCH_INDEX[name] ?? null);
const M = data.models.map((_, m) => m);
const N = data.prompts.length;
const correct = data.answers.map((row) => row.map((answer) => answer.correct as number));
const logTokens = data.answers.map((row) => row.map((answer) => Math.log(answer.completionTokens + 1)));
const cost = data.answers.map((row, m) => row.map((answer) =>
  (answer.promptTokens * facts[m]!.inputPerMTok + answer.completionTokens * facts[m]!.outputPerMTok) / 1e6));
const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

const terms = data.prompts.map((prompt) => promptTerms(prompt.text));
const vectors = representation === "lexical" ? null : (() => {
  const table = JSON.parse(readFileSync(join(PANEL_FOLDER, "embeddings.json"), "utf8")) as Record<string, number[]>;
  const rows = data.prompts.map((prompt) => table[prompt.id]!);
  const centre = rows[0]!.map((_, d) => mean(rows.map((row) => row[d]!)));
  return rows.map((row) => { const x = row.map((v, d) => v - centre[d]!); const norm = Math.hypot(...x); return Float64Array.from(x, (v) => v / norm); });
})();
function similarity(a: number, b: number): number {
  let dense = 0;
  if (vectors) for (let d = 0; d < 384; d++) dense += vectors[a]![d]! * vectors[b]![d]!;
  return (representation === "e5" ? 0 : termProduct(terms[a]!, terms[b]!)) + dense;
}

type Policy = Map<string, Int32Array>;
/** picks[pool][policy@value][prompt] = model */
const picks: Record<string, Policy> = { "local and cloud": new Map(), "cloud only": new Map() };
const quality: Record<string, { log: number; n: number; gap: number }> = {};

/** "value|state of knowledge" to maker to points gained by adding that maker's new models. */
const joins = new Map<string, Map<string, number>>();

const order = createRng(SEED);
const fold = Uint8Array.from({ length: N }, () => 0);
for (const benchmark of new Set(data.prompts.map((prompt) => prompt.benchmark))) {
  const members = data.prompts.flatMap((prompt, at) => prompt.benchmark === benchmark ? [at] : []);
  for (let i = members.length - 1; i > 0; i--) { const j = order.int(i + 1); [members[i], members[j]] = [members[j]!, members[i]!]; }
  members.forEach((at, position) => { fold[at] = position % 2; });
}

for (const half of [0, 1]) {
  const test = data.prompts.flatMap((_, at) => fold[at] === half ? [at] : []);
  const train = data.prompts.flatMap((_, at) => fold[at] === half ? [] : [at]);
  const size = train.length;
  const kernel = new Float64Array(size * size);
  for (let i = 0; i < size; i++) for (let j = 0; j <= i; j++) kernel[i * size + j] = kernel[j * size + i] = similarity(train[i]!, train[j]!);
  const cross = test.map((at) => Float64Array.from(train, (other) => similarity(at, other)));
  const y = correct.map((row) => train.map((at) => row[at]!));
  const best = [1, 3, 10].map((ridge) => {
    const smoother = KernelSmoother.fit(kernel, size, ridge);
    const solved = y.map((targets) => smoother.solve(targets));
    return { ridge, smoother, solved, loss: mean(solved.map((fit, m) => mean(fit.held.map((p, i) => (p - y[m]![i]!) ** 2)))) };
  }).sort((a, b) => a.loss - b.loss)[0]!;
  const apply = (fit: { mean: number; dual: Float64Array }) => cross.map((row) => { let sum = fit.mean; for (let j = 0; j < size; j++) sum += row[j]! * fit.dual[j]!; return sum; });
  const held = best.solved.map((fit) => fit.held);
  const ahead = best.solved.map(apply);
  const tokenFits = logTokens.map((row) => best.smoother.solve(train.map((at) => row[at]!)));
  const tokenHeld = tokenFits.map((fit) => fit.held);
  const tokenAhead = tokenFits.map(apply);

  // Every model is described by others of its kind from other makers.
  const peers = M.map((m) => M.filter((other) => kinds[other] === kinds[m] && facts[other]!.maker !== facts[m]!.maker));
  const crowd = (table: readonly (readonly number[])[], m: number, at: number) => mean(peers[m]!.map((other) => table[other]![at]!));
  const slopeFits = [1, 1.25, 1.5, 2, 2.5, 3].map((slope) => {
    const offsets = M.map((m) => fitOffset(train.map((_, i) => slope * logit(crowd(held, m, i))), y[m]!, 0, 0.01));
    const loss = mean(M.map((m) => mean(train.map((_, i) => {
      const p = sigmoid(slope * logit(crowd(held, m, i)) + offsets[m]!);
      return -Math.log(y[m]![i] ? p : 1 - p);
    }))));
    return { slope, offsets, loss };
  }).sort((a, b) => a.loss - b.loss)[0]!;
  const { slope, offsets } = slopeFits;
  const guess = (target: readonly number[]) => M.map((m) => {
    const others = M.filter((other) => facts[other]!.maker !== facts[m]!.maker);
    const weights = ridgeFit(others.map((other) => factInputs(facts[other]!)), others.map((other) => target[other]!), 3);
    return factInputs(facts[m]!).reduce((sum, value, at) => sum + value * weights[at]!, 0);
  });
  const prior = guess(offsets);
  const precision = 1 / mean(M.map((m) => (prior[m]! - offsets[m]!) ** 2));
  // The published index replaces catalog facts where it exists; the line is fitted without the maker.
  const indexed = M.filter((m) => index[m] !== null);
  const line = (m: number) => {
    const others = indexed.filter((other) => facts[other]!.maker !== facts[m]!.maker);
    const at = (other: number) => [1, (index[other]! - 135) / 10, Number(facts[other]!.reasoning)];
    const weights = ridgeFit(others.map(at), others.map((other) => offsets[other]!), 0.1);
    return at(m).reduce((sum, value, i) => sum + value * weights[i]!, 0);
  };
  const indexPrior = M.map((m) => index[m] === null ? prior[m]! : line(m));
  const indexPrecision = 1 / mean(indexed.map((m) => (indexPrior[m]! - offsets[m]!) ** 2));
  const lengthOffsets = M.map((m) => mean(train.map((at, i) => logTokens[m]![at]! - crowd(tokenHeld, m, i))));
  const lengthPrior = guess(lengthOffsets);
  const spread = mean(M.map((m) => mean(train.map((at, i) => (logTokens[m]![at]! - lengthOffsets[m]! - crowd(tokenHeld, m, i)) ** 2))));
  const lengthVariance = mean(M.map((m) => (lengthPrior[m]! - lengthOffsets[m]!) ** 2));
  const lengthPrecision = spread / lengthVariance;

  if (half === 0) {
    console.log(`${representation}: ridge ${best.ridge}, loss ${best.loss.toFixed(4)}, slope ${slope}, facts-only offset error ${Math.sqrt(1 / precision).toFixed(2)} (offset spread ${Math.sqrt(mean(offsets.map((o) => (o - mean(offsets)) ** 2))).toFixed(2)})`);
    console.log(`index offset error ${Math.sqrt(1 / indexPrecision).toFixed(2)} on ${indexed.length} models; facts on the same models ${Math.sqrt(mean(indexed.map((m) => (prior[m]! - offsets[m]!) ** 2))).toFixed(2)}`);
    console.log(M.map((m) => `${data.models[m]} ${offsets[m]!.toFixed(2)}/${indexPrior[m]!.toFixed(2)}`).join(", "));
  }

  // What one state of knowledge predicts: chance[m][t] and price[m][t]. The same numbers on the
  // training half (leave-one-out) choose how large a predicted gain must be to leave the default.
  interface Side { chance: number[][]; price: number[][] }
  interface View { test: Side; train: Side }
  /** Corrects exp(mean log tokens) to the mean token count, so long answers are not underpriced. */
  const smear = M.map((m) => mean(peers[m]!.map((o) => mean(train.map((at) => data.answers[o]![at]!.completionTokens)) / mean(tokenHeld[o]!.map(Math.exp)))));
  const ownSmear = M.map((m) => mean(train.map((at) => data.answers[m]![at]!.completionTokens)) / mean(tokenHeld[m]!.map(Math.exp)));
  const priceOf = (m: number, prompts: readonly number[], lengths: readonly number[], factor: number) => prompts.map((at, t) =>
    (data.answers[m]![at]!.promptTokens * facts[m]!.inputPerMTok + Math.exp(lengths[t]!) * factor * facts[m]!.outputPerMTok) / 1e6);
  const bench = (at: number) => data.prompts[at]!.benchmark;
  /** `unsure` is the variance of the log length still unknown; its mean cost is what gets charged. */
  const unseen = (own: (m: number, at: number) => number, length: readonly number[], unsure: number): View => {
    const side = (prompts: readonly number[], table: number[][], lengths: number[][]): Side => ({
      chance: M.map((m) => prompts.map((at, t) => sigmoid(slope * logit(crowd(table, m, t)) + own(m, at)))),
      price: M.map((m) => priceOf(m, prompts, prompts.map((_, t) => crowd(lengths, m, t) + length[m]!), smear[m]! * Math.exp(unsure / 2))),
    });
    return { test: side(test, ahead, tokenAhead), train: side(train, held, tokenHeld) };
  };
  const views = new Map<string, View[]>([["never seen, facts only", [unseen((m) => prior[m]!, lengthPrior, lengthVariance)]]]);
  views.set("never seen, Epoch index", [unseen((m) => indexPrior[m]!, lengthPrior, lengthVariance)]);
  // Published scores: a model's results on the other benchmarks, never the one being routed.
  const published = M.map((m) => new Map([...new Set(data.prompts.map((p) => p.benchmark))].map((name) => {
    const among = train.flatMap((at, i) => bench(at) === name ? [] : [i]);
    return [name, fitOffset(among.map((i) => slope * logit(crowd(held, m, i))), among.map((i) => y[m]![i]!), prior[m]!, precision)];
  })));
  views.set("never seen, published scores", [unseen((m, at) => published[m]!.get(bench(at))!, lengthPrior, lengthVariance)]);
  for (const [count, start, from] of [[12, "", prior], [48, "", prior], [12, "Epoch index and ", indexPrior], [48, "Epoch index and ", indexPrior]] as const) {
    const strength = (m: number) => from === indexPrior && index[m] !== null ? indexPrecision : precision;
    views.set(`never seen, ${start}${count} test answers`, Array.from({ length: DRAWS }, (_, draw) => {
      const rng = createRng(SEED + draw);
      const chosen = Array.from({ length: count }, () => rng.int(size));
      const own = M.map((m) => fitOffset(chosen.map((i) => slope * logit(crowd(held, m, i))), chosen.map((i) => y[m]![i]!), from[m]!, strength(m)));
      return unseen((m) => own[m]!,
        M.map((m) => (lengthPrecision * lengthPrior[m]! + chosen.reduce((sum, i) => sum + logTokens[m]![train[i]!]! - crowd(tokenHeld, m, i), 0)) / (lengthPrecision + count)), spread / (lengthPrecision + count));
    }));
  }
  const rows: number[][] = [];
  const targets: number[] = [];
  for (const m of M) for (let i = 0; i < size; i++) { rows.push([1, logit(held[m]![i]!), slope * logit(crowd(held, m, i)) + offsets[m]!]); targets.push(y[m]![i]!); }
  const mix = fitLogistic(rows, targets);
  const known: View = {
    test: { chance: M.map((m) => test.map((_, t) => predict(mix, [1, logit(ahead[m]![t]!), slope * logit(crowd(ahead, m, t)) + offsets[m]!]))), price: M.map((m) => priceOf(m, test, tokenAhead[m]!, ownSmear[m]!)) },
    train: { chance: M.map((m) => train.map((_, t) => predict(mix, [1, logit(held[m]![t]!), slope * logit(crowd(held, m, t)) + offsets[m]!]))), price: M.map((m) => priceOf(m, train, tokenHeld[m]!, ownSmear[m]!)) },
  };
  views.set("all models known", [known]);
  for (const [name, list] of views) {
    const q = quality[name] ??= { log: 0, n: 0, gap: 0 };
    for (const view of list) for (const m of M) {
      q.gap += Math.abs(mean(view.test.chance[m]!) - mean(test.map((at) => correct[m]![at]!))) / list.length / M.length / 2;
      test.forEach((at, t) => { const p = Math.min(0.999, Math.max(0.001, view.test.chance[m]![t]!)); q.log -= Math.log(correct[m]![at] ? p : 1 - p); q.n++; });
    }
  }

  const single = (side: Side, value: number, members: readonly number[]) => {
    const worth = new Map(members.map((m) => [m, value * mean(side.chance[m]!) - mean(side.price[m]!)]));
    return members.reduce((a, b) => worth.get(b)! > worth.get(a)! ? b : a);
  };
  const route = (side: Side, value: number, members: readonly number[], fallback: number, margin: number) => side.chance[0]!.map((_, t) => {
    const choice = members[chooseByValue(members.map((m) => ({ chance: side.chance[m]![t]!, costUsd: side.price[m]![t]! })), value)]!;
    const net = (m: number) => value * side.chance[m]![t]! - side.price[m]![t]!;
    return net(choice) - net(fallback) > margin * value ? choice : fallback;
  });
  const netOf = (at: number, m: number, value: number) => value * correct[m]![at]! - cost[m]![at]!;
  const marginNets = (list: readonly View[], value: number, members: readonly number[]) => MARGINS.map((margin) =>
    mean(list.map((view) => { const fallback = single(view.train, value, members); return mean(route(view.train, value, members, fallback, margin).map((m, i) => netOf(train[i]!, m, value))) / value * 100; })));
  const marginFor = (list: readonly View[], value: number, members: readonly number[]) => {
    const nets = marginNets(list, value, members);
    return MARGINS[nets.indexOf(Math.max(...nets))]!;
  };
  console.log(`points on the training half by margin ${MARGINS.join(", ")} (never seen, Epoch index)`);
  for (const [pool, members] of [["all", M], ["cloud", M.filter((m) => facts[m]!.localB === null)]] as const) for (const value of VALUES) {
    console.log(`  ${pool} $${value}: ${marginNets(views.get("never seen, Epoch index")!, value, members).map((net) => net.toFixed(1)).join(", ")}`);
  }

  for (const [pool, members] of [["local and cloud", M], ["cloud only", M.filter((m) => facts[m]!.localB === null)]] as const) {
    const put = (policy: string, t: number, model: number) => {
      let row = picks[pool]!.get(policy);
      if (!row) picks[pool]!.set(policy, row = new Int32Array(N));
      row[test[t]!] = model;
    };
    for (const value of VALUES) {
      const worth = (m: number, among: readonly number[]) => mean(among.map((at) => netOf(at, m, value)));
      const top = (among: readonly number[]) => members.reduce((a, b) => worth(b, among) > worth(a, among) ? b : a);
      const fixed = top(train);
      const byTask = new Map([...new Set(data.prompts.map((p) => p.benchmark))].map((name) => [name, top(train.filter((at) => bench(at) === name))]));
      test.forEach((at, t) => {
        put(`best single model@${value}`, t, fixed);
        put(`best model per benchmark@${value}`, t, byTask.get(bench(at))!);
        put(`perfect choice@${value}`, t, members.reduce((a, b) => netOf(at, b, value) > netOf(at, a, value) ? b : a));
      });
      for (const [name, list] of views) {
        const margin = marginFor(list, value, members);
        list.forEach((view, draw) => {
          const fallback = single(view.train, value, members);
          route(view.test, value, members, fallback, margin).forEach((m, t) => {
            put(`${name}#${draw}@${value}`, t, m);
            if (name !== "all models known") put(`  one model, same information (${name.slice(12)})#${draw}@${value}`, t, fallback);
          });
        });
      }
    }
  }

  // The everyday case: one maker's models are new, everything else is known.
  for (const maker of new Set(facts.map((entry) => entry.maker))) {
    const fresh = M.filter((m) => facts[m]!.maker === maker);
    for (const value of VALUES) {
      const margin = marginFor([known], value, M.filter((m) => !fresh.includes(m)));
      const run = (view: View | null) => {
        const members = view ? M : M.filter((m) => !fresh.includes(m));
        const blend = (from: Side, own: Side): Side => ({ chance: M.map((m) => fresh.includes(m) ? from.chance[m]! : own.chance[m]!), price: M.map((m) => fresh.includes(m) ? from.price[m]! : own.price[m]!) });
        const used = view ? { test: blend(view.test, known.test), train: blend(view.train, known.train) } : known;
        const choices = route(used.test, value, members, single(used.train, value, members), margin);
        return mean(choices.map((m, t) => netOf(test[t]!, m, value))) / value * 100;
      };
      const without = run(null);
      for (const [name, list] of views) {
        const key = `${value}|${name}`;
        const row = joins.get(key) ?? new Map<string, number>();
        row.set(maker, (row.get(maker) ?? 0) + (mean(list.map(run)) - without) / 2);
        joins.set(key, row);
      }
    }
  }
}

for (const [name, q] of Object.entries(quality)) console.log(`${name.padEnd(30)} log loss ${(q.log / q.n).toFixed(3)}, average error in a model's pass rate ${(100 * q.gap).toFixed(1)} points`);
const report: unknown[] = [];
for (const [pool, table] of Object.entries(picks)) {
  console.log(`\n${pool}`);
  for (const value of VALUES) {
    console.log(`  a correct answer is worth $${value}`);
    const fixed = table.get(`best single model@${value}`)!;
    const net = (row: Int32Array) => Array.from(row, (m, at) => value * correct[m]![at]! - cost[m]![at]!);
    const names = [...new Set([...table.keys()].filter((key) => key.endsWith(`@${value}`)).map((key) => key.split(/[#@]/)[0]!))];
    for (const name of names) {
      const rows = [...table].filter(([key]) => key === `${name}@${value}` || (key.startsWith(`${name}#`) && key.endsWith(`@${value}`))).map(([, row]) => row);
      const right = mean(rows.map((row) => mean(Array.from(row, (m, at) => correct[m]![at]!))));
      const spent = mean(rows.map((row) => mean(Array.from(row, (m, at) => cost[m]![at]!))));
      const nets = rows.map(net);
      const base = net(fixed);
      const gain = pairedBootstrapCI(base.map((b, at) => ({ a: mean(nets.map((row) => row[at]!)) / value * 100, b: b / value * 100 })), { seed: SEED, resamples: 1000 })!;
      const share = mean(rows.map((row) => row.filter((m) => facts[m]!.localB !== null).length / N));
      report.push({ pool, value, name, right, spent, gain, local: share });
      console.log(`    ${name.padEnd(58)} ${(100 * right).toFixed(1)}% right, $${(1000 * spent).toFixed(2)} per 1,000, ${(100 * share).toFixed(0)}% local, net ${gain.mean >= 0 ? "+" : ""}${gain.mean.toFixed(1)} (${gain.interval.low.toFixed(1)} to ${gain.interval.high.toFixed(1)})`);
    }
  }
}
console.log("\nadding one maker's new models to a known set: points gained, average and worst maker");
for (const [key, row] of joins) {
  const gains = [...row].sort((a, b) => a[1] - b[1]);
  console.log(`  ${key.padEnd(38)} ${mean(gains.map(([, gain]) => gain)).toFixed(2)}, worst ${gains[0]![0]} ${gains[0]![1].toFixed(1)}, best ${gains.at(-1)![0]} ${gains.at(-1)![1].toFixed(1)}`);
}
writeFileSync(join(PANEL_FOLDER, `report-${representation}.json`), JSON.stringify(report, null, 1));
