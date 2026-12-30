/**
 * Does the prompt optimizer ask when an everyday request, not a sum, lacks something it can't do without?
 * Each hand-written request in fixtures/everyday-gaps.jsonl gives three drafts:
 *   complete    every detail, and a preference such as tone or length: don't ask
 *   missing     the needed detail is gone, but the draft still points at it: ask
 *   preference  only the preference is gone: don't ask, as the optimizer's rules say
 *
 *   OLLAMA_ORIGIN=http://127.0.0.1:11435 npx tsx training/towers/everyday-gaps.ts run dev MODEL [solve]
 *   npx tsx training/towers/everyday-gaps.ts report dev [questions]
 *
 * Without `solve` the whole optimizer runs, as in the app. `solve` runs only the step that looks for a
 * missing value, which the app keeps for calculations. EDITOR_TAG=+x saves replies under another name, to
 * compare two versions of the optimizer. `final` is for one last check of a finished change.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createOllamaPromptOptimizer, FACT_SYSTEM } from "../../server/adapters/ollama-optimizer";
import { mcnemarExact } from "../../server/bench/stats/mcnemar";

const DIR = "training/data/exports/everyday-gaps", REPLIES = join(DIR, "replies.jsonl");
export interface EverydayTask { id: string; split: "dev" | "final"; kind: "when" | "where" | "which" | "what"; needs: string; full: string; gap: string; extra: string }
export const DRAFTS = ["complete", "missing", "preference"] as const;
type Draft = (typeof DRAFTS)[number];
interface Reply { id: string; model: string; draft: Draft; question: string | null; rewrite: string | null; notes: string[] }

export function everydayDraft(task: EverydayTask, draft: Draft): string {
  const text = draft === "missing" ? task.gap : task.full;
  if (draft === "preference") return text;
  return `${text}${/[.!?]$/.test(text) ? "" : ","} ${task.extra}`;
}

export const readTasks = (): EverydayTask[] => readFileSync("fixtures/everyday-gaps.jsonl", "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as EverydayTask);
const readReplies = (): Reply[] => existsSync(REPLIES) ? readFileSync(REPLIES, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Reply) : [];

const text = { anyOf: [{ type: "string" }, { type: "null" }] };
const format = { type: "object", properties: { work: { type: "string" }, unstated: text, question: text }, required: ["work", "unstated", "question"], additionalProperties: false };
async function solve(origin: string, model: string, prompt: string): Promise<string | null> {
  const response = await fetch(`${origin}/api/chat`, { method: "POST", signal: AbortSignal.timeout(280_000), body: JSON.stringify({
    model, stream: false, think: false, format, keep_alive: "5m", options: { temperature: 0, seed: 0, num_ctx: 4096, num_predict: 700 },
    messages: [{ role: "system", content: FACT_SYSTEM }, { role: "user", content: JSON.stringify({ prompt }) }] }) });
  if (!response.ok) throw new Error(`Ollama answered ${response.status}.`);
  try {
    const { unstated, question } = JSON.parse((await response.json() as { message: { content: string } }).message.content) as { unstated: string | null; question: string | null };
    return unstated && unstated !== "null" && question && question !== "null" ? question : null;
  } catch { return null; } // A reply that was cut off asks nothing, as in the app.
}

async function run(tasks: EverydayTask[], model: string, onlySolve: boolean): Promise<void> {
  const origin = process.env.OLLAMA_ORIGIN ?? "http://127.0.0.1:11434", name = model + (process.env.EDITOR_TAG ?? "") + (onlySolve ? "+solve" : "");
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) throw new Error("OLLAMA_ORIGIN must be a loopback origin.");
  mkdirSync(DIR, { recursive: true });
  const done = new Set(readReplies().map((row) => `${row.id}\n${row.model}\n${row.draft}`));
  const jobs = tasks.flatMap((task) => DRAFTS.map((draft) => ({ task, draft }))).filter(({ task, draft }) => !done.has(`${task.id}\n${name}\n${draft}`));
  await Promise.all(Array.from({ length: 4 }, async () => {
    // One optimizer per worker: each refuses a second draft while it is busy.
    const optimize = createOllamaPromptOptimizer({ baseUrl: origin });
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      const prompt = everydayDraft(job.task, job.draft);
      const result = onlySolve ? { clarifyingQuestion: await solve(origin, model, prompt), optimizedPrompt: null, notes: [] } : await optimize({ prompt }, undefined, { model });
      const question = result.clarifyingQuestion ?? null;
      appendFileSync(REPLIES, `${JSON.stringify({ id: job.task.id, model: name, draft: job.draft, question, rewrite: question ? null : result.optimizedPrompt, notes: result.notes } satisfies Reply)}\n`);
    }
  }));
}

function report(tasks: EverydayTask[], questions: boolean): void {
  const byId = new Map(tasks.map((task) => [task.id, task])), rows = readReplies().filter(({ id }) => byId.has(id));
  const models = [...new Set(rows.map(({ model }) => model))];
  const right = (model: string) => new Map(rows.filter((row) => row.model === model).map((row) => [`${row.id}\n${row.draft}`, Boolean(row.question) === (row.draft === "missing")]));
  for (const model of models) {
    const own = rows.filter((row) => row.model === model), asked = (draft: Draft, kind?: string) => { const some = own.filter((row) => row.draft === draft && (!kind || byId.get(row.id)!.kind === kind)); return `${some.filter(({ question }) => question).length}/${some.length}`; };
    const mine = right(model), first = right(models[0]!), won = [...mine].filter(([key, ok]) => ok && first.get(key) === false).length, lost = [...mine].filter(([key, ok]) => !ok && first.get(key)).length;
    console.log(`${model.padEnd(28)} asked: missing ${asked("missing")} (${["when", "where", "which", "what"].map((kind) => `${kind} ${asked("missing", kind)}`).join(", ")}), complete ${asked("complete")}, preference ${asked("preference")}; right ${[...mine.values()].filter(Boolean).length}/${mine.size}${model === models[0] ? "" : `; against ${models[0]}: ${won} won, ${lost} lost, p ${mcnemarExact(won, lost).toFixed(3)}`}`);
  }
  if (questions) for (const row of rows.filter((item) => item.question || item.draft === "missing")) console.log(`\n${row.model} ${row.id} ${row.draft} [needs ${byId.get(row.id)!.needs}]\n  ${everydayDraft(byId.get(row.id)!, row.draft)}\n  -> ${row.question ?? `(no question) ${row.rewrite ?? ""}`}`);
}

async function main(): Promise<void> {
  const [command, split = "", third = "", mode = ""] = process.argv.slice(2), tasks = readTasks().filter((task) => task.split === split);
  if (!tasks.length || !["run", "report"].includes(command ?? "")) throw new Error("Usage: everyday-gaps.ts <run|report> <dev|final> [model] [solve]");
  if (command === "run") await run(tasks, third, mode === "solve");
  report(tasks, command === "report" && third === "questions");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
