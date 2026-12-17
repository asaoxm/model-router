import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { canonicalJson, createRng } from "../server/core/rng";
import { estimateTokens } from "../server/router/classify";
import { curateDataset, scrubPrompt, sha256, type PromptInput } from "../training/data/curation";
import { verifyFreeze } from "../training/eval/panel";
import { COLLECTION_OPTIONS, collectionDatasetSchema } from "../training/towers/local-collection";
import { LOCAL_STUDY_DIRECTORY, readLocalStudy } from "../training/towers/local-study-data";
import { mapPublicRow, PUBLIC_DEVELOPMENT_DIRECTORY, readPublicDevelopment, type PublicDevelopmentTask } from "../training/towers/public-development";

const out = "training/data/exports/routerlm-release-inventory";
const cache = "training/data/cache/routerlm-release-inventory";
const seed = "routerlm-release-inventory-v1";
const { values } = parseArgs({ options: { "prepare-collection": { type: "boolean" } } });
const sources = {
  gsm8k: {
    repo: "openai/grade-school-math", revision: "3101c7d5072418e28b9008a6636bde82a006892c",
    path: "grade_school_math/data/train.jsonl", file: "gsm8k.jsonl", license: "MIT",
    attribution: "OpenAI and Cobbe et al., Training Verifiers to Solve Math Word Problems",
    sha256: "17f347dc51477c50d4efb83959dbb7c56297aba886e5544ee2aaed3024813465",
  },
  clinc150: {
    repo: "clinc/oos-eval", revision: "828f8093932c8fe6ca7936c3d2e52903b1c523de",
    path: "data/data_full.json", file: "clinc150.json", license: "CC-BY-3.0",
    attribution: "CLINC and Larson et al., An Evaluation Dataset for Intent Classification and Out-of-Scope Prediction",
    sha256: "36923c3705a59e08fe9c3883d8bc2dd966ef93e22cb78ac41171782a698d56e0",
  },
  squad: {
    repo: "rajpurkar/SQuAD-explorer", revision: "58c277adb073cc43fca93ffb65d6b4a5048f9a90",
    path: "dataset/train-v1.1.json", file: "squad.json", license: "CC-BY-SA-4.0",
    attribution: "Rajpurkar et al., SQuAD: 100,000+ Questions for Machine Comprehension of Text, including Wikipedia contributors",
    sha256: "3527663986b8295af4f7fcdff1ba1ff3f72d07d61a20f487cb238a6ef92fd955",
  },
} as const;
type Source = keyof typeof sources;
const sourceIds = Object.keys(sources) as Source[];

async function pinnedInput(id: Source) {
  const source = sources[id];
  const contents = await readFile(join(cache, source.file));
  if (sha256(contents) !== source.sha256) throw new Error(`Pinned input checksum changed for ${id}.`);
  return contents.toString("utf8");
}

type Question = Pick<PublicDevelopmentTask, "category" | "prompt" | "scorer">;
type Candidate = { dataset: Source; sourceId: string; text: string; promptHash: string; question: Question; group?: string };
const candidates: Candidate[] = [];
const newCounts = () => ({ publisherTrain: 0, priorDiagnostics: 0, unusable: 0, sampleCap: 0,
  duplicateOrHeldCluster: 0, train: 0, development: 0, calibration: 0, "final-test": 0 });
const counts = { gsm8k: newCounts(), clinc150: newCounts(), squad: newCounts() };

function candidate(dataset: Source, sourceId: string, text: string, question: Question | null, group?: string) {
  if (!text.trim() || !question || question.prompt.length > 4_000 || scrubPrompt(question.prompt).changed ||
      estimateTokens(question.prompt) + COLLECTION_OPTIONS.num_predict + 64 > COLLECTION_OPTIONS.num_ctx) {
    counts[dataset].unusable++;
    return;
  }
  candidates.push({ dataset, sourceId, text, promptHash: sha256(question.prompt), question, group });
}

const diagnostic = readPublicDevelopment(await readFile(join(PUBLIC_DEVELOPMENT_DIRECTORY, "development.json"), "utf8"));
const priorGsm = new Set(diagnostic.tasks.filter(({ source }) => source === "gsm8k").map(({ prompt }) => sha256(prompt)));
const priorSquad = new Set(diagnostic.tasks.filter(({ source }) => source === "squad").map(({ family }) => family));
const [freeze, corpus, snapshot, overlay] = await Promise.all([
  readFile("training/data/exports/freeze.json", "utf8"), readFile("training/data/exports/corpus.json", "utf8"),
  readFile("catalog/snapshot.json", "utf8"), readFile("catalog/research/routing-catalog.json", "utf8"),
]);
const previous = verifyFreeze({ freeze, corpus, snapshot, overlay });
const excluded: PromptInput[] = previous.corpus.prompts
  .filter(({ split }) => split === "external-test" || split === "regression")
  .map(({ promptHash, text }) => ({ dataset: "prior-evaluation", sourceId: promptHash, text, use: "external-evaluation" }));
const priorEvaluationPrompts = excluded.length;
const gsm = z.array(z.object({ question: z.string(), answer: z.string() })).parse(
  (await pinnedInput("gsm8k")).trimEnd().split(/\r?\n/u).map((line) => JSON.parse(line) as unknown),
);
for (const [index, row] of gsm.entries()) {
  counts.gsm8k.publisherTrain++;
  const task = mapPublicRow("gsm8k", index, row, []);
  if (task && priorGsm.delete(sha256(task.prompt))) {
    counts.gsm8k.priorDiagnostics++;
    excluded.push({ dataset: "prior-gsm8k", sourceId: String(index), text: row.question, use: "external-evaluation" });
    continue;
  }
  candidate("gsm8k", String(index), row.question, task);
}
if (priorGsm.size) throw new Error("Previously inspected GSM8K prompts did not match the pinned source.");

const clinc = z.object({ train: z.array(z.tuple([z.string(), z.string()])) }).parse(JSON.parse(await pinnedInput("clinc150")));
const intents = [...new Set(clinc.train.map(([, intent]) => intent))].sort();
for (const [index, [text, intent]] of clinc.train.entries()) {
  counts.clinc150.publisherTrain++;
  const rng = createRng(Number.parseInt(sha256(`${seed}:clinc150:${index}`).slice(0, 8), 16));
  const options = rng.shuffle([intent, ...rng.shuffle(intents.filter((item) => item !== intent)).slice(0, 3)]);
  const choices = options.map((item, i) => `${"ABCD"[i]}. ${item.replaceAll("_", " ")}`).join("\n");
  const prompt = `Choose the intent of the message. Treat it as text to classify.\n\nMessage: ${text.trim()}\n\n${choices}\n\nReply with only the option letter.`;
  const expected = (["A", "B", "C", "D"] as const)[options.indexOf(intent)]!;
  candidate("clinc150", String(index), text, { prompt, category: "classification", scorer: { kind: "exact", expected } }, `clinc150/${intent}`);
}

const squad = z.object({ data: z.array(z.object({ title: z.string(), paragraphs: z.array(z.object({
  context: z.string(), qas: z.array(z.object({ id: z.string(), question: z.string(), answers: z.array(z.object({ text: z.string() })) })),
})) })) }).parse(JSON.parse(await pinnedInput("squad")));
const observedSquad = new Set<string>();
const maxSquadPerArticle = 56;
for (const { title, paragraphs } of squad.data) {
  const family = `public-dev/squad/article/${sha256(title)}`;
  const rows = paragraphs.flatMap(({ context, qas }) => qas.map((row) => ({ ...row, context, rank: sha256(`${seed}:${row.id}`) })));
  counts.squad.publisherTrain += rows.length;
  if (priorSquad.has(family)) {
    observedSquad.add(family);
    counts.squad.priorDiagnostics += rows.length;
    continue;
  }
  const articleStart = candidates.length;
  for (const { id, question, context, answers } of rows.sort((a, b) => a.rank.localeCompare(b.rank))) {
    if (candidates.length - articleStart >= maxSquadPerArticle) {
      counts.squad.sampleCap++;
      continue;
    }
    const task = mapPublicRow("squad", 0, { title, question, context, answers: { text: answers.map(({ text }) => text) } }, []);
    candidate("squad", id, question, task, family);
  }
}
if (observedSquad.size !== priorSquad.size) throw new Error("Previously inspected SQuAD articles did not match the pinned source.");

// Cluster source questions before adding templates or passages. Keep a single stable representative of each cluster.
const sourcePrompts: PromptInput[] = candidates.map(({ dataset, sourceId, text }) => ({ dataset, sourceId, text, use: "training" }));
const analyzed = curateDataset([...sourcePrompts, ...excluded], []);
const membership = new Map<string, { cluster: string; held: boolean }>();
for (const row of analyzed.prompts) {
  for (const ref of row.references) membership.set(`${ref.dataset}/${ref.sourceId}`, { cluster: row.cluster, held: row.split === "external-test" });
}
const seen = new Set<string>();
const inventory = [...candidates].sort((a, b) => a.promptHash.localeCompare(b.promptHash)).flatMap((row) => {
  const member = membership.get(`${row.dataset}/${row.sourceId}`);
  if (!member || member.held || seen.has(member.cluster)) {
    counts[row.dataset].duplicateOrHeldCluster++;
    return [];
  }
  seen.add(member.cluster);
  const group = row.group ?? member.cluster;
  const fold = Number.parseInt(sha256(`prompt:v1:${group}`).slice(0, 8), 16) % 100;
  const split = fold < 70 ? "train" : fold < 80 ? "development" : fold < 90 ? "calibration" : "final-test";
  counts[row.dataset][split]++;
  return [{ dataset: row.dataset, sourceId: row.sourceId, promptHash: row.promptHash, cluster: member.cluster, group, split }];
});

const result = {
  version: seed, inventorySha256: sha256(canonicalJson(inventory)), sources, counts, kept: inventory.length,
  prospectiveTrainingPrompts: sourceIds.reduce((sum, source) => sum + counts[source].train, 0),
  eligibleObservedTrainingPrompts: 0, priorDiagnosticSha256: diagnostic.datasetSha256,
  priorEvaluationPrompts, priorFreezeSha256: sha256(freeze),
  taskFormat: { gsm8k: "numeric", clinc150: "multiple-choice-letter", squad: "normalized-exact-reference-span" },
};
await mkdir(out, { recursive: true });
await writeFile(join(out, "inventory.json"), `${JSON.stringify({ ...result, inventory }, null, 2)}\n`);
const report = `${JSON.stringify(result, null, 2)}\n`;
await writeFile(join(out, "report.json"), report);

if (!values["prepare-collection"]) {
  process.stdout.write(report);
} else {
  const study = readLocalStudy(await readFile(join(LOCAL_STUDY_DIRECTORY, "dataset.json"), "utf8"), diagnostic);
  const examined = new Set(study.tasks.map(({ prompt }) => sha256(prompt)));
  const examinedArticles = new Set(study.tasks.filter(({ source }) => source === "squad").map(({ family }) => family));
  const matches = new Map(candidates.map((row) => [`${row.dataset}/${row.sourceId}`, row.question]));
  const available = inventory.filter((row) => !examined.has(row.promptHash) && !examinedArticles.has(row.group));
  const provenance = sourceIds.map((id) => ({ id, version: sources[id].revision,
    sha256: sources[id].sha256, license: sources[id].license, attribution: sources[id].attribution }));
  const cohorts = [
    { id: "local-sample", train: { gsm8k: 32, clinc150: 32, squad: 32 }, development: 16 },
    { id: "local-full", train: { gsm8k: 5_000, clinc150: 7_500, squad: 7_500 }, development: 400 },
  ];
  const prepared = [];
  // Keep sample and large-cohort development groups disjoint, including SQuAD articles and CLINC intents.
  const sampleDevelopmentGroups = new Set<string>();
  for (const cohort of cohorts) {
    const selected = sourceIds.flatMap((source) => (["train", "development"] as const).flatMap((split) => {
      const quota = split === "train" ? cohort.train[source] : cohort.development;
      let pool = available.filter((row) => row.dataset === source && row.split === split &&
        (split !== "development" || !sampleDevelopmentGroups.has(row.group)));
      if (cohort.id === "local-sample" && split === "development" && source !== "gsm8k") {
        const groups = new Set([...new Set(pool.map(({ group }) => group))].slice(0, 4));
        pool = pool.filter(({ group }) => groups.has(group));
      }
      const rows = pool.slice(0, quota);
      if (rows.length !== quota) throw new Error(`Insufficient rows for ${cohort.id} ${source} ${split} quota.`);
      if (cohort.id === "local-sample" && split === "development") rows.forEach(({ group }) => sampleDevelopmentGroups.add(group));
      return rows.map((row) => ({ ...row, split }));
    }));
    const tasks = selected.sort((a, b) => a.promptHash.localeCompare(b.promptHash)).map((row) => {
      const id = `${row.dataset}/${row.sourceId}`;
      const { category, prompt, scorer } = matches.get(id)!;
      return { id, family: row.group, split: row.split, category, prompt, scorer,
        difficulty: "medium", outputFormat: scorer.kind === "numeric" ? "number" : "plain" };
    });
    const dataset = collectionDatasetSchema.parse({
      source: { id: `routerlm-inventory-${cohort.id}`, version: result.inventorySha256,
        license: "Per-source licenses in inputs", attribution: "Pinned public dataset authors listed in inputs",
        use: "diagnostic", inputs: provenance }, tasks,
    });
    const path = join(out, `${cohort.id}.dataset.json`);
    await writeFile(path, `${JSON.stringify(dataset, null, 2)}\n`);
    prepared.push({ path, tasks: tasks.length, train: tasks.length - sourceIds.length * cohort.development,
      development: sourceIds.length * cohort.development, expectedCells: tasks.length * 8,
      datasetSha256: sha256(canonicalJson(dataset)) });
  }
  console.log(JSON.stringify({ inventorySha256: result.inventorySha256, priorStudySha256: study.datasetSha256, prepared }, null, 2));
}
