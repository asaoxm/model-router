import { z } from "zod";
import { canonicalJson, createRng, hashString } from "../../server/core/rng";
import { curateDataset, sha256 } from "../data/curation";
import {
  artifactBytes, artifactFor, artifactInfo, heldOutSplit, publisherRows, sourceFamily,
  type LocalStudyTask, type PublisherSplit,
} from "./local-study-data";
import { mapPublicRow, PUBLIC_SOURCES, publicDevelopmentTaskSchema, type PublicDevelopmentManifest } from "./public-development";

/**
 * A larger held-out set for the RouterLM pilots: 176 new prompts per source from the same
 * publisher held-out splits the 2026-11-30 study used (GSM8K test, BANKING77 test, SQuAD
 * validation), read from the study's pinned, checksummed source cache. Rows, near-duplicate
 * clusters and train families already used by the study or the earlier public set are excluded.
 */
export const TEST_SET_DIRECTORY = "training/data/exports/routerlm-test-set";
export const TEST_SET_PROTOCOL = "routerlm-test-set-v1";
export const TEST_SET_SEED = 20261222;
export const TEST_SET_PER_SOURCE = 176;
/** At most six prompts per family (a BANKING77 intent or a SQuAD article), the study's train cap. */
const PER_FAMILY = 6;
const CANDIDATES = 1_200;

const shaSchema = z.string().regex(/^[a-f0-9]{64}$/);
const taskSchema = publicDevelopmentTaskSchema.extend({
  split: z.literal("development"), publisherSplit: z.enum(["test", "validation"]), cluster: shaSchema,
});
const manifestSchema = z.object({
  version: z.literal(TEST_SET_PROTOCOL), seed: z.literal(TEST_SET_SEED), datasetSha256: shaSchema,
  studyDatasetSha256: shaSchema, excludedDatasetSha256: shaSchema, tasks: z.array(taskSchema),
  sources: z.array(z.object({ key: z.string(), split: z.string(), url: z.url(), revision: z.string(), sourceRows: z.number().int(), sha256: shaSchema })),
});
export type TestSetManifest = z.infer<typeof manifestSchema>;

type StudyManifest = { datasetSha256: string; tasks: readonly LocalStudyTask[] };

export function readTestSet(json: string, previous: PublicDevelopmentManifest, study: StudyManifest): TestSetManifest {
  const manifest = manifestSchema.parse(JSON.parse(json));
  const { tasks, sources, studyDatasetSha256, excludedDatasetSha256 } = manifest;
  if (studyDatasetSha256 !== study.datasetSha256 || excludedDatasetSha256 !== previous.datasetSha256 ||
      manifest.datasetSha256 !== sha256(canonicalJson({ tasks, sources, studyDatasetSha256, excludedDatasetSha256 }))) {
    throw new Error("Test set, study or exclusion checksum changed.");
  }
  const studyRows = new Set(study.tasks.map((t) => `${t.source}/${t.publisherSplit}/${t.rowIndex}`));
  const usedClusters = new Set(study.tasks.map(({ cluster }) => cluster));
  const trainFamilies = new Set([...previous.tasks.map(sourceFamily), ...study.tasks.filter(({ split }) => split === "train").map(({ family }) => family)]);
  const ids = new Set<string>();
  const clusters = new Set<string>();
  for (const task of tasks) {
    const split = heldOutSplit(task.source);
    const row = `${task.source}/${split}/${task.rowIndex}`;
    if (task.id !== `test-set/${row}` || task.publisherSplit !== split || ids.has(task.id) || clusters.has(task.cluster) ||
        studyRows.has(row) || usedClusters.has(task.cluster) || trainFamilies.has(task.family)) {
      throw new Error("Invalid or overlapping test set sample.");
    }
    ids.add(task.id);
    clusters.add(task.cluster);
  }
  for (const { key } of PUBLIC_SOURCES) {
    if (tasks.filter(({ source }) => source === key).length !== TEST_SET_PER_SOURCE) throw new Error(`Test set quota changed for ${key}.`);
  }
  return manifest;
}

export async function freezeTestSet(previous: PublicDevelopmentManifest, study: StudyManifest): Promise<TestSetManifest> {
  const categories = z.array(z.string()).length(77).parse(JSON.parse((await artifactBytes("banking77-categories")).toString("utf8")));
  const labels = categories.map((label) => label.replaceAll("_", " ").toLowerCase());
  const studyRows = new Set(study.tasks.map((t) => `${t.source}/${t.publisherSplit}/${t.rowIndex}`));
  const samples = await Promise.all(PUBLIC_SOURCES.map(async (source) => {
    const split: PublisherSplit = heldOutSplit(source.key);
    const artifact = artifactFor(source.key, split);
    const info = artifactInfo(artifact);
    const rows = publisherRows(source.key, (await artifactBytes(artifact)).toString("utf8"), categories);
    if (rows.length !== info.sourceRows) throw new Error(`Publisher row count changed for ${artifact}.`);
    const rng = createRng(TEST_SET_SEED ^ Number.parseInt(hashString(`${source.key}/${split}`), 16));
    const candidates: Omit<LocalStudyTask, "cluster">[] = [];
    for (const index of rng.shuffle(rows.map((_, i) => i))) {
      if (studyRows.has(`${source.key}/${split}/${index}`)) continue;
      const task = mapPublicRow(source.key, index, rows[index]!, labels);
      if (!task || task.prompt.length > 2_600) continue;
      const id = `test-set/${source.key}/${split}/${task.rowIndex}`;
      candidates.push({ ...task, id, family: source.key === "gsm8k" ? id : sourceFamily(task), publisherSplit: split, split: "development" });
      if (candidates.length === CANDIDATES) break;
    }
    return { source, candidates, info: { key: source.key, split, ...info } };
  }));
  const candidates = samples.flatMap(({ candidates: rows }) => rows);
  const curated = curateDataset([...previous.tasks, ...study.tasks, ...candidates].map((task) => ({
    dataset: task.source, sourceId: task.id, text: task.prompt, use: "external-evaluation" as const,
  })), []);
  const clustersById = new Map(curated.prompts.flatMap(({ cluster, references }) =>
    references.map(({ sourceId }) => [sourceId, cluster] as const)));
  const usedClusters = new Set([...previous.tasks, ...study.tasks].flatMap(({ id }) => clustersById.get(id) ?? []));
  const trainFamilies = new Set([...previous.tasks.map(sourceFamily), ...study.tasks.filter(({ split }) => split === "train").map(({ family }) => family)]);
  const tasks: LocalStudyTask[] = [];
  for (const { source, candidates: rows } of samples) {
    const counts = new Map<string, number>();
    let selected = 0;
    for (const task of rows) {
      const cluster = clustersById.get(task.id);
      if (!cluster || usedClusters.has(cluster) || trainFamilies.has(task.family)) continue;
      const count = counts.get(task.family) ?? 0;
      if (count >= PER_FAMILY) continue;
      tasks.push({ ...task, cluster });
      usedClusters.add(cluster);
      counts.set(task.family, count + 1);
      if (++selected === TEST_SET_PER_SOURCE) break;
    }
    if (selected !== TEST_SET_PER_SOURCE) throw new Error(`Only ${selected} eligible ${source.key} rows for the test set.`);
  }
  const payload = {
    tasks, sources: samples.map(({ info }) => info),
    studyDatasetSha256: study.datasetSha256, excludedDatasetSha256: previous.datasetSha256,
  };
  return readTestSet(JSON.stringify({
    version: TEST_SET_PROTOCOL, seed: TEST_SET_SEED, datasetSha256: sha256(canonicalJson(payload)), ...payload,
  }), previous, study);
}
