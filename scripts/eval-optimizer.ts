/**
 * Vague-prompt evaluation for the Playground prompt editor.
 *
 *   pnpm eval:optimizer            # basic editor only, offline
 *   pnpm eval:optimizer -- --live  # also the local Qwen editor through loopback Ollama
 *   pnpm eval:optimizer -- --live --cases=fixtures/vague-prompts-holdout.jsonl
 *
 * Writes scalar outcomes, no completions, to
 * training/data/exports/optimizer-vague/report.json.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createOllamaPromptOptimizer } from "../server/adapters/ollama-optimizer";
import { baselineRewrite, type PromptRewrite } from "../server/router/prompt-optimize";
import { parseVagueCases, scoreCase, summarizePromptEval, type CaseOutcome, type VagueCase } from "../server/router/prompt-eval";

const OUT = "training/data/exports/optimizer-vague";

async function run(name: string, cases: readonly VagueCase[], edit: (prompt: string) => Promise<PromptRewrite>) {
  const outcomes: CaseOutcome[] = [];
  const timings: number[] = [];
  for (const testCase of cases) {
    const started = performance.now();
    outcomes.push(scoreCase(testCase, await edit(testCase.prompt)));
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

async function main() {
  const live = process.argv.includes("--live");
  const casesPath = process.argv.find((arg) => arg.startsWith("--cases="))?.slice("--cases=".length) ?? "fixtures/vague-prompts.jsonl";
  const cases = parseVagueCases(await readFile(casesPath, "utf8"));
  const results = [await run("Basic editor", cases, async (prompt) => baselineRewrite({ prompt }))];
  if (live) {
    const optimize = createOllamaPromptOptimizer({ baseUrl: process.env.PROMPT_OPTIMIZER_OLLAMA_URL });
    results.push(await run("Local Qwen editor", cases, (prompt) => optimize({ prompt })));
  }
  await mkdir(OUT, { recursive: true });
  const name = casesPath.includes("holdout") ? "holdout-report.json" : "report.json";
  await writeFile(join(OUT, name), `${JSON.stringify({ generatedAt: new Date().toISOString(), cases: casesPath, live, results }, null, 2)}\n`);
  console.log(`\nWrote ${join(OUT, name)}`);
}

void main();
