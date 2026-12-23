/** Fits the prompt side of the value artifact: how hard a prompt is, and how long its answers run. */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promptTerms, TERM_BUCKETS, termProduct } from "../../server/router/value/terms";
import { abilityOf, type AbilityTable } from "../../server/router/value/ability";
import type { ValueArtifact } from "../../server/router/value/predict";
import { EPOCH_INDEX, PANEL_FACTS } from "./cloud-panel-facts";
import { PANEL_FOLDER, type PanelData } from "./cloud-panel-data";
import type { ShortPrompt } from "./short-prompts";
import { fitOffset, KernelSmoother, kindOf, logit, ridgeFit, sigmoid, type Kind } from "./unseen-router";

const RIDGE = 3;
export const SLOPE = 1.5;
export const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
export const round = (value: number) => Math.round(value * 1e5) / 1e5;
const KINDS: Kind[] = ["direct", "reasoning"];

type Terms = Map<number, number>;
interface Row { group: string; source: string; terms: Terms; pass: number; logTokens: number; tokens: number }

function kernelOf(terms: readonly Terms[]): Float64Array {
  const size = terms.length;
  const kernel = new Float64Array(size * size);
  for (let i = 0; i < size; i++) for (let j = 0; j <= i; j++) kernel[i * size + j] = kernel[j * size + i] = termProduct(terms[i]!, terms[j]!);
  return kernel;
}

const OFFSETS = join(PANEL_FOLDER, "offsets.json");

/** One number per panel model: how much better or worse it does than its kind on the same prompts. */
export function panelOffsets(data: PanelData): { offsets: number[]; line: number[]; misses: number[] } {
  // Depends on the panel file alone, so it is kept beside it.
  const panelSha256 = createHash("sha256").update(JSON.stringify(data)).digest("hex");
  if (existsSync(OFFSETS)) {
    const kept = JSON.parse(readFileSync(OFFSETS, "utf8")) as { panelSha256: string; result: ReturnType<typeof panelOffsets> };
    if (kept.panelSha256 === panelSha256) return kept.result;
  }
  const facts = data.models.map((name) => PANEL_FACTS[name]!);
  const kinds = facts.map(kindOf);
  const M = data.models.map((_, m) => m);
  const smoother = KernelSmoother.fit(kernelOf(data.prompts.map((prompt) => promptTerms(prompt.text))), data.prompts.length, RIDGE);
  const passes = data.answers.map((row) => smoother.solve(row.map((answer) => answer.correct)).held);
  const offsets = M.map((m) => {
    const others = M.filter((o) => kinds[o] === kinds[m] && facts[o]!.maker !== facts[m]!.maker);
    return fitOffset(data.prompts.map((_, i) => SLOPE * logit(mean(others.map((o) => passes[o]![i]!)))), data.answers[m]!.map((answer) => answer.correct), 0, 0.01);
  });
  const indexed = M.filter((m) => EPOCH_INDEX[data.models[m]!] !== undefined);
  const inputs = (m: number) => [1, (EPOCH_INDEX[data.models[m]!]! - 135) / 10, Number(facts[m]!.reasoning)];
  const fitLine = (among: readonly number[]) => ridgeFit(among.map(inputs), among.map((m) => offsets[m]!), 0.1);
  const misses = indexed.map((m) => {
    const line = fitLine(indexed.filter((other) => facts[other]!.maker !== facts[m]!.maker));
    return inputs(m).reduce((sum, value, at) => sum + value * line[at]!, 0) - offsets[m]!;
  });
  const result = { offsets, line: fitLine(indexed), misses };
  writeFileSync(OFFSETS, JSON.stringify({ panelSha256, result }));
  return result;
}

type Panel = ReturnType<typeof panelOffsets>;

/** Turns every source into the same two targets per prompt: a pass rate for the kind's panel, and log length. */
function rowsFor(kind: Kind, data: PanelData, short: readonly ShortPrompt[], panel: Panel, table: AbilityTable): Row[] {
  const M = data.models.map((_, m) => m).filter((m) => kindOf(PANEL_FACTS[data.models[m]!]!) === kind);
  const log = (tokens: number) => Math.log(tokens + 1);
  const wordiness = new Map(M.map((m) => [data.models[m]!, mean(data.answers[m]!.map((answer) => log(answer.completionTokens)))]));
  const usual = mean([...wordiness.values()]);
  const rows = data.prompts.map((prompt, i): Row => ({
    group: prompt.benchmark, source: "panel", terms: promptTerms(prompt.text), pass: mean(M.map((m) => data.answers[m]![i]!.correct)),
    logTokens: mean(M.map((m) => log(data.answers[m]![i]!.completionTokens))), tokens: mean(M.map((m) => data.answers[m]![i]!.completionTokens)),
  }));
  /** Models outside the panel are placed by their ability, without the markdown that guards a pick. */
  const outside = (model: string) => {
    const ability = abilityOf({ names: [model], reasoning: kind === "reasoning" }, table);
    if (!ability) throw new Error(`No ability for ${model}.`);
    const index = ability.index + (ability.source === "estimated" ? table.estimatedSd : 0);
    return [1, (index - 135) / 10, Number(kind === "reasoning")].reduce((sum, value, at) => sum + value * panel.line[at]!, 0);
  };
  for (const prompt of short) {
    if (prompt.source !== "bench" && (prompt.source === "live") !== (kind === "reasoning")) continue;
    const answers = prompt.source === "bench" ? prompt.answers.filter(({ model }) => wordiness.has(model)) : prompt.answers;
    if (!answers.length) continue;
    const offsets = answers.map(({ model }) => prompt.source === "bench" ? panel.offsets[data.models.indexOf(model)]! : outside(model));
    const ease = fitOffset(offsets, answers.map(({ correct }) => correct), 0, 0.25);
    rows.push({
      group: prompt.group, source: prompt.source, terms: promptTerms(prompt.text), pass: sigmoid(ease / SLOPE),
      logTokens: mean(answers.map(({ model, tokens }) => log(tokens) - (prompt.source === "bench" ? wordiness.get(model)! - usual : 0))),
      tokens: mean(answers.map(({ tokens }) => tokens)),
    });
  }
  return rows;
}

type Outlooks = Pick<ValueArtifact, "direct" | "reasoning">;

/** Fits both kinds once. `outlooks(hidden)` then returns the weights as if those groups had never been seen. */
export function fitPrompts(data: PanelData, short: readonly ShortPrompt[], panel: Panel, table: AbilityTable) {
  const fits = Object.fromEntries(KINDS.map((kind) => {
    const rows = rowsFor(kind, data, short, panel, table);
    const smoother = KernelSmoother.fit(kernelOf(rows.map((row) => row.terms)), rows.length, RIDGE);
    const pass = smoother.solve(rows.map((row) => row.pass));
    const length = smoother.solve(rows.map((row) => row.logTokens));
    return [kind, { rows, smoother, pass, length }];
  })) as Record<Kind, { rows: Row[]; smoother: KernelSmoother; pass: ReturnType<KernelSmoother["solve"]>; length: ReturnType<KernelSmoother["solve"]> }>;

  const outlooks = (hidden: readonly string[] = []): Outlooks => Object.fromEntries(KINDS.map((kind) => {
    const { rows, smoother, pass, length } = fits[kind];
    const out = rows.flatMap((row, at) => hidden.includes(row.group) ? [at] : []);
    const linear = (fit: { mean: number; dual: Float64Array }) => {
      const dual = out.length ? smoother.without(fit.dual, out) : fit.dual;
      const weights = Array<number>(TERM_BUCKETS + 4).fill(0);
      rows.forEach((row, at) => { for (const [bucket, value] of row.terms) weights[bucket]! += dual[at]! * value; });
      return { bias: round(fit.mean), weights: weights.map(round) };
    };
    const seen = rows.flatMap((_, at) => out.includes(at) ? [] : [at]);
    // Least squares of log(mean tokens) on the held-out average log, then a factor that restores the mean.
    const x = seen.map((at) => length.held[at]!);
    const [, slope] = ridgeFit(x.map((value) => [1, value]), seen.map((at) => Math.log(rows[at]!.tokens + 1)), 0) as [number, number];
    const tokenFactor = mean(seen.map((at) => rows[at]!.tokens)) / mean(x.map((value) => Math.exp(slope * value)));
    return [kind, { pass: linear(pass), tokens: linear(length), tokenFactor: round(tokenFactor), tokenSlope: round(slope) }];
  })) as Outlooks;
  /** Held-out readings of every 40th panel prompt and as many short ones, half and half. */
  const typical = (hidden: readonly string[] = []): ValueArtifact["typical"] => {
    const { direct, reasoning } = outlooks(hidden);
    const kinds = { direct, reasoning };
    const reading = (at: Record<Kind, number>) => Object.fromEntries(KINDS.map((kind) => [kind, {
      ease: round(SLOPE * logit(fits[kind].pass.held[at[kind]]!)),
      tokens: Math.round(Math.exp(fits[kind].length.held[at[kind]]! * kinds[kind].tokenSlope) * kinds[kind].tokenFactor),
    }])) as ValueArtifact["typical"][number];
    const long = data.prompts.flatMap((_, i) => i % 40 === 20 ? [reading({ direct: i, reasoning: i })] : []);
    // A short prompt may have answers of one kind only, so each kind takes its own evenly spaced ones.
    const pick = (kind: Kind, at: number) => {
      const own = fits[kind].rows.flatMap((row, i) => row.source !== "panel" && !hidden.includes(row.group) ? [i] : []);
      return own[Math.floor((at + 0.5) * own.length / long.length)]!;
    };
    return [...long, ...long.map((_, at) => reading({ direct: pick("direct", at), reasoning: pick("reasoning", at) }))];
  };
  return { fits, outlooks, typical };
}
