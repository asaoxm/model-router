/**
 * How often the app asks about a programming draft, with the app's own code (docs/asking-about-code.md):
 *
 *   OLLAMA_ORIGIN=http://127.0.0.1:11435 npx tsx training/towers/ask-code-run.ts dev|final <output.jsonl>
 *
 * Model calls are collected first and then made one model at a time, because two models don't fit in 8 GB
 * together. The rewrite itself is skipped: only the question matters here.
 * EDITOR_MODEL=qwen3.5:2b shows what someone without our own model gets.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createOllamaPromptOptimizer, TRAINED_MODEL } from "../../server/adapters/ollama-optimizer";
import { ASK_STUDY, cutDetail, describe, type AskTask, type CodeGap } from "./ask-study-data";
import { messyDraft } from "./prompt-set-data";
import { sentences } from "./prompt-train-data";

interface Item { id: string; kind: "gap" | "full" | "other" | "request"; draft: string; detail?: string }
const [split, output] = process.argv.slice(2);
if ((split !== "dev" && split !== "final") || !output) throw new Error("Usage: ask-code-run.ts dev|final <output.jsonl>");
const lines = (path: string) => readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, string>);
const rows = new Map((JSON.parse(readFileSync("/mnt/d/router-data/mbpp-sanitized/sanitized-mbpp.json", "utf8")) as { task_id: number; prompt: string }[]).map((row) => [row.task_id, describe(row.prompt)]));
const messy = (text: string, id: number) => messyDraft(sentences(text), "", `mbpp/${id}`);
const pair = (gap: CodeGap): Item[] => [
  { id: `mbpp/${gap.id}`, kind: "gap", draft: messy(cutDetail(rows.get(gap.id)!, gap), gap.id), detail: gap.tell },
  { id: `mbpp/${gap.id}`, kind: "full", draft: messy(rows.get(gap.id)!, gap.id) },
];

function items(): Item[] {
  if (split === "final") {
    const set = JSON.parse(readFileSync("fixtures/ask-code-final.json", "utf8")) as { gaps: CodeGap[]; complete: number[]; requests: string[] };
    return [...set.gaps.flatMap(pair), ...set.complete.map((id): Item => ({ id: `mbpp/${id}`, kind: "other", draft: messy(rows.get(id)!, id) })),
      ...set.requests.map((draft, at): Item => ({ id: `request-${at + 1}`, kind: "request", draft }))];
  }
  const used = new Set((JSON.parse(readFileSync(join(ASK_STUDY, "tasks.json"), "utf8")) as AskTask[]).filter((task) => task.set === "code" && task.split === "dev").map(({ id }) => id));
  return [...lines("training/towers/ask-study-gaps.jsonl").map((row) => row as unknown as CodeGap).filter(({ id }) => used.has(`mbpp/${id}`)).flatMap(pair),
    ...lines("fixtures/router-prompts.jsonl").filter(({ category }) => category === "code").map((row): Item => ({ id: row.id!, kind: "request", draft: row.text! })),
    ...lines("fixtures/recommend-cases.jsonl").filter((row) => row.split === "dev" && row.work !== "chat").map((row): Item => ({ id: row.id!, kind: "request", draft: row.prompt! }))];
}

const origin = process.env.OLLAMA_ORIGIN ?? "http://127.0.0.1:11434";
const answers = new Map<string, string>();
let collecting = "gate";
const wanted = new Map<string, { model: string; step: string }>();
/** Answers from what is known so far, and notes what is not. Unknown checks fail, which the app treats as "nothing to ask". */
const cached: typeof fetch = async (_url, init) => {
  const body = String(init!.body), { model, format } = JSON.parse(body) as { model: string; format: { properties: object } };
  const known = answers.get(body), step = "vagueWords" in format.properties ? "code" : "answerable" in format.properties ? "gate" : "rewrite";
  if (known) return new Response(known);
  if (step === collecting) wanted.set(body, { model, step });
  return new Response("not known yet", { status: 503 });
};
/** Whether the first check, which was there before, already asks. */
const gateAsks = (draft: string) => [...answers].some(([body, reply]) => {
  const { messages, format } = JSON.parse(body) as { messages: { content: string }[]; format: { properties: object } };
  return "answerable" in format.properties && messages[1]!.content === JSON.stringify({ prompt: draft })
    && !(JSON.parse((JSON.parse(reply) as { message: { content: string } }).message.content) as { answerable: boolean }).answerable;
});
const all = items();
const ask = (item: Item) => createOllamaPromptOptimizer({ fetchImpl: cached })({ prompt: item.draft }, undefined, { model: process.env.EDITOR_MODEL ?? TRAINED_MODEL });
const started = Date.now();
for (const step of ["gate", "code"]) {
  collecting = step;
  for (const item of all) await ask(item);
  const queue = [...wanted].filter(([, entry]) => entry.step === step).map(([body]) => body);
  await Promise.all([0, 1, 2, 3].map(async () => {
    for (let body = queue.shift(); body; body = queue.shift()) {
      const reply = await fetch(`${origin}/api/chat`, { method: "POST", body, signal: AbortSignal.timeout(120_000) });
      if (!reply.ok) throw new Error(`Ollama answered ${reply.status}`);
      answers.set(body, await reply.text());
      wanted.delete(body);
    }
  }));
  console.log(step, ((Date.now() - started) / 1000).toFixed(0), "s");
}
const results = [];
for (const item of all) {
  const { clarifyingQuestion } = await ask(item);
  results.push({ ...item, question: clarifyingQuestion, by: clarifyingQuestion ? (gateAsks(item.draft) ? "gate" : "code") : null });
}
writeFileSync(output, results.map((row) => `${JSON.stringify(row)}\n`).join(""));
for (const kind of ["gap", "full", "other", "request"]) {
  const own = results.filter((row) => row.kind === kind);
  if (own.length) console.log(kind, "asked", own.filter(({ question }) => question).length, "of", own.length, "| by the old first check", own.filter(({ by }) => by === "gate").length);
}
