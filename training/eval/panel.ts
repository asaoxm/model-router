import { z } from "zod";
import { parseCsvRows } from "../../server/bench/sources/parse";
import { sha256 } from "../data/curation";
import { AUTOBENCH } from "../data/sources";

const digest = z.string().regex(/^[a-f\d]{64}$/);
const textId = z.string().min(1);
const reference = z.object({
  dataset: textId, sourceId: textId,
  use: z.enum(["external-evaluation", "training", "regression"]),
});
const split = z.enum(["train", "development", "calibration", "final-test", "external-test", "regression"]);
const membership = z.object({ promptHash: digest, cluster: digest, split, references: z.array(reference).min(1) });

const freezeSchema = z.object({
  version: z.literal("routerlm-data-v1"),
  dataSha256: digest,
  catalog: z.object({ version: textId, snapshotSha256: digest, overlaySha256: digest }),
  sources: z.array(z.object({ dataset: textId, status: textId, license: z.string().nullable(), revision: z.string().nullable() })),
  candidates: z.array(z.object({ modelId: textId.nullable(), family: textId })),
  promptSplits: z.array(membership),
  modelFamilyFolds: z.record(textId, z.object({ family: textId, fold: z.number().int().min(0) })),
});

const corpusSchema = z.object({
  prompts: z.array(membership.extend({ text: textId })),
  outcomes: z.array(z.object({
    promptHash: digest, dataset: textId, modelId: textId, protocol: textId,
    labelClass: z.enum(["objective", "judge-score", "weak-affinity"]),
    score: z.number().min(0).max(1),
  })),
});

export type FrozenPrompt = z.infer<typeof corpusSchema>["prompts"][number];
export type FrozenOutcome = z.infer<typeof corpusSchema>["outcomes"][number];

export function verifyFreeze(files: { freeze: string; corpus: string; snapshot: string; overlay: string }) {
  const freeze = freezeSchema.parse(JSON.parse(files.freeze));
  if (sha256(files.corpus) !== freeze.dataSha256 || sha256(files.snapshot) !== freeze.catalog.snapshotSha256 ||
      sha256(files.overlay) !== freeze.catalog.overlaySha256) {
    throw new Error("Evaluation input does not match the data freeze. Rebuild it with pnpm routerlm:data.");
  }
  const corpus = corpusSchema.parse(JSON.parse(files.corpus));
  const splits = new Map(freeze.promptSplits.map((row) => [row.promptHash, row]));
  if (splits.size !== freeze.promptSplits.length || splits.size !== corpus.prompts.length) throw new Error("Invalid prompt memberships.");
  const promptHashes = new Set<string>();
  const clusters = new Map<string, string>();
  for (const { text, ...prompt } of corpus.prompts) {
    const hash = sha256(text.normalize("NFC").replace(/\r\n/g, "\n"));
    if (hash !== prompt.promptHash || promptHashes.has(hash) ||
        JSON.stringify(prompt) !== JSON.stringify(splits.get(hash))) throw new Error("Invalid prompt membership.");
    if (clusters.has(prompt.cluster) && clusters.get(prompt.cluster) !== prompt.split) throw new Error("A prompt cluster crosses splits.");
    promptHashes.add(hash);
    clusters.set(prompt.cluster, prompt.split);
  }
  if (corpus.outcomes.some((row) => !promptHashes.has(row.promptHash))) throw new Error("An outcome has no frozen prompt.");
  return { freeze, corpus };
}

export function autoBenchStrata(contents: string) {
  if (sha256(contents) !== AUTOBENCH.sha256["questions.csv"]) throw new Error("AutoBench questions checksum mismatch.");
  const [header = [], ...rows] = parseCsvRows(contents);
  const columns = ["prompt_id", "ddc_domain", "difficulty"].map((name) => header.indexOf(name));
  if (columns.includes(-1)) throw new Error("AutoBench question metadata is missing.");
  const [id, domain, difficulty] = columns as [number, number, number];
  return new Map(rows.map((row) => [row[id]!, { domain: row[domain]!, difficulty: row[difficulty]!, language: "English" }]));
}

export function indexScores(
  outcomes: readonly FrozenOutcome[],
  pool: ReadonlySet<string>,
): ReadonlyMap<string, Readonly<Record<string, number>>> {
  const indexed = new Map<string, Record<string, number>>();
  for (const row of outcomes) {
    if (!pool.has(row.modelId)) throw new Error("A scored model is outside the frozen evaluation pool.");
    const scores = indexed.get(row.promptHash) ?? Object.create(null) as Record<string, number>;
    if (Object.hasOwn(scores, row.modelId)) throw new Error("Ambiguous outcome for a prompt and model.");
    scores[row.modelId] = row.score;
    indexed.set(row.promptHash, scores);
  }
  return indexed;
}
