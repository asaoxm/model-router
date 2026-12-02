import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { builtinSuite } from "../server/bench/sources/builtin";
import { loadCatalogIndex } from "../server/catalog/load";
import { projectAutoBench } from "../training/data/autobench";
import { curateDataset, sha256, type PromptInput } from "../training/data/curation";
import { AUTOBENCH, SOURCE_LEDGER } from "../training/data/sources";

const dataDir = "training/data";
const cacheDir = join(dataDir, "cache", AUTOBENCH.id);
const exportDir = join(dataDir, "exports");
const files = Object.keys(AUTOBENCH.sha256) as (keyof typeof AUTOBENCH.sha256)[];
const argument = process.argv[2];

if (argument && argument !== "--fetch-autobench") {
  console.error("Usage: node --import tsx scripts/routerlm-data.ts [--fetch-autobench]");
  process.exit(2);
}

function assertDigest(file: keyof typeof AUTOBENCH.sha256, contents: Uint8Array) {
  if (sha256(contents) !== AUTOBENCH.sha256[file]) throw new Error(`Publisher checksum mismatch for ${file}.`);
}

async function loadPublishedInput(file: keyof typeof AUTOBENCH.sha256): Promise<string | null> {
  const path = join(cacheDir, file);
  let contents: Uint8Array;
  try {
    contents = await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    if (argument !== "--fetch-autobench") return null;
    // Each URL and expected content digest is pinned in the ledger.
    const url = `https://huggingface.co/datasets/${AUTOBENCH.repo}/raw/${AUTOBENCH.revision}/${file}`;
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`Unable to retrieve ${file} (HTTP ${response.status}).`);
    contents = new Uint8Array(await response.arrayBuffer());
    assertDigest(file, contents);
    await mkdir(cacheDir, { recursive: true });
    await writeFile(path, contents);
  }
  assertDigest(file, contents);
  return new TextDecoder().decode(contents);
}

const snapshot = await readFile("catalog/snapshot.json", "utf8");
const overlay = await readFile("catalog/research/routing-catalog.json", "utf8");
const catalog = loadCatalogIndex(snapshot, overlay);
const builtin = builtinSuite(0);
const fixturePrompts: PromptInput[] = builtin.tasks.map((task) => ({
  dataset: builtin.suite.id,
  sourceId: task.id,
  text: task.messages.map((message) => message.content).join("\n"),
  use: "regression",
}));
const inputs = await Promise.all(files.map(async (file) => [file, await loadPublishedInput(file)] as const));
const published = Object.fromEntries(inputs) as Record<typeof files[number], string | null>;
const questions = published["questions.csv"];
const matrix = published["matrix.csv"];
const pool = published["pool.json"];
if (inputs.some(([, contents]) => contents !== null) && (!questions || !matrix || !pool)) {
  throw new Error("Incomplete AutoBench cache. Run with --fetch-autobench to fill missing files.");
}
const external = questions && matrix && pool
  ? projectAutoBench({ "questions.csv": questions, "matrix.csv": matrix, "pool.json": pool }, catalog)
  : null;
const assembled = curateDataset([...fixturePrompts, ...(external?.prompts ?? [])], external?.outcomes ?? []);
const outcomeModels = new Set(assembled.outcomes.map(({ modelId }) => modelId));
const perPrompt = new Map<string, Set<string>>();
for (const { promptHash, modelId } of assembled.outcomes) {
  const seen = perPrompt.get(promptHash) ?? new Set<string>();
  seen.add(modelId);
  perPrompt.set(promptHash, seen);
}
const coverage = {
  regressionPrompts: assembled.prompts.filter((row) => row.split === "regression").length,
  externalPrompts: assembled.prompts.filter((row) => row.split === "external-test").length,
  externalLabeledPrompts: perPrompt.size,
  externalJudgeScores: assembled.outcomes.length,
  externalModels: outcomeModels.size,
  externalPromptsWithAtLeastEightModels: [...perPrompt.values()].filter((models) => models.size >= 8).length,
  trainingEligiblePrompts: 0,
  trainingEligibleModels: 0,
  minimumTrainingPrompts: 20_000,
  minimumTrainingModels: 8,
};
const serialize = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
const corpus = serialize({ prompts: assembled.prompts, outcomes: assembled.outcomes });
const manifest = {
  version: "routerlm-data-v1",
  splitAlgorithm: "nfc-text-sha256-v1, nfkc-casefold-clusters, 5-char minhash-8x3 and jaccard-0.85, prompt 70/10/10/10, family 5-fold, external dataset test",
  dataSha256: sha256(corpus),
  catalog: { version: catalog.version, snapshotSha256: sha256(snapshot), overlaySha256: sha256(overlay) },
  sources: SOURCE_LEDGER.map((source) => ({
    ...source,
    ...(source.dataset === builtin.suite.id ? { revision: sha256(serialize(fixturePrompts)) } : {}),
    ...(source.dataset === AUTOBENCH.id ? { fetched: external !== null, fileSha256: AUTOBENCH.sha256 } : {}),
    ...(source.dataset === "research-overlay" ? { revision: sha256(overlay) } : {}),
  })),
  coverage,
  curation: { ...assembled.stats, sourceRows: external?.sourceRows ?? 0, rejectedMatrix: external?.skipped ?? null },
  candidates: external?.candidates ?? [],
  modelFamilyFolds: assembled.families,
  promptSplits: assembled.prompts.map(({ text: _text, ...reference }) => reference),
};
await mkdir(exportDir, { recursive: true });
await writeFile(join(exportDir, "corpus.json"), corpus);
await writeFile(join(exportDir, "freeze.json"), serialize(manifest));
console.log(serialize({ dataSha256: manifest.dataSha256, coverage, curation: manifest.curation }));
