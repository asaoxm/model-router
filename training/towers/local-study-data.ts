import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { parseCsvRows } from "../../server/bench/sources/parse";
import { canonicalJson, createRng, hashString } from "../../server/core/rng";
import { curateDataset, sha256 } from "../data/curation";
import {
  mapPublicRow, PUBLIC_SOURCES, publicDevelopmentTaskSchema, type PublicDevelopmentTask,
  type PublicDevelopmentManifest, type PublicSource,
} from "./public-development";

export const LOCAL_STUDY_DIRECTORY = "training/data/exports/routerlm-local-study";
export const LOCAL_STUDY_PROTOCOL = "routerlm-local-study-v1";
export const LOCAL_STUDY_SEED = 42780129;
const quotas = { train: 48, development: 24 } as const;
const CACHE = "training/data/cache/routerlm-local-study";
const ARTIFACTS = {
  "gsm8k-train": ["openai/grade-school-math", "3101c7d5072418e28b9008a6636bde82a006892c", "grade_school_math/data/train.jsonl", 7_473, "17f347dc51477c50d4efb83959dbb7c56297aba886e5544ee2aaed3024813465"],
  "gsm8k-test": ["openai/grade-school-math", "3101c7d5072418e28b9008a6636bde82a006892c", "grade_school_math/data/test.jsonl", 1_319, "3730d312f6e3440559ace48831e51066acaca737f6eabec99bccb9e4b3c39d14"],
  "banking77-train": ["PolyAI-LDN/task-specific-datasets", "57ec275d8078af65b7731c2a98be812d844a6d6b", "banking_data/train.csv", 10_003, "b06e26ac675513959a63135f11b94ea7786ed02da65db93a5650d8838cbc664b"],
  "banking77-test": ["PolyAI-LDN/task-specific-datasets", "57ec275d8078af65b7731c2a98be812d844a6d6b", "banking_data/test.csv", 3_080, "d12d6e3bc4c3103966ae786dc435913c0c563dfa328f5a3646d0e62cfeeb474d"],
  "banking77-categories": ["PolyAI-LDN/task-specific-datasets", "57ec275d8078af65b7731c2a98be812d844a6d6b", "banking_data/categories.json", 77, "53261da888122daf2d120d925458631d9619e15d82e56052e7a42e535ce32b63"],
  "squad-train": ["rajpurkar/SQuAD-explorer", "eee5fdbf62f8613a7812b03419e6b29617b74fd1", "dataset/train-v1.1.json", 87_599, "3527663986b8295af4f7fcdff1ba1ff3f72d07d61a20f487cb238a6ef92fd955"],
  "squad-validation": ["rajpurkar/SQuAD-explorer", "eee5fdbf62f8613a7812b03419e6b29617b74fd1", "dataset/dev-v1.1.json", 10_570, "95aa6a52d5d6a735563366753ca50492a658031da74f301ac5238b03966972c9"],
} as const;
type Artifact = keyof typeof ARTIFACTS;
const shaSchema = z.string().regex(/^[a-f0-9]{64}$/);
const publisherSplit = z.enum(["train", "test", "validation"]);
export type PublisherSplit = z.infer<typeof publisherSplit>;
const taskSchema = publicDevelopmentTaskSchema.extend({
  split: z.enum(["train", "development"]), publisherSplit, cluster: shaSchema,
});
export type LocalStudyTask = z.infer<typeof taskSchema>;
type Candidate = Omit<LocalStudyTask, "cluster">;
const artifactSchema = z.object({ url: z.url(), revision: z.string().regex(/^[a-f0-9]{40}$/), sourceRows: z.number().int().positive(), sha256: shaSchema });
const sourceSchema = z.object({
  key: taskSchema.shape.source, dataset: z.string(), config: z.string(), revision: z.string(),
  license: z.string(), attribution: z.string(), url: z.url(),
  splits: z.array(artifactSchema.extend({ split: publisherSplit })).length(2),
  categoryArtifact: artifactSchema.optional(),
});
const manifestSchema = z.object({
  version: z.literal(LOCAL_STUDY_PROTOCOL), seed: z.literal(LOCAL_STUDY_SEED), datasetSha256: shaSchema,
  excludedDatasetSha256: shaSchema, tasks: z.array(taskSchema), sources: z.array(sourceSchema).length(PUBLIC_SOURCES.length),
});
type LocalStudyManifest = z.infer<typeof manifestSchema>;
export const heldOutSplit = (key: PublicSource["key"]): PublisherSplit => key === "squad" ? "validation" : "test";
export const artifactFor = (key: PublicSource["key"], split: PublisherSplit): Artifact => {
  if (key === "squad") return split === "train" ? "squad-train" : "squad-validation";
  return split === "train" ? `${key}-train` : `${key}-test`;
};

export function artifactInfo(artifact: Artifact) {
  const [repo, revision, path, sourceRows, expectedSha] = ARTIFACTS[artifact];
  return { url: `https://raw.githubusercontent.com/${repo}/${revision}/${path}`, revision, sourceRows, sha256: expectedSha };
}

export async function artifactBytes(artifact: Artifact): Promise<Buffer> {
  const path = join(CACHE, artifact);
  const info = artifactInfo(artifact);
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    const response = await fetch(info.url, { signal: AbortSignal.timeout(45_000), redirect: "error" });
    if (!response.ok) throw new Error(`Publisher returned HTTP ${response.status} for ${artifact}.`);
    bytes = Buffer.from(await response.arrayBuffer());
    if (sha256(bytes) !== info.sha256) throw new Error(`Publisher file checksum changed for ${artifact}.`);
    await mkdir(CACHE, { recursive: true });
    await writeFile(path, bytes, { flag: "wx" });
  }
  if (sha256(bytes) !== info.sha256) throw new Error(`Cached checksum changed for ${artifact}.`);
  return bytes;
}

export function sourceFamily(task: Pick<PublicDevelopmentTask, "source" | "family" | "prompt" | "scorer">) {
  if (task.source !== "banking77" || task.scorer.kind !== "exact") return task.family;
  const option = `${task.scorer.expected}. `;
  const label = task.prompt.split("\n").find((line) => line.startsWith(option))?.slice(option.length);
  if (!label) throw new Error("BANKING77 task is missing the expected category.");
  return `banking77/intent/${label}`;
}

export function readLocalStudy(json: string, previous: PublicDevelopmentManifest): LocalStudyManifest {
  const manifest = manifestSchema.parse(JSON.parse(json));
  const { tasks, sources, excludedDatasetSha256 } = manifest;
  if (excludedDatasetSha256 !== previous.datasetSha256 ||
      manifest.datasetSha256 !== sha256(canonicalJson({ tasks, sources, excludedDatasetSha256 }))) {
    throw new Error("Local study dataset or exclusion checksum changed.");
  }
  const families = new Map(previous.tasks.map((task) => [sourceFamily(task), "excluded"]));
  const clusters = new Set<string>();
  const taskIds = new Set<string>();
  for (const task of tasks) {
    const split = task.split === "train" ? "train" : heldOutSplit(task.source);
    const id = `local-study/${task.source}/${split}/${task.rowIndex}`;
    if (task.id !== id || task.publisherSplit !== split || taskIds.has(id) || clusters.has(task.cluster) ||
        (families.has(task.family) && families.get(task.family) !== task.split)) {
      throw new Error("Invalid or overlapping local study sample.");
    }
    taskIds.add(id);
    clusters.add(task.cluster);
    families.set(task.family, task.split);
  }
  for (const [index, source] of PUBLIC_SOURCES.entries()) {
    const { splits, categoryArtifact, ...facts } = sources[index]!;
    const splitNames = ["train", heldOutSplit(source.key)] as const;
    const expectedSplits = splitNames.map((split) => ({ ...artifactInfo(artifactFor(source.key, split)), split }));
    if (canonicalJson(facts) !== canonicalJson(source) || canonicalJson(splits) !== canonicalJson(expectedSplits) ||
        (source.key === "banking77" ? !categoryArtifact ||
          canonicalJson(categoryArtifact) !== canonicalJson(artifactInfo("banking77-categories")) : categoryArtifact !== undefined) ||
        Object.entries(quotas).some(([split, count]) =>
          tasks.filter((task) => task.source === source.key && task.split === split).length !== count)) {
      throw new Error("Invalid local study provenance or split coverage.");
    }
  }
  return manifest;
}

const squadSchema = z.object({ version: z.literal("1.1"), data: z.array(z.object({
  title: z.string(), paragraphs: z.array(z.object({
    context: z.string(), qas: z.array(z.object({ question: z.string(), answers: z.array(z.object({ text: z.string() })) })),
  })),
})) });

export function publisherRows(key: PublicSource["key"], text: string, categories: readonly string[]): Record<string, unknown>[] {
  if (key === "gsm8k") {
    return text.trim().split(/\r?\n/).map((row) => {
      const result = z.object({ question: z.string(), answer: z.string() }).parse(JSON.parse(row));
      return { question: result.question, answer: result.answer };
    });
  }
  if (key === "banking77") {
    const [header, ...rows] = parseCsvRows(text);
    if (header?.join(",") !== "text,category") throw new Error("BANKING77 publisher columns changed.");
    return rows.map(([text, label]) => ({ text, label: categories.indexOf(label ?? "") }));
  }
  return squadSchema.parse(JSON.parse(text)).data.flatMap(({ title, paragraphs }) =>
    paragraphs.flatMap(({ context, qas }) => qas.map(({ question, answers }) => ({
      title, context, question, answers: { text: answers.map(({ text }) => text) },
    }))));
}

async function sampleRows(source: PublicSource, split: PublisherSplit, categories: readonly string[]) {
  const artifact = artifactFor(source.key, split);
  const info = { ...artifactInfo(artifact), split };
  const rows = publisherRows(source.key, (await artifactBytes(artifact)).toString("utf8"), categories);
  if (rows.length !== info.sourceRows) throw new Error(`Publisher row count changed for ${artifact}.`);
  const labels = categories.map((label) => label.replaceAll("_", " ").toLowerCase());
  const rng = createRng(LOCAL_STUDY_SEED ^ Number.parseInt(hashString(`${source.key}/${split}`), 16));
  const candidates: Candidate[] = [];
  const limit = split === "train" ? 640 : 360;
  for (const index of rng.shuffle(rows.map((_, index) => index))) {
    const task = mapPublicRow(source.key, index, rows[index]!, labels);
    if (!task || task.prompt.length > 2_600) continue;
    const id = `local-study/${source.key}/${split}/${task.rowIndex}`;
    candidates.push({ ...task, id, family: source.key === "gsm8k" ? id : sourceFamily(task), publisherSplit: split,
      split: split === "train" ? "train" : "development" });
    if (candidates.length === limit) break;
  }
  return { candidates, info };
}

export async function freezeLocalStudy(previous: PublicDevelopmentManifest): Promise<LocalStudyManifest> {
  const categories = z.array(z.string()).length(77).parse(JSON.parse((await artifactBytes("banking77-categories")).toString("utf8")));
  const samples = await Promise.all(PUBLIC_SOURCES.map(async (source) => {
    const train = await sampleRows(source, "train", categories);
    const development = await sampleRows(source, heldOutSplit(source.key), categories);
    return { train, development, source };
  }));
  const candidates = samples.flatMap(({ train, development }) => [...train.candidates, ...development.candidates]);
  const curated = curateDataset([...previous.tasks, ...candidates].map((task) => ({
    dataset: task.source, sourceId: task.id, text: task.prompt, use: "external-evaluation" as const,
  })), []);
  const clustersById = new Map(curated.prompts.flatMap(({ cluster, references }) =>
    references.map(({ sourceId }) => [sourceId, cluster] as const)));
  const usedClusters = new Set(previous.tasks.flatMap(({ id }) => clustersById.get(id) ?? []));
  const families = new Map(previous.tasks.map((task) => [sourceFamily(task), "excluded"]));
  const examinedRows = new Set(previous.tasks.map(({ source, rowIndex }) => `${source}/${rowIndex}`));
  const tasks: LocalStudyTask[] = [];
  for (const split of ["development", "train"] as const) {
    for (const { [split]: sample, source } of samples) {
      let selected = 0;
      const counts = new Map<string, number>();
      for (const task of sample.candidates) {
        const cluster = clustersById.get(task.id);
        if (!cluster || usedClusters.has(cluster) ||
            (families.has(task.family) && families.get(task.family) !== split) ||
            (split === "train" && examinedRows.has(`${task.source}/${task.rowIndex}`))) continue;
        const count = counts.get(task.family) ?? 0;
        if (count >= (split === "train" ? 6 : 4)) continue;
        tasks.push({ ...task, cluster });
        usedClusters.add(cluster);
        counts.set(task.family, count + 1);
        families.set(task.family, split);
        if (++selected === quotas[split]) break;
      }
      if (selected !== quotas[split]) throw new Error(`Only ${selected} eligible ${source.key} rows for ${split}.`);
    }
  }
  const sources = samples.map(({ source, train, development }) => ({
    ...source, splits: [train.info, development.info],
    ...(source.key === "banking77" ? { categoryArtifact: artifactInfo("banking77-categories") } : {}),
  }));
  const payload = { tasks, sources, excludedDatasetSha256: previous.datasetSha256 };
  return readLocalStudy(JSON.stringify({
    version: LOCAL_STUDY_PROTOCOL, seed: LOCAL_STUDY_SEED, datasetSha256: sha256(canonicalJson(payload)), ...payload,
  }), previous);
}
