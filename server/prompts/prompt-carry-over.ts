/**
 * Does a winning version carry over to other models? Runs the original and
 * the version on each model in turn, with one spending limit shared by all.
 * Each model's verdict is an exact McNemar test, Holm-corrected across the
 * models that ran. Portable: execution and endpoints are injected.
 */
import {
  promptTestInputSchema, type PromptCarryOverInput, type PromptCarryOverResult,
} from "../../src/lib/api/schemas";
import type { BenchExecutor } from "../bench/engine/engine";
import { holm } from "../bench/stats/holm";
import { picoFromUsd, usdFromPico } from "../core/money";
import { minimumBudgetPico, runPromptTest, type PromptTestEndpoint } from "./prompt-test";

export interface CarryOverDeps {
  executor: BenchExecutor;
  /** The model's ready provider option, or a reason it has none. */
  endpointFor(modelId: string): PromptTestEndpoint | string;
  judgeEndpoint?: PromptTestEndpoint;
}

type Row = PromptCarryOverResult["rows"][number];

export async function runCarryOver(input: PromptCarryOverInput & { maxTokens: number }, deps: CarryOverDeps): Promise<PromptCarryOverResult> {
  let left = picoFromUsd(input.budgetUsd);
  let spent = 0;
  let stoppedAtBudget = false;
  const rows: Row[] = [];
  const pending: Array<{ row: Row; wins: number; losses: number; pValue: number }> = [];
  const empty = (modelId: string, note: string, providerId: string | null = null): Row =>
    ({ modelId, providerId, original: null, version: null, comparison: null, note });

  for (const modelId of input.models) {
    if (stoppedAtBudget) { rows.push(empty(modelId, "Not run: the spending limit was reached.")); continue; }
    const endpoint = deps.endpointFor(modelId);
    if (typeof endpoint === "string") { rows.push(empty(modelId, endpoint)); continue; }
    const parsed = promptTestInputSchema.safeParse({
      modelId, providerId: endpoint.providerId, variants: [input.original, input.version], examples: input.examples,
      check: input.check, ...(input.judge ? { judge: input.judge } : {}), maxTokens: input.maxTokens,
      budgetUsd: Math.max(usdFromPico(left), 1e-9), ...(input.seen?.length ? { seen: [[], input.seen] } : {}),
    });
    if (!parsed.success) { rows.push(empty(modelId, `Not run: ${parsed.error.issues[0]?.message ?? "invalid test"}`, endpoint.providerId)); continue; }
    const test = { ...parsed.data, maxTokens: parsed.data.maxTokens ?? input.maxTokens };
    if (left < minimumBudgetPico(test, endpoint, deps.judgeEndpoint)) {
      stoppedAtBudget = true;
      rows.push(empty(modelId, "Not run: too little of the spending limit was left for this model.", endpoint.providerId));
      continue;
    }
    const result = await runPromptTest(test, endpoint, deps.executor, deps.judgeEndpoint);
    const cost = picoFromUsd(result.spentUsd);
    spent += cost;
    left -= cost;
    if (result.stoppedAtBudget) stoppedAtBudget = true;
    const [original, version] = result.variants;
    const comparison = version?.comparison;
    const row: Row = {
      modelId, providerId: result.providerId,
      original: original ? { passes: original.passes, completed: original.completed } : null,
      version: version ? { passes: version.passes, completed: version.completed } : null,
      comparison: null,
      note: result.stoppedAtBudget ? "Stopped at the spending limit; some examples were skipped." : null,
    };
    rows.push(row);
    if (comparison) pending.push({ row, wins: comparison.wins, losses: comparison.losses, pValue: comparison.pValue });
  }

  // One family of questions, one per model: correct across all the models that ran.
  const adjusted = holm(pending.map((entry) => entry.pValue));
  pending.forEach(({ row, wins, losses, pValue }, index) => {
    const adjustedPValue = adjusted[index] ?? 1;
    row.comparison = {
      wins, losses, pValue, adjustedPValue,
      verdict: adjustedPValue < 0.05 ? (wins > losses ? "clearly-better" : "clearly-worse") : "no-clear-difference",
    };
  });

  return { rows, spentUsd: usdFromPico(spent), stoppedAtBudget, summary: summarize(rows, stoppedAtBudget) };
}

function summarize(rows: readonly Row[], stopped: boolean): string {
  const ran = rows.filter((row) => row.comparison);
  if (!ran.length) return "No model ran." + (stopped ? " The spending limit was too small." : "");
  const count = (verdict: string) => ran.filter((row) => row.comparison!.verdict === verdict).length;
  const better = count("clearly-better");
  const worse = count("clearly-worse");
  const plural = (n: number) => `${n} model${n === 1 ? "" : "s"}`;
  const parts = [`The version was clearly better on ${plural(better)}`];
  if (worse) parts.push(`clearly worse on ${plural(worse)}`);
  const unclear = ran.length - better - worse;
  const text = `${parts.join(", ")}${unclear ? `, and showed no clear difference on ${plural(unclear)}` : ""}, of ${plural(ran.length)} tested.`;
  return text + (worse ? " Keep the original for those models." : "") + (stopped ? " The run stopped at the spending limit." : "");
}
