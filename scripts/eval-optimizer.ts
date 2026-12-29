/**
 * Prompt editor evaluation: vague drafts (ask or rewrite?) and failing prompts
 * (fix from failures).
 *
 *   pnpm eval:optimizer                         # basic editor only, offline
 *   pnpm eval:optimizer -- --live               # also the local editor through loopback Ollama
 *   pnpm eval:optimizer -- --live --record      # and save its answers to fixtures/optimizer-recorded.json
 *   pnpm eval:optimizer -- --replay --gate      # score the saved answers with today's checks; CI runs this
 *   pnpm eval:optimizer -- --live --gate        # gate the live editor, e.g. after changing its instructions
 *   pnpm eval:optimizer -- --live --editor=llama3:8b
 *   pnpm eval:optimizer -- --live --editor=NAME --fact=NAME   # another model to look for missing facts
 *   pnpm eval:optimizer -- --live --cases=fixtures/vague-prompts-holdout.jsonl
 *
 * --gate fails (exit 1) when a result is below fixtures/optimizer-gate.json.
 * Writes scalar outcomes, no completions, to
 * training/data/exports/optimizer-vague/report.json.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { createOllamaEditorCatalog, createOllamaPromptOptimizer, createOllamaPromptRepairer } from "../server/adapters/ollama-optimizer";
import { suggestPromptVersions } from "../server/prompts/prompt-suggest";
import { baselineRewrite, type PromptRepairer, type PromptRewrite } from "../server/router/prompt-optimize";
import {
  checkOptimizerGate, optimizerGateSchema, parseRepairCases, parseVagueCases, scoreCase, summarizePromptEval, summarizeRepairEval,
  type CaseOutcome, type RepairCase, type RepairOutcome, type VagueCase,
} from "../server/router/prompt-eval";

const OUT = "training/data/exports/optimizer-vague";
const RECORDED = "fixtures/optimizer-recorded.json";

const rewriteSchema = z.object({
  optimizedPrompt: z.string(), changes: z.array(z.string()), clarifyingQuestion: z.string().nullable(),
  source: z.enum(["ollama", "baseline"]), model: z.string().nullable(), notes: z.array(z.string()),
});
const recordingSchema = z.object({
  editor: z.object({ model: z.string(), digest: z.string().nullable() }),
  recordedAt: z.string(),
  vague: z.record(z.string(), rewriteSchema),
  repair: z.record(z.string(), rewriteSchema),
});
type Recording = z.infer<typeof recordingSchema>;

async function runVague(name: string, cases: readonly VagueCase[], edit: (testCase: VagueCase) => Promise<PromptRewrite>) {
  const outcomes: CaseOutcome[] = [];
  const timings: number[] = [];
  for (const testCase of cases) {
    const started = performance.now();
    outcomes.push(scoreCase(testCase, await edit(testCase)));
    timings.push(performance.now() - started);
  }
  const summary = summarizePromptEval(outcomes);
  const sorted = [...timings].sort((a, b) => a - b);
  const medianMs = Math.round(sorted[Math.floor(sorted.length / 2)] ?? 0);
  console.log(`\n${name}: ${summary.text} Median edit time ${medianMs} ms.`);
  for (const outcome of outcomes) {
    const verdict = outcome.needsQuestion === outcome.asked ? "ok  " : "MISS";
    console.log(`  ${verdict} ${outcome.id} asked=${outcome.asked} preserved=${outcome.preserved} changed=${outcome.changed} source=${outcome.source}`);
  }
  return { name, summary, medianMs, outcomes };
}

/** Runs each failing prompt through the same suggest path as the console, so every check applies. */
async function runRepair(name: string, cases: readonly RepairCase[], repairFor: (testCase: RepairCase) => PromptRepairer) {
  const outcomes: RepairOutcome[] = [];
  for (const testCase of cases) {
    const result = await suggestPromptVersions({
      prompt: testCase.prompt, check: testCase.check, slots: 1, examples: testCase.examples,
      failures: testCase.failures.map((failure) => ({
        example: failure.example, input: testCase.examples[failure.example]!.input,
        expected: testCase.examples[failure.example]!.expected, output: failure.output,
      })),
    }, { repair: repairFor(testCase) });
    const fixed = result.suggestions.find((suggestion) => suggestion.strategy === "repair");
    outcomes.push({ id: testCase.id, usable: Boolean(fixed), note: fixed ? null : result.notes[0] ?? null });
  }
  const summary = summarizeRepairEval(outcomes);
  console.log(`\n${name}: ${summary.text}`);
  for (const outcome of outcomes) console.log(`  ${outcome.usable ? "ok  " : "MISS"} ${outcome.id}${outcome.note ? ` ${outcome.note}` : ""}`);
  return { name, summary, outcomes };
}

const flag = (name: string) => process.argv.includes(`--${name}`);
const option = (name: string) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);

async function main() {
  const live = flag("live");
  const replay = flag("replay");
  const record = flag("record");
  const gate = flag("gate");
  if (live && replay) throw new Error("Use --live or --replay, not both.");
  if (record && !live) throw new Error("--record needs --live.");
  if (gate && !live && !replay) throw new Error("--gate judges the local editor: add --live or --replay.");

  const casesPath = option("cases") ?? "fixtures/vague-prompts.jsonl";
  const vagueCases = parseVagueCases(await readFile(casesPath, "utf8"));
  const repairCases = parseRepairCases(await readFile("fixtures/repair-cases.jsonl", "utf8"));
  const results: unknown[] = [await runVague("Basic editor", vagueCases, async ({ prompt }) => baselineRewrite({ prompt }))];
  let judged: { vague: ReturnType<typeof summarizePromptEval>; repair: ReturnType<typeof summarizeRepairEval> } | null = null;

  if (live) {
    const model = option("editor");
    const optimize = createOllamaPromptOptimizer({ baseUrl: process.env.PROMPT_OPTIMIZER_OLLAMA_URL, factModel: option("fact") });
    const repair = createOllamaPromptRepairer({ baseUrl: process.env.PROMPT_OPTIMIZER_OLLAMA_URL });
    const options = model ? { model } : undefined;
    const recording: Recording = { editor: { model: model ?? "qwen3.5:2b", digest: null }, recordedAt: new Date().toISOString(), vague: {}, repair: {} };
    const editors = await createOllamaEditorCatalog({ baseUrl: process.env.PROMPT_OPTIMIZER_OLLAMA_URL }).list().catch(() => []);
    recording.editor.digest = editors.find((editor) => editor.model === recording.editor.model)?.digest ?? null;
    const vague = await runVague("Local editor", vagueCases, async ({ id, prompt }) => {
      const rewrite = await optimize({ prompt }, undefined, options);
      recording.vague[id] = rewrite;
      return rewrite;
    });
    const fixes = await runRepair("Local editor fixes", repairCases, ({ id }) => async (input, signal) => {
      const rewrite = await repair(input, signal, options);
      recording.repair[id] = rewrite;
      return rewrite;
    });
    results.push(vague, fixes);
    judged = { vague: vague.summary, repair: fixes.summary };
    if (record) {
      await writeFile(RECORDED, `${JSON.stringify(recording, null, 2)}\n`);
      console.log(`\nRecorded the editor's answers to ${RECORDED}.`);
    }
  }

  if (replay) {
    const recording = recordingSchema.parse(JSON.parse(await readFile(RECORDED, "utf8")));
    const answer = (map: Record<string, PromptRewrite>, id: string) => {
      const found = map[id];
      if (!found) throw new Error(`${RECORDED} has no answer for ${id}. Record again with --live --record.`);
      return found;
    };
    console.log(`\nReplaying ${recording.editor.model} answers recorded ${recording.recordedAt}.`);
    const vague = await runVague("Recorded editor", vagueCases, async ({ id }) => answer(recording.vague, id));
    const fixes = await runRepair("Recorded editor fixes", repairCases, ({ id }) => async () => answer(recording.repair, id));
    results.push(vague, fixes);
    judged = { vague: vague.summary, repair: fixes.summary };
  }

  await mkdir(OUT, { recursive: true });
  const name = casesPath.includes("holdout") ? "holdout-report.json" : "report.json";
  await writeFile(join(OUT, name), `${JSON.stringify({ generatedAt: new Date().toISOString(), cases: casesPath, live, replay, results }, null, 2)}\n`);
  console.log(`\nWrote ${join(OUT, name)}`);

  if (gate && judged) {
    const thresholds = optimizerGateSchema.parse(JSON.parse(await readFile("fixtures/optimizer-gate.json", "utf8")));
    const misses = checkOptimizerGate(thresholds, judged.vague, judged.repair);
    if (misses.length) {
      console.error(`\nOptimizer gate failed:\n${misses.map((miss) => `  - ${miss}`).join("\n")}`);
      process.exitCode = 1;
    } else {
      console.log("\nOptimizer gate passed.");
    }
  }
}

main().catch((error: unknown) => {
  console.error((error as Error).message);
  process.exitCode = 1;
});
