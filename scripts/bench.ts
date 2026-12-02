/**
 * Benchmark CLI on the same engine and stores as the Admin API.
 *
 *   npm run bench -- run ./run.json        create + start + drive to the end
 *   npm run bench -- status <runId>
 *   npm run bench -- compare <runId> <a> <b>
 *   npm run bench -- report <runId> <router> <baseline>
 *   npm run bench -- export <runId> [--format json|csv] [--out file]
 *   npm run bench -- labels <runId> [--out file]
 *
 * The run file is `{ "suiteId": "...", ...runConfig }`. A budget is required,
 * exactly as in the API. Local only: it opens the SQLite store through the
 * server runtime, then drives the run with the in-process scheduler.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { runConfigSchema } from "../server/bench/core/schemas";
import { compareCandidates } from "../server/bench/compare";
import { getRuntime } from "../server/runtime";

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const [command, ...rest] = argv;
  if (!command || command === "--help" || command === "-h") {
    usage();
    return;
  }

  const runtime = getRuntime();
  await runtime.ready;

  switch (command) {
    case "run":
      return run(rest);
    case "status":
      return status(rest);
    case "compare":
      return compare(rest);
    case "report":
      return report(rest);
    case "export":
      return exportRun(rest);
    case "labels":
      return labels(rest);
    default:
      console.error(`Unknown command "${command}".`);
      usage();
      process.exit(2);
  }
}

async function run(args: string[]): Promise<void> {
  const path = args.find((arg) => !arg.startsWith("--"));
  if (!path) fail("Usage: npm run bench -- run <run.json>");
  if (!existsSync(path)) fail(`No run file at ${path}.`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    fail(`${path} is not valid JSON.`);
  }
  const record = parsed as Record<string, unknown>;
  const { suiteId, ...rest } = record;
  delete rest.dryRun;
  if (typeof suiteId !== "string" || !suiteId) fail("The run file needs a suiteId.");

  const config = runConfigSchema.safeParse({ ...rest, suiteId });
  if (!config.success) {
    fail(`Invalid run config at ${config.error.issues[0]?.path.join(".") || "root"}: ${config.error.issues[0]?.message}`);
  }

  const runtime = getRuntime();
  const run = await runtime.engine.createRun({ suiteId, config: config.data });
  const started = run.status === "ready" ? await runtime.engine.start(run.id) : run;
  console.log(`Started ${started.id} (${config.data.candidates.length} candidates, budget $${config.data.budgetUsd}).`);
  await runtime.scheduler.kick(started.id);
  await runtime.scheduler.drain();
  const finished = (await runtime.bench.getRun(started.id)) ?? started;
  console.log(`Status: ${finished.status}${finished.stoppedAtBudget ? " (stopped at the budget)" : ""}.`);
  console.log(`Spend: $${(finished.spendPico / 1_000_000_000_000).toFixed(4)}.`);
  if (finished.summary) console.log(JSON.stringify(finished.summary, null, 2));
}

async function status(args: string[]): Promise<void> {
  const id = args.find((arg) => !arg.startsWith("--"));
  if (!id) fail("Usage: npm run bench -- status <runId>");
  const runtime = getRuntime();
  const run = await runtime.bench.getRun(id);
  if (!run) fail(`Unknown benchmark ${id}.`);
  console.log(JSON.stringify({ run, counts: await runtime.bench.countItems(id) }, null, 2));
}

async function compare(args: string[]): Promise<void> {
  const [id, a, b] = args.filter((arg) => !arg.startsWith("--"));
  if (!id || !a || !b) fail("Usage: npm run bench -- compare <runId> <a> <b>");
  const runtime = getRuntime();
  const run = await runtime.bench.getRun(id);
  if (!run) fail(`Unknown benchmark ${id}.`);
  const comparison = compareCandidates({
    items: await runtime.bench.listRunItems(id),
    tasks: await runtime.bench.listTasks(run.suiteId),
    a,
    b,
    seed: run.config.sampleSeed,
  });
  if (!comparison) fail("These candidates have no tasks in common.");
  console.log(JSON.stringify(comparison, null, 2));
}

async function report(args: string[]): Promise<void> {
  const [id, router, baseline] = args.filter((arg) => !arg.startsWith("--"));
  if (!id || !router || !baseline) fail("Usage: npm run bench -- report <runId> <router> <baseline>");
  const runtime = getRuntime();
  const built = await runtime.engine.report(id, router, baseline);
  if (!built) fail("The router and baseline have no paired tasks.");
  console.log(JSON.stringify(built, null, 2));
}

async function exportRun(args: string[]): Promise<void> {
  const id = args.find((arg) => !arg.startsWith("--"));
  if (!id) fail("Usage: npm run bench -- export <runId> [--format json|csv] [--out file]");
  const format = valueFor(args, "--format") === "csv" ? "csv" : "json";
  const runtime = getRuntime();
  const run = await runtime.bench.getRun(id);
  if (!run) fail(`Unknown benchmark ${id}.`);
  const items = await runtime.bench.listRunItems(id);
  const text =
    format === "csv"
      ? toCsv(items)
      : JSON.stringify({ run, summary: run.summary, manifest: run.manifest, items }, null, 2);
  writeOrPrint(text, valueFor(args, "--out"), id, format === "csv" ? "csv" : "json");
}

async function labels(args: string[]): Promise<void> {
  const id = args.find((arg) => !arg.startsWith("--"));
  if (!id) fail("Usage: npm run bench -- labels <runId> [--out file]");
  const runtime = getRuntime();
  const run = await runtime.bench.getRun(id);
  if (!run) fail(`Unknown benchmark ${id}.`);
  const tasks = new Map((await runtime.bench.listTasks(run.suiteId)).map((task) => [task.id, task]));
  const rows = (await runtime.bench.listRunItems(id)).map((item) =>
    JSON.stringify({
      runId: run.id,
      taskId: item.taskId,
      category: tasks.get(item.taskId)?.category ?? null,
      scorer: tasks.get(item.taskId)?.scorer.kind ?? null,
      candidate: item.candidateKey,
      repeat: item.repeatIdx,
      state: item.state,
      score: item.score,
      servedModel: item.servedModel,
      endpointId: item.endpointId,
      providerServed: item.providerServed,
      tokensIn: item.tokensIn,
      tokensOut: item.tokensOut,
      costPico: item.costPico + item.judgeCostPico,
      error: item.error,
    }),
  );
  writeOrPrint(`${rows.join("\n")}\n`, valueFor(args, "--out"), id, "labels.jsonl");
}

function toCsv(items: readonly { taskId: string; candidateKey: string; repeatIdx: number; state: string; score: number | null; tokensIn: number | null; tokensOut: number | null; costPico: number; judgeCostPico: number; ttfbMs: number | null; totalMs: number | null; error: string | null }[]): string {
  const header = "taskId,candidate,repeat,state,score,tokensIn,tokensOut,costUsd,ttfbMs,totalMs,error";
  const rows = items.map((item) =>
    [
      item.taskId,
      item.candidateKey,
      item.repeatIdx,
      item.state,
      item.score ?? "",
      item.tokensIn ?? "",
      item.tokensOut ?? "",
      (item.costPico + item.judgeCostPico) / 1_000_000_000_000,
      item.ttfbMs ?? "",
      item.totalMs ?? "",
      item.error ?? "",
    ]
      .map((value) => {
        const text = String(value);
        return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
      })
      .join(","),
  );
  return `${[header, ...rows].join("\n")}\n`;
}

function writeOrPrint(text: string, out: string | undefined, runId: string, extension: string): void {
  if (!out) {
    process.stdout.write(text);
    return;
  }
  writeFileSync(out, text);
  console.log(`Wrote ${out} (${runId}.${extension}).`);
}

function valueFor(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
}

function usage(): void {
  console.log(
    [
      "Benchmark commands:",
      "  run <run.json>                     create, start and drive a run to the end",
      "  status <runId>                     run state and item counts",
      "  compare <runId> <a> <b>            paired comparison with a bootstrap interval",
      "  report <runId> <router> <baseline> routing report with oracle regret and Pareto",
      "  export <runId> [--format json|csv] [--out file]",
      "  labels <runId> [--out file]        per-item JSONL for router training",
    ].join("\n"),
  );
}

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}


main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
