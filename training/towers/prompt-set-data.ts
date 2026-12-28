/**
 * The prompt-improvement test set: tasks with checkable answers, each as a clear prompt and as
 * weak drafts. Built from Microsoft's Lost in Conversation (CDLA Permissive 2.0), whose
 * people-checked fragments say what the clear prompt says in loose user wording.
 *
 *   npx tsx training/towers/prompt-set-data.ts /mnt/d/router-data/prompt-set/lic/data.json
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

export const PROMPT_SET = "training/data/exports/prompt-set";
export const PROMPT_SOURCE_SHA256 = "692d588c17c878dce1593c816e0d755582b6e73ae0f6c2fb5148defab2082b9f";

export type PromptKind = "math" | "actions" | "code";
/** loose: every fact, as fragments. messy: the same with the request buried, small talk and typos. missing: one needed fact left out. */
export type DraftKind = "loose" | "messy" | "missing";
export type PromptCheck =
  | { type: "number"; expected: number }
  | { type: "calls"; expected: Record<string, unknown>[] }
  | { type: "tests"; name: string; code: string | null; cases: { input: string; output: string }[] };
export interface PromptTask {
  id: string; kind: PromptKind; split: "dev" | "test"; clear: string;
  drafts: { loose: string; messy: string; missing: string | null };
  /** The fact left out of `missing`: what a user would answer when asked. */
  omitted: string | null;
  /** Sent the same way with every version, so a draft never loses points for an unstated answer format. */
  system: string; check: PromptCheck;
}
export interface PromptSet { schema: 1; sourceSha256: string; tasks: PromptTask[] }

const shards = z.array(z.object({ shard: z.string() })).min(2);
const cases = z.string().transform((text) => z.array(z.object({ input: z.string(), output: z.string(), testtype: z.string() })).parse(JSON.parse(text)));
const base = { task_id: z.string(), shards };
const rowSchema = z.union([
  z.object({ ...base, task: z.literal("math"), question: z.string(), answer: z.string() }),
  z.object({ ...base, task: z.literal("actions"), function: z.array(z.unknown()), fully_specified_question: z.array(z.array(z.object({ content: z.string() }))), reference_answer: z.array(z.record(z.string(), z.unknown())) }),
  z.object({ ...base, task: z.literal("code"), prompt: z.string().optional(), question_content: z.string().optional(), starter_code: z.string().optional(), test: z.string().optional(), public_test_cases: cases, metadata: z.object({ func_name: z.string().optional() }) }),
]);
type Row = z.infer<typeof rowSchema>;

const hash = (text: string) => createHash("sha256").update(`prompt-set.v1:${text}`).digest();
/** Repeatable numbers in [0, 1), from a text seed. */
export function seeded(seed: string): () => number {
  let at = 0;
  return () => hash(`${seed}:${at++}`).readUInt32BE() / 2 ** 32;
}

const OPENERS = ["hey so i need some help with something", "ok quick one, sorry if this is all over the place", "hi! been stuck on this all morning", "so basically here is what i have", "hello, not sure how to put this but"];
const ASIDES = ["my coffee went cold while i was typing this lol", "anyway", "sorry im on my phone", "my colleague thinks this is easy but whatever", "hope that makes sense", "what else, hmm", "the weather is awful here today by the way", "ok where was i"];
const CLOSERS = ["thanks!!", "thx in advance", "let me know", "ok thats it i think", "cheers"];

/** Swaps two inner letters in some plain words. Words in `keep`, names, numbers, quotes and code stay as they are. */
export function addTypos(text: string, keep: string, random: () => number): string {
  const safe = keep.toLowerCase();
  return text.replace(/(["'`])[^"'`]*\1|\S+/g, (word) => {
    if (!/^[a-z]{5,}[,.?]?$/.test(word) || safe.includes(word.replace(/[,.?]$/, "")) || random() > 0.2) return word;
    const at = 1 + Math.floor(random() * (word.replace(/[,.?]$/, "").length - 3));
    return word.slice(0, at) + word[at + 1] + word[at] + word.slice(at + 2);
  });
}

const tidy = (text: string) => text.trim().replace(/\.$/, "");
const loose = (parts: readonly string[]) => parts.map(tidy).join(". ");

export function messyDraft(parts: readonly string[], keep: string, seed: string, bury = true): string {
  const random = seeded(seed);
  const pick = (options: readonly string[]) => options[Math.floor(random() * options.length)]!;
  // The facts keep their order, because steps can depend on it. Only the request moves, and not
  // where later facts point back to it ("make it for 4 people").
  const [request, ...facts] = parts.map(tidy);
  const lines = facts.map((fact) => addTypos(fact, keep, random));
  lines.splice(bury ? 1 + Math.floor(random() * lines.length) : 0, 0, addTypos(request!, keep, random));
  const first = Math.floor(random() * ASIDES.length);
  lines.splice(1 + Math.floor(random() * (lines.length - 1)), 0, ASIDES[first]!);
  lines.splice(1 + Math.floor(random() * (lines.length - 1)), 0, ASIDES[(first + 3) % ASIDES.length]!);
  return [pick(OPENERS), ...lines, pick(CLOSERS)].reduce((text, line) => text + pick([" ", ", ", " and ", "... ", "\n"]) + line);
}

const NUMBER = /\d+(?:[.,]\d+)*/g;
/** A fact whose number appears nowhere else, so the task cannot be answered without it. */
export function neededFact(parts: readonly string[]): number | null {
  for (let at = parts.length - 1; at > 0; at--) {
    const others: string[] = parts.filter((_, other) => other !== at).join(" ").match(NUMBER) ?? [];
    if ((parts[at]!.match(NUMBER) ?? []).some((value) => !others.includes(value))) return at;
  }
  return null;
}

const SYSTEMS = {
  math: "Answer the user's question. End with one line in the form \"Answer: <number>\".",
  actions: (tools: unknown) => `Do what the user asks by calling these functions:\n${JSON.stringify(tools)}\nReply with only a JSON list of calls, each {"name": "<function>", "arguments": {...}}.`,
  code: (line: string) => `Write Python for what the user asks. Reply with one \`\`\`python code block that defines this function, with no example calls: ${line}`,
};

/** The function's name and inputs. The fragments leave them out, and no rewrite could guess them. */
function signature(row: Extract<Row, { task: "code" }>): { name: string; line: string } {
  const name = row.metadata.func_name;
  const line = [...`${row.prompt ?? ""}\n${row.starter_code ?? ""}`.matchAll(/^[ \t]*(def (\w+)\([^\n]*)$/gm)].filter((match) => match[2] === name).at(-1)?.[1];
  if (!name || !line) throw new Error(`No function signature for ${row.task_id}.`);
  return { name, line: line.trim().replace("(self, ", "(").replace(/:$/, "") };
}

export function buildTask(row: Row): PromptTask {
  const parts = row.shards.map(({ shard }) => shard);
  const id = row.task_id.replace(/^sharded-/, "");
  const keep = row.task === "math" ? "" : row.task === "actions" ? JSON.stringify([row.function, row.reference_answer]) : JSON.stringify([row.test, row.public_test_cases]);
  const bury = row.task !== "actions";
  const left = row.task === "code" ? null : neededFact(parts);
  const rest = left === null ? null : parts.filter((_, at) => at !== left);
  const common = {
    id, kind: row.task, split: hash(id)[0]! % 2 ? "test" as const : "dev" as const,
    drafts: { loose: loose(parts), messy: messyDraft(parts, keep, id, bury), missing: rest && rest.length > 1 ? messyDraft(rest, keep, id, bury) : null },
    omitted: rest && rest.length > 1 ? tidy(parts[left!]!) : null,
  };
  if (row.task === "math") return { ...common, clear: row.question, system: SYSTEMS.math, check: { type: "number", expected: Number(row.answer.split("####")[1]!.replaceAll(",", "").trim()) } };
  if (row.task === "actions") return { ...common, clear: row.fully_specified_question[0]![0]!.content, system: SYSTEMS.actions(row.function), check: { type: "calls", expected: row.reference_answer } };
  const { name, line } = signature(row);
  return { ...common, clear: (row.prompt ?? row.question_content)!.trim(), system: SYSTEMS.code(line), check: { type: "tests", name, code: row.test ?? null, cases: row.public_test_cases.map(({ input, output }) => ({ input, output })) } };
}

function main(): void {
  const text = readFileSync(process.argv[2] ?? "/mnt/d/router-data/prompt-set/lic/data.json");
  const sourceSha256 = createHash("sha256").update(text).digest("hex");
  if (sourceSha256 !== PROMPT_SOURCE_SHA256) throw new Error(`The source changed: ${sourceSha256}`);
  const rows = (JSON.parse(text.toString("utf8")) as { task: string }[]).filter(({ task }) => /^(?:math|actions|code)$/.test(task));
  const tasks = rows.map((row) => buildTask(rowSchema.parse(row))).sort((a, b) => a.id.localeCompare(b.id));
  const body = JSON.stringify({ schema: 1, sourceSha256, tasks } satisfies PromptSet);
  mkdirSync(PROMPT_SET, { recursive: true });
  writeFileSync(join(PROMPT_SET, "dataset.json"), body);
  for (const split of ["dev", "test"] as const) console.log(split, ...(["math", "actions", "code"] as const).map((kind) => { const own = tasks.filter((task) => task.split === split && task.kind === kind); return `${kind} ${own.length} (${own.filter((task) => task.omitted).length} with a missing draft)`; }));
  console.log("sha256", createHash("sha256").update(body).digest("hex"));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
