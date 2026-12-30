/**
 * A second test for one skill: does a model notice that a maths draft lacks a value, and stay quiet
 * when it does not? Built from the GSM8K test questions (MIT) that the prompt test set does not use.
 * The messy wording is the prompt test set's, not the training data's. Work on `dev`; `final` is
 * for one last check of a finished model.
 *
 *   npx tsx training/towers/prompt-gap-set.ts build /mnt/d/router-data/gsm8k-test/test.jsonl
 *   OLLAMA_ORIGIN=http://127.0.0.1:11435 npx tsx training/towers/prompt-gap-set.ts run dev MODEL [plan|needs]
 *   npx tsx training/towers/prompt-gap-set.ts report dev
 *
 * `plan` uses the version 2 instructions and `needs` version 3's. LIMIT=n uses the first n problems.
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { FACT_SYSTEM } from "../../server/adapters/ollama-optimizer";
import { mcnemarExact } from "../../server/bench/stats/mcnemar";
import { messyDraft, PROMPT_SET, seeded, type PromptSet } from "./prompt-set-data";
import { FACT_NEEDS_SYSTEM, FACT_PLAN_SYSTEM, gaps, overlapTest, sentences } from "./prompt-train-data";

const SYSTEMS = { "": FACT_SYSTEM, plan: FACT_PLAN_SYSTEM, needs: FACT_NEEDS_SYSTEM };
const DIR = "training/data/exports/prompt-gap-set", SIZE = 120;
export interface GapTask { id: string; split: "dev" | "final"; complete: string; incomplete: string; omitted: string }
interface Reply { id: string; model: string; kind: "complete" | "incomplete"; asked: boolean; question: string | null; work: string | null }

/** One messy draft with every fact and one without a needed fact, or null when the problem has no such fact. */
export function gapTask(id: string, question: string, answer: string, split: GapTask["split"]): GapTask | null {
  const clean = question.replace(/\s+/g, " ").trim(), parts = sentences(clean);
  const asks = parts.filter((part) => part.includes("?"));
  const options = gaps(clean, answer.split("####")[0]!);
  // The request has to stand alone, so that it can move without taking a fact along.
  if (asks.length !== 1 || /\d/.test(asks[0]!) || parts.length < 4 || !options.length) return null;
  const gap = options[Math.floor(seeded(`gap-set:${id}`)() * options.length)]!;
  const facts = parts.filter((part) => part !== asks[0]);
  return { id, split, omitted: gap.omitted, complete: messyDraft([asks[0]!, ...facts], "", `${id}/complete`), incomplete: messyDraft([asks[0]!, ...facts.filter((part) => part !== gap.omitted)], "", `${id}/incomplete`) };
}

const readLines = <T>(file: string): T[] => existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as T) : [];
const text = { anyOf: [{ type: "string" }, { type: "null" }] };
const format = { type: "object", properties: { work: { type: "string" }, unstated: text, question: text }, required: ["work", "unstated", "question"], additionalProperties: false };

function build(source: string): void {
  const used = overlapTest((JSON.parse(readFileSync(join(PROMPT_SET, "dataset.json"), "utf8")) as PromptSet).tasks.map((task) => task.clear));
  const tasks: GapTask[] = [], count = { dev: 0, final: 0 };
  readLines<{ question: string; answer: string }>(source).forEach((row, at) => {
    const id = `gsm8k-test/${at}`, split = createHash("sha256").update(id).digest()[0]! % 2 ? "final" as const : "dev" as const;
    if (count[split] >= SIZE || used(row.question)) return;
    const task = gapTask(id, row.question, row.answer, split);
    if (task) { tasks.push(task); count[split]++; }
  });
  mkdirSync(DIR, { recursive: true });
  const body = JSON.stringify(tasks);
  writeFileSync(join(DIR, "tasks.json"), body);
  console.log(count, "sha256", createHash("sha256").update(body).digest("hex").slice(0, 16));
}

async function run(tasks: GapTask[], model: string, variant: keyof typeof SYSTEMS): Promise<void> {
  const origin = process.env.OLLAMA_ORIGIN ?? "http://127.0.0.1:11434";
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) throw new Error("OLLAMA_ORIGIN must be a loopback origin.");
  const file = join(DIR, "replies.jsonl"), name = model + (variant && `+${variant}`);
  const done = new Set(readLines<Reply>(file).map((row) => `${row.id}\n${row.model}\n${row.kind}`));
  const jobs = tasks.flatMap((task) => (["complete", "incomplete"] as const).map((kind) => ({ task, kind }))).filter(({ task, kind }) => !done.has(`${task.id}\n${name}\n${kind}`));
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      const response = await fetch(`${origin}/api/chat`, { method: "POST", signal: AbortSignal.timeout(280_000), body: JSON.stringify({
        model, stream: false, think: false, format, keep_alive: "5m", options: { temperature: 0, seed: 0, num_ctx: 4096, num_predict: 700 },
        messages: [{ role: "system", content: SYSTEMS[variant] }, { role: "user", content: JSON.stringify({ prompt: job.task[job.kind] }) }] }) });
      if (!response.ok) throw new Error(`Ollama answered ${response.status}.`);
      let reply: { work?: string; unstated?: string | null; question?: string | null } = {};
      // A reply that was cut off asks nothing, as in the live optimizer.
      try { reply = JSON.parse((await response.json() as { message: { content: string } }).message.content) as typeof reply; } catch { /* counted as no question */ }
      const asked = Boolean(reply.unstated && reply.unstated !== "null" && reply.question && reply.question !== "null");
      appendFileSync(file, `${JSON.stringify({ id: job.task.id, model: name, kind: job.kind, asked, question: asked ? reply.question! : null, work: reply.work ?? null } satisfies Reply)}\n`);
    }
  }));
}

function report(tasks: GapTask[]): void {
  const ids = new Set(tasks.map(({ id }) => id)), rows = readLines<Reply>(join(DIR, "replies.jsonl")).filter(({ id }) => ids.has(id));
  const models = [...new Set(rows.map(({ model }) => model))];
  const right = (model: string, kind: Reply["kind"]) => new Map(rows.filter((row) => row.model === model && row.kind === kind).map((row) => [row.id, row.asked === (kind === "incomplete")]));
  for (const model of models) for (const kind of ["incomplete", "complete"] as const) {
    const own = right(model, kind), first = right(models[0]!, kind), good = [...own.values()].filter(Boolean).length;
    const won = [...own].filter(([id, ok]) => ok && first.get(id) === false).length, lost = [...own].filter(([id, ok]) => !ok && first.get(id)).length;
    console.log(`${model.padEnd(28)} ${kind.padEnd(11)} asked ${kind === "incomplete" ? good : own.size - good} of ${own.size}${model === models[0] ? "" : `; against ${models[0]}: ${won} won, ${lost} lost, p ${mcnemarExact(won, lost).toFixed(3)}`}`);
  }
}

async function main(): Promise<void> {
  const [command, split = "", model = "", variant = ""] = process.argv.slice(2);
  if (command === "build") return build(split || "/mnt/d/router-data/gsm8k-test/test.jsonl");
  const tasks = (JSON.parse(readFileSync(join(DIR, "tasks.json"), "utf8")) as GapTask[]).filter((task) => task.split === split).slice(0, Number(process.env.LIMIT ?? Infinity));
  if (!tasks.length) throw new Error("Usage: prompt-gap-set.ts <build|run|report> <dev|final> [model] [plan|needs]");
  if (command === "run") {
    if (!(variant in SYSTEMS)) throw new Error("Instructions are plan, needs or left out.");
    await run(tasks, model, variant as keyof typeof SYSTEMS);
  }
  report(tasks);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
