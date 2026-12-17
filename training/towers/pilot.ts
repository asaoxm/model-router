import { mkdir, open, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { canonicalJson, createRng, hashString } from "../../server/core/rng";
import { sha256 } from "../data/curation";
import { summarizeEvaluation, type EvaluationRow } from "../eval/metrics";
import { profileTowerModel, profileTowerRequest, TOWER_FEATURE_VERSION } from "./features";
import { runTowerHead } from "./head";
import { fitPilotTower, residualForModel, type PilotCheckpoint, type PilotObservation } from "./pilot-fit";
import { fitLearnedBaselines } from "./learned-baselines";
import { LOCAL_STUDY_DIRECTORY, LOCAL_STUDY_PROTOCOL, readLocalStudy } from "./local-study-data";
import { createLocalPanelPlanner, PANEL_TAGS, PANEL_TIERS } from "./panel-policies";
import { panelTasks } from "./panel-tasks";
import { pilotTasks, scorePilotAnswer, type PilotTask } from "./pilot-tasks";
import { PUBLIC_DEVELOPMENT_DIRECTORY, readPublicDevelopment, scorePublicDevelopment } from "./public-development";

const mode = process.argv[2] ?? "";
const publicDevelopment = mode.startsWith("public-");
const localStudy = mode.startsWith("study-");
const expanded = publicDevelopment || localStudy || mode.startsWith("panel-");
const PILOT_DIRECTORY = "training/data/exports/routerlm-pilot";
const PANEL_DIRECTORY = "training/data/exports/routerlm-panel";
const DIRECTORY = localStudy ? LOCAL_STUDY_DIRECTORY : publicDevelopment ? PUBLIC_DEVELOPMENT_DIRECTORY : expanded ? PANEL_DIRECTORY : PILOT_DIRECTORY;
const PROTOCOL = localStudy ? LOCAL_STUDY_PROTOCOL : publicDevelopment ? "routerlm-public-development-v1" :
  expanded ? "routerlm-local-panel-v1" : "routerlm-local-pilot-v1";
const TAGS = expanded ? PANEL_TAGS : ["qwen3.5:2b", "qwen3.5:0.8b", "granite4:350m"];
const previousPublic = publicDevelopment || localStudy
  ? readPublicDevelopment(await readFile(join(PUBLIC_DEVELOPMENT_DIRECTORY, "development.json"), "utf8")) : null;
const publicManifest = publicDevelopment ? previousPublic : null;
const studyManifest = localStudy
  ? readLocalStudy(await readFile(join(DIRECTORY, "dataset.json"), "utf8"), previousPublic!) : null;
const curriculum = studyManifest?.tasks ?? publicManifest?.tasks ?? (expanded ? panelTasks : pilotTasks);
const FROZEN_PANEL_SHA256 = "4ebb4c36fc261ba1083b80803a5f6d8e8046964f6c80ee6b1b0279073a5fd1c5";
const FROZEN_PANEL_FIXED = "qwen3.5:4b-q4_K_M";
const SEED = 20261129;
const OPTIONS = { temperature: 0, num_ctx: 1_024, num_predict: 160, seed: SEED };
const OLLAMA_ORIGIN = "http://127.0.0.1:11434";
const E5 = {
  id: "intfloat/multilingual-e5-small", revision: "614241f622f53c4eeff9890bdc4f31cfecc418b3",
  modelSha256: "dd476dd0c2514e9b9be83aeb3853fac0763e0bdf4a71645407587d77c48a2d88",
  tokenizerSha256: "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39",
  width: 384,
};
const datasetSha256 = sha256(canonicalJson(curriculum));
const tagSchema = z.object({
  name: z.string(), digest: z.string().regex(/^[a-f0-9]{64}$/),
  details: z.object({ context_length: z.number().optional(), quantization_level: z.string() }),
  capabilities: z.array(z.string()).optional(),
});
const pointSchema = z.object({
  taskId: z.string(), modelId: z.string(), score: z.union([z.literal(0), z.literal(1)]),
  elapsedMs: z.number().nonnegative().optional(),
});
const observationsSchema = z.object({
  protocol: z.literal(["routerlm-local-pilot-v1", "routerlm-local-panel-v1", "routerlm-public-development-v1", LOCAL_STUDY_PROTOCOL]),
  datasetSha256: z.string(), ollamaVersion: z.string(),
  generation: z.object({ temperature: z.number(), num_ctx: z.number(), num_predict: z.number(), seed: z.number() }),
  models: z.array(tagSchema), observations: z.array(pointSchema),
});
type Observations = z.infer<typeof observationsSchema>;
const shardSchema = z.object({
  datasetSha256: z.string(), modelDigest: z.string(), observations: z.array(pointSchema),
});
const pointKey = (taskId: string, modelId: string) => JSON.stringify([taskId, modelId]);

async function frozenCheckpoint(models: Observations["models"]): Promise<PilotCheckpoint> {
  const bytes = await readFile(join(PANEL_DIRECTORY, "checkpoint.json"));
  if (sha256(bytes) !== FROZEN_PANEL_SHA256) throw new Error("The predeclared checkpoint checksum changed.");
  const frozen = JSON.parse(bytes.toString("utf8")) as { models: Observations["models"]; fit: PilotCheckpoint };
  if (models.length !== frozen.models.length || frozen.models.some((row, index) =>
    row.name !== models[index]!.name || row.digest !== models[index]!.digest)) {
    throw new Error("Development requires the same model builds as the frozen authored panel.");
  }
  return frozen.fit;
}

async function ollama(path: "/api/tags" | "/api/version" | "/api/chat", body?: unknown): Promise<unknown> {
  const response = await fetch(OLLAMA_ORIGIN + path, {
    redirect: "error", signal: AbortSignal.timeout(45_000),
    ...(body ? { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}),
  });
  if (!response.ok) throw new Error(`Local Ollama request failed with HTTP ${response.status} on ${path}.`);
  return response.json();
}

async function save(file: string, data: unknown) {
  const path = join(DIRECTORY, file);
  await writeFile(path + ".part", JSON.stringify(data, null, 2) + "\n");
  await rename(path + ".part", path);
}

function studyShardName(id: string): string {
  return `scores-${TAGS.indexOf(id)}.json`;
}

async function readOutcomes(): Promise<Observations> {
  const result = observationsSchema.parse(JSON.parse(await readFile(join(DIRECTORY, "outcomes.json"), "utf8")));
  if (result.protocol !== PROTOCOL || result.datasetSha256 !== datasetSha256 || canonicalJson(result.generation) !== canonicalJson(OPTIONS)) {
    throw new Error("Pilot outcomes belong to a different curriculum or generation protocol.");
  }
  const recorded = result.models.map(({ name }) => name);
  const recordedSet = new Set(recorded);
  if (recorded.join() !== TAGS.filter((tag) => recordedSet.has(tag)).join() ||
      ((!expanded || localStudy) && recorded.length !== TAGS.length)) {
    throw new Error("Invalid pilot model roster.");
  }
  if (localStudy) {
    if (result.observations.length > 0) throw new Error("Local study observations must be stored in model shards.");
    result.observations = (await Promise.all(result.models.map(async ({ name, digest }) => {
      try {
        const shard = shardSchema.parse(JSON.parse(await readFile(join(DIRECTORY, studyShardName(name)), "utf8")));
        if (shard.datasetSha256 !== datasetSha256 || shard.modelDigest !== digest ||
            shard.observations.some((row) => row.modelId !== name || row.elapsedMs === undefined)) {
          throw new Error("Local study shard provenance changed.");
        }
        return shard.observations;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        return [];
      }
    }))).flat();
  }
  const taskIds = new Set(activeTasks.map(({ id }) => id));
  if (new Set(result.observations.map((row) => pointKey(row.taskId, row.modelId))).size !== result.observations.length ||
      result.observations.some((row) => !recordedSet.has(row.modelId) || !taskIds.has(row.taskId))) {
    throw new Error("Pilot outcomes have duplicates or reference an unknown task or model.");
  }
  return result;
}

async function capture() {
  const [tags, version] = await Promise.all([ollama("/api/tags"), ollama("/api/version")]);
  const displayed = z.object({ models: z.array(tagSchema) }).parse(tags).models;
  const models = TAGS.flatMap((tag) => {
    const found = displayed.find(({ name }) => name === tag);
    if (!found && !expanded) throw new Error(`Missing approved pilot model ${tag}.`);
    return found ? [found] : [];
  });
  if (!models.length) throw new Error("There are no matching models in the local Ollama registry.");
  if (publicDevelopment || localStudy) await frozenCheckpoint(models);
  const ollamaVersion = z.object({ version: z.string() }).parse(version).version;
  let cached: Observations;
  try {
    cached = await readOutcomes();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    cached = { protocol: PROTOCOL, datasetSha256, ollamaVersion, generation: OPTIONS, models, observations: [] };
  }
  const current = new Map(models.map((row) => [row.name, row]));
  if (cached.ollamaVersion !== ollamaVersion || cached.models.some((row) =>
    current.has(row.name) && current.get(row.name)!.digest !== row.digest)) {
    throw new Error("The Ollama model manifest changed during pilot collection.");
  }
  const recorded = new Map([...cached.models, ...models].map((row) => [row.name, row]));
  cached.models = TAGS.flatMap((tag) => recorded.has(tag) ? [recorded.get(tag)!] : []);
  if (localStudy && cached.observations.length === 0) await save("outcomes.json", cached);
  const prior = new Set(cached.observations.map((row) => pointKey(row.taskId, row.modelId)));
  const responseSchema = z.object({ model: z.string(), done: z.literal(true), message: z.object({ content: z.string() }) });
  // Score train and development only. The authored test families stay sealed.
  const tasks = activeTasks;
  for (const model of models) {
    const observations = localStudy ? cached.observations.filter((row) => row.modelId === model.name) : [];
    for (const task of tasks) {
      if (prior.has(pointKey(task.id, model.name))) continue;
      const started = performance.now();
      const result = responseSchema.parse(await ollama("/api/chat", {
        model: model.name, messages: [{ role: "user", content: task.prompt }], think: false, stream: false,
        keep_alive: expanded ? "60s" : "3m", options: OPTIONS,
      }));
      if (result.model !== model.name) throw new Error("Ollama served a different pilot model.");
      const score = "source" in task ? scorePublicDevelopment(task, result.message.content) : scorePilotAnswer(task, result.message.content);
      const observation = { taskId: task.id, modelId: model.name, score, ...(localStudy ? { elapsedMs: performance.now() - started } : {}) };
      cached.observations.push(observation);
      if (localStudy) {
        observations.push(observation);
        await save(studyShardName(model.name), { datasetSha256, modelDigest: model.digest, observations });
      } else {
        await save("outcomes.json", cached);
      }
      if (cached.observations.length % 12 === 0) console.error(`Captured ${cached.observations.length} of ${tasks.length * models.length} scored outcomes.`);
    }
  }
  console.log(JSON.stringify({
    outcomes: cached.observations.length, tasks: tasks.length, models: [...recorded.keys()],
    pendingModels: TAGS.filter((tag) => !recorded.has(tag)),
  }));
}

function requestProfile(task: Pick<PilotTask, "prompt">) {
  return profileTowerRequest({ messages: [{ role: "user", content: task.prompt }], max_tokens: OPTIONS.num_predict });
}

function rankTower(rows: readonly PilotObservation[], checkpoint: PilotCheckpoint): string[] {
  const rating = runTowerHead({
    query: rows.map(({ query }) => query), model: rows.map(({ model }) => model),
    residual: rows.map(({ modelId }) => residualForModel(checkpoint, modelId)),
  }, checkpoint.weights).logit;
  return rows.map(({ modelId }, index) => ({ modelId, logit: rating[index]! }))
    .sort((a, b) => b.logit - a.logit || a.modelId.localeCompare(b.modelId)).map(({ modelId }) => modelId);
}

const activeTasks = curriculum.filter(({ split }) => split !== "test");

async function fit() {
  const snapshot = await readOutcomes();
  if (snapshot.models.length !== TAGS.length) throw new Error("Capture all eight predeclared models before fitting the full panel.");
  const [modelDigest, tokenizerDigest, embeddingText] = await Promise.all([
    readFile(join(PILOT_DIRECTORY, "e5", "model.onnx")).then(sha256),
    readFile(join(PILOT_DIRECTORY, "e5", "tokenizer.json")).then(sha256),
    readFile(join(DIRECTORY, "embeddings.json"), "utf8"),
  ]);
  if (modelDigest !== E5.modelSha256 || tokenizerDigest !== E5.tokenizerSha256) throw new Error("E5 input checksum mismatch.");
  const embedded = z.record(z.string(), z.array(z.number()).length(E5.width)).parse(JSON.parse(embeddingText));
  const models = new Map(snapshot.models.map(({ name, details, capabilities }) => [name, profileTowerModel({
    contextLength: details.context_length ?? 0, openWeights: true,
    modalities: { input: capabilities?.includes("vision") ? ["text", "image"] : ["text"], output: ["text"] },
  }, [{ status: "active", supportedParameters: capabilities?.includes("tools") ? ["tools"] : [] }])]));
  const outcomes = new Map(snapshot.observations.map((row) => [pointKey(row.taskId, row.modelId), row.score]));
  const examples = new Map<string, PilotObservation[]>();
  for (const task of activeTasks) {
    const embedding = embedded[task.id];
    if (!embedding || Math.abs(Math.hypot(...embedding) - 1) > 0.001) throw new Error("Invalid or missing E5 vector.");
    const query = [...embedding, ...requestProfile(task).features];
    examples.set(task.id, TAGS.map((modelId) => {
      const target = outcomes.get(pointKey(task.id, modelId));
      if (target === undefined) throw new Error("The pilot has an incomplete measured panel.");
      return { promptId: task.id, modelId, query, model: models.get(modelId)!, target };
    }));
  }
  const train = activeTasks.filter(({ split }) => split === "train").flatMap(({ id }) => examples.get(id)!);
  const fitted = publicDevelopment ? await frozenCheckpoint(snapshot.models) : fitPilotTower(train, { seed: SEED });
  const previousFit = studyManifest ? await frozenCheckpoint(snapshot.models) : null;
  const trainBaselines = studyManifest ? fitLearnedBaselines(studyManifest.tasks.filter(({ split }) => split === "train")
    .map(({ id, prompt, category, family }) => ({
      id, prompt, category, cluster: family, split: "train",
      scores: Object.fromEntries(examples.get(id)!.map(({ modelId, target }) => [modelId, target])),
    }))) : null;
  const bestFixed = publicDevelopment ? FROZEN_PANEL_FIXED : [...TAGS].sort((a, b) =>
    train.filter((row) => row.modelId === b && row.target === 1).length - train.filter((row) => row.modelId === a && row.target === 1).length
    || a.localeCompare(b))[0]!;
  const development = activeTasks.filter(({ split }) => split === "development");
  const panelPlanner = expanded ? createLocalPanelPlanner(snapshot.models, SEED) : undefined;
  const baselineNames = ["checkpoint", "train-best-fixed", "always-qwen-2b", "random"];
  if (panelPlanner) baselineNames.push("static-rules", "static-smart");
  if (trainBaselines) baselineNames.push("previous-checkpoint", "category-specialist", "hashed-logistic");
  const evaluationRows: EvaluationRow[] = development.map((task) => {
    const rows = examples.get(task.id)!;
    const baselines = trainBaselines?.rank({
      id: task.id, prompt: task.prompt, category: task.category, cluster: task.family,
    }, TAGS);
    const randomSeed = Number.parseInt(hashString(`${SEED}:${task.id}`), 16);
    return {
      promptHash: sha256(task.id), cluster: task.family, scores: Object.fromEntries(rows.map(({ modelId, target }) => [modelId, target])),
      eligible: TAGS, picks: {
        checkpoint: rankTower(rows, fitted), "train-best-fixed": baselines?.fixed ?? [bestFixed], "always-qwen-2b": [TAGS[0]!],
        random: createRng(randomSeed).shuffle(TAGS),
        ...(panelPlanner ? {
          "static-rules": panelPlanner(task.prompt, OPTIONS.num_predict, "router/rules"),
          "static-smart": panelPlanner(task.prompt, OPTIONS.num_predict, "router/smart"),
        } : {}),
        ...(previousFit && baselines ? {
          "previous-checkpoint": rankTower(rows, previousFit),
          "category-specialist": baselines.specialist,
          "hashed-logistic": baselines.logistic,
        } : {}),
      }, strata: { category: task.category },
    };
  });
  const evaluationOptions = { seed: SEED, bootstrapIterations: 2_000, ...(studyManifest ? { stratifiedIntervals: true } : {}) };
  const results = summarizeEvaluation(evaluationRows, baselineNames, evaluationOptions);
  if (publicManifest) {
    const fixedPair = summarizeEvaluation(evaluationRows, ["checkpoint", "train-best-fixed"], evaluationOptions);
    await save("report.json", {
      version: PROTOCOL, datasetSha256, checkpointSha256: FROZEN_PANEL_SHA256,
      embeddingsSha256: sha256(embeddingText), sources: publicManifest.sources,
      models: snapshot.models, llmGeneration: snapshot.generation, ollamaVersion: snapshot.ollamaVersion,
      measuredPrompts: development.length, measuredOutcomes: snapshot.observations.length, trainBestFixed: bestFixed,
      development: results, fixedPair: {
        highest: fixedPair.strongestBaseline?.name ?? null,
        pairedDifferences: fixedPair.pairs,
      },
    });
    console.log(JSON.stringify({
      developmentPrompts: development.length, measuredOutcomes: snapshot.observations.length,
      developmentTop1: Object.fromEntries(Object.entries(results.baselines).map(([name, baseline]) => [name, baseline.top1.meanScore])),
      observedOracle: results.oracle.meanScore,
    }, null, 2));
    return;
  }
  const checkpoint = {
    version: "routerlm-pilot-checkpoint-v1", encoder: E5, featureVersion: TOWER_FEATURE_VERSION, datasetSha256,
    models: snapshot.models, fit: fitted, scope: localStudy ? "in-domain local experimental head checkpoint" :
      expanded ? "expanded local exploratory head checkpoint" : "local exploratory head checkpoint",
  };
  await save("checkpoint.json", checkpoint);
  const fixtureRows = examples.get(development[0]!.id)!;
  const batches = [fixtureRows.slice(0, 1), fixtureRows].map((rows) => {
    const input = {
      query: rows.map(({ query }) => query), model: rows.map(({ model }) => model),
      residual: rows.map(({ modelId }) => residualForModel(fitted, modelId)),
    };
    return { input, expected: runTowerHead(input, fitted.weights) };
  });
  await save("onnx-fixture.json", { weights: fitted.weights, batches });
  const report = {
    version: "routerlm-pilot-report-v1", checkpointSha256: sha256(JSON.stringify(checkpoint, null, 2) + "\n"),
    datasetSha256, encoder: E5, embeddingsSha256: sha256(embeddingText), models: snapshot.models, llmGeneration: snapshot.generation,
    ollamaVersion: snapshot.ollamaVersion, fit: { config: fitted.config, audit: fitted.audit },
    development: results, trainBestFixed: bestFixed, sealedTestPrompts: curriculum.length - activeTasks.length,
    ...(expanded ? {
      panelTiers: PANEL_TIERS,
      developmentModels: Object.fromEntries(TAGS.map((tag) => [tag, development.filter(({ id }) => outcomes.get(pointKey(id, tag)) === 1).length])),
      developmentDisagreementPrompts: development.filter(({ id }) => {
        const passes = TAGS.filter((tag) => outcomes.get(pointKey(id, tag)) === 1).length;
        return passes > 0 && passes < TAGS.length;
      }).length,
    } : {}),
    measuredPrompts: activeTasks.length, measuredOutcomes: snapshot.observations.length,
    ...(studyManifest ? {
      studyProtocol: LOCAL_STUDY_PROTOCOL,
      sourceManifestSha256: studyManifest.datasetSha256,
      sources: studyManifest.sources,
      trainingPrompts: train.length / TAGS.length,
      heldOutPrompts: development.length,
      previousCheckpointSha256: FROZEN_PANEL_SHA256,
      heldOutPassAtThree: Object.fromEntries(baselineNames.map((name) => [name, evaluationRows.filter(({ picks, scores }) =>
        picks[name]?.slice(0, 3).some((modelId) => scores[modelId] === 1)).length])),
      measuredGenerationMs: snapshot.observations.reduce((sum, row) => sum + (row.elapsedMs ?? 0), 0),
      perBuildGenerationMs: Object.fromEntries(TAGS.map((id) => [id, snapshot.observations
        .filter((row) => row.modelId === id).reduce((sum, row) => sum + (row.elapsedMs ?? 0), 0)])),
      pairedToFixed: Object.fromEntries(["checkpoint", "previous-checkpoint", "hashed-logistic", "category-specialist"].map((name) => {
        const pair = summarizeEvaluation(evaluationRows, [name, "train-best-fixed"], evaluationOptions);
        return [name, { highest: pair.strongestBaseline?.name ?? null, pairedDifferences: pair.pairs }];
      })),
    } : {}),
    onnxFixtureSha256: sha256(JSON.stringify({ weights: fitted.weights, batches }, null, 2) + "\n"),
  };
  await save("report.json", report);
  console.log(JSON.stringify({
    checkpointSha256: report.checkpointSha256, fit: fitted.audit, developmentPrompts: development.length,
    developmentTop1: Object.fromEntries(Object.entries(results.baselines).map(([name, baseline]) => [name, baseline.top1.meanScore])),
    observedOracle: results.oracle.meanScore,
  }, null, 2));
}

switch (mode) {
  case "study-capture": {
    const lockPath = join(DIRECTORY, "capture.lock");
    const lock = await open(lockPath, "wx");
    try {
      await lock.writeFile(String(process.pid));
      await capture();
    } finally {
      await lock.close();
      await unlink(lockPath);
    }
    break;
  }
  case "public-capture":
  case "panel-capture":
  case "capture":
    await mkdir(DIRECTORY, { recursive: true });
    await capture();
    break;
  case "study-embedding-input":
  case "public-embedding-input":
  case "panel-embedding-input":
  case "embedding-input":
    console.log(JSON.stringify(activeTasks.map((task) => {
      const { headText, tailText } = requestProfile(task);
      return { id: task.id, text: [headText, tailText].filter(Boolean).join("\n") };
    })));
    break;
  case "study-fit":
  case "public-eval":
  case "panel-fit":
  case "fit":
    await fit();
    break;
  default:
    throw new Error("Expected capture, embedding-input, fit, or the panel, public and local study modes.");
}
