import { createHash } from "node:crypto";
import { z } from "zod";
import { canonicalJson } from "../../server/core/rng";
import { curateDataset, scrubPrompt, sha256 } from "../data/curation";
import type { ProxPanelRow } from "./prox-eval";

export const PROX_SOURCE = {
  repo: "gililior/mmlu-prox-eval-predictions",
  revision: "7ed529332cc75dfa3700ee35cbfb802d54f779a3",
  license: "CC-BY-4.0",
  upstream: "MMLU-ProX (MIT), original MMLU question lineage (MIT)",
  status: "offline-diagnostic",
} as const;
export const PROX_SUBJECTS = ["business", "economics", "history"] as const;
export type ProxSubject = typeof PROX_SUBJECTS[number];
export const PROX_MODELS = [
  ["google/gemma-3-4b-it", "google/gemma-3-4b-it"],
  ["google/gemma-3-12b-it", "google/gemma-3-12b-it"],
  ["google/gemma-3-27b-it", "google/gemma-3-27b-it"],
  ["meta-llama/Llama-3.1-8B-Instruct", "meta/llama-3.1-8b-instruct"],
  ["meta-llama/Llama-3.2-3B-Instruct", "meta/llama-3.2-3b-instruct"],
  ["openai/gpt-oss-20b", "openai/gpt-oss-20b"],
  ["Qwen/Qwen3.5-4B", "alibaba/qwen3.5-4b"],
  ["microsoft/Phi-4-mini-instruct", "microsoft/phi-4-mini-instruct"],
] as const;

const hex = z.string().regex(/^[a-f0-9]{64}$/);
const gitOid = z.string().regex(/^[a-f0-9]{40}$/);
const score = z.union([z.literal(0), z.literal(1)]);
const subjectSchema = z.enum(PROX_SUBJECTS);
const countsSchema = z.object({
  seen: z.number().int().positive(),
  heldLineage: z.number().int().nonnegative(),
  quarantined: z.number().int().nonnegative(),
});
export const proxBlobSchema = z.object({
  path: z.string(), oid: gitOid, sha256: hex, size: z.number().int().positive(),
});
export const proxRecordSchema = z.object({
  sourceId: z.number().int().nonnegative(),
  taskId: z.number().int().nonnegative(),
  lineage: z.string().startsWith("ori_mmlu-"),
  subject: subjectSchema,
  docHash: hex,
  promptHash: hex,
  targetHash: hex,
  prompt: z.string().min(1).max(6_000),
  score,
});
export const proxShardSchema = z.object({
  subject: subjectSchema,
  source: proxBlobSchema,
  taskHash: hex,
  counts: countsSchema,
  rows: z.array(proxRecordSchema),
});
type ProxRecord = z.infer<typeof proxRecordSchema>;
export type ProxShard = z.infer<typeof proxShardSchema>;

const optionFields = Object.fromEntries(Array.from({ length: 10 }, (_, index) => [
  `option_${index}`, z.string().nullable(),
]));
const publisherRow = z.object({
  exact_match: score, doc_hash: hex, prompt_hash: hex, target_hash: hex,
  doc: z.object({
    question_id: z.number().int().nonnegative(),
    question_id_src: z.number().int().nonnegative(),
    src: z.string(),
    category: subjectSchema,
    question: z.string(),
    ...optionFields,
  }),
});

export function verifyProxBlob(bytes: Uint8Array, file: { path: string; oid: string; size: number }) {
  const oid = createHash("sha1").update(`blob ${bytes.byteLength}\0`).update(bytes).digest("hex");
  if (bytes.byteLength !== file.size || oid !== file.oid) throw new Error(`Git blob did not match the published tree for ${file.path}.`);
  return { ...file, sha256: sha256(bytes) };
}

export function projectProxShard(text: string, subject: ProxSubject, expectedRows: number) {
  const lines = text.trimEnd().split("\n");
  if (lines.length !== expectedRows) throw new Error(`Published row count changed for ${subject}.`);
  const rows: ProxRecord[] = [];
  const sourceIds = new Set<number>();
  let heldLineage = 0;
  let quarantined = 0;
  for (const line of lines) {
    // Report only the source and the count if a publisher row is invalid.
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      throw new Error(`Invalid publisher JSONL for ${subject}.`);
    }
    const parsed = publisherRow.safeParse(raw);
    if (!parsed.success) throw new Error(`Invalid publisher score record for ${subject}.`);
    const row = parsed.data;
    const { doc } = row;
    if (doc.category !== subject || sourceIds.has(doc.question_id_src)) throw new Error(`Ambiguous source identity in ${subject}.`);
    sourceIds.add(doc.question_id_src);
    if (!doc.src.startsWith("ori_mmlu-")) {
      heldLineage++;
      continue;
    }
    const options = Object.entries(doc).filter(([key, value]) => /^option_\d$/.test(key) && value !== null)
      .map(([key, value]) => `${String.fromCharCode(65 + Number(key.at(-1)))}. ${value}`);
    const question = doc.question.trim();
    const prompt = `${question}\n\n${options.join("\n")}\n\nReply with the option letter.`;
    if (!question || options.length < 2 || prompt.length > 6_000 || scrubPrompt(prompt).changed) {
      quarantined++;
      continue;
    }
    rows.push({ sourceId: doc.question_id_src, taskId: doc.question_id, lineage: doc.src, subject,
      docHash: row.doc_hash, promptHash: row.prompt_hash, targetHash: row.target_hash, prompt, score: row.exact_match });
  }
  return { counts: { seen: lines.length, heldLineage, quarantined }, rows };
}

export interface ModelProxPanel {
  modelId: string;
  shards: readonly ProxShard[];
}

function sourceIdentity(row: ProxRecord) {
  return `${row.subject}/${row.sourceId}`;
}

function questionSignature(row: ProxRecord) {
  return canonicalJson([row.taskId, row.lineage, row.docHash, row.promptHash, row.targetHash, row.prompt]);
}

export function combineProxPanels(panels: readonly ModelProxPanel[], excluded: readonly string[]) {
  if (panels.length < 2 || new Set(panels.map(({ modelId }) => modelId)).size !== panels.length) {
    throw new Error("Published comparison needs distinct model panels.");
  }
  const columns = panels.map(({ shards }) => {
    const rows = shards.flatMap((shard) => shard.rows);
    const related = new Map(rows.map((row) => [sourceIdentity(row), row]));
    if (related.size !== rows.length) throw new Error("Multiple published scores for one model and original question.");
    return related;
  });
  const allIds = new Set(columns.flatMap((rows) => [...rows.keys()]));
  let incomplete = 0;
  let changed = 0;
  const matched = [];
  for (const id of [...allIds].sort()) {
    const observations = columns.map((rows) => rows.get(id));
    const first = observations[0];
    if (!first || observations.some((row) => row === undefined)) {
      incomplete++;
      continue;
    }
    const signature = questionSignature(first);
    if (observations.some((row) => questionSignature(row!) !== signature)) {
      changed++;
      continue;
    }
    matched.push({ id, data: first, scores: Object.fromEntries(panels.map(({ modelId }, index) => [modelId, observations[index]!.score])) });
  }
  const curated = curateDataset([
    ...matched.map(({ id, data }) => ({ dataset: "published", sourceId: id, text: data.prompt, use: "training" as const })),
    ...excluded.map((text, index) => ({ dataset: "previous", sourceId: String(index), text, use: "external-evaluation" as const })),
  ], []);
  const excludedClusters = new Set(curated.prompts.filter(({ split }) => split === "external-test").map(({ cluster }) => cluster));
  const clusters = new Map(curated.prompts.flatMap(({ cluster, references }) =>
    references.filter(({ dataset }) => dataset === "published").map(({ sourceId }) => [sourceId, cluster] as const)));
  const kept = new Set<string>();
  let excludedOverlap = 0;
  let deduplicated = 0;
  const rows: ProxPanelRow[] = [];
  for (const { id, data, scores } of matched) {
    const cluster = clusters.get(id);
    if (!cluster || excludedClusters.has(cluster)) {
      excludedOverlap++;
      continue;
    }
    if (kept.has(cluster)) {
      deduplicated++;
      continue;
    }
    kept.add(cluster);
    const fold = Number.parseInt(sha256(`routerlm-prox-v1:${cluster}`).slice(0, 8), 16) % 100;
    const split = fold < 70 ? "train" : fold < 90 ? "development" : "sealed";
    rows.push({ id, cluster, subject: data.subject, prompt: data.prompt, split, scores: split === "sealed" ? {} : scores });
  }
  return {
    rows,
    coverage: { candidateQuestions: allIds.size, matched: matched.length, incomplete, changed, excludedOverlap, deduplicated,
      admitted: rows.length, completeProjectedScores: rows.length * panels.length,
      trainAndDevelopmentScores: rows.filter(({ split }) => split !== "sealed").length * panels.length },
  };
}
