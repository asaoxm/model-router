import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { parseCatalogSnapshot } from "../../server/catalog/load";
import { mergeResearchOverlay, researchOverlaySchema } from "../../server/catalog/research-overlay";
import { ProfileIndex } from "../../server/research/index";
import { createRanker, parseRouterModel } from "../../server/router/learned/ranker";
import { defaultPolicy } from "../../server/router/policy";
import { parsePriorArtifact } from "../../server/router/prior/artifact";
import { sha256 } from "../data/curation";
import { TOWER_FEATURE_VERSION } from "./features";
import { fitEmpiricalBaselines } from "../eval/empirical";
import { summarizeEvaluation, type EvaluationRow } from "../eval/metrics";
import { indexScores, verifyFreeze } from "../eval/panel";
import { createPolicyEvaluator, FIXED_BASELINES, panelCatalog } from "../eval/policies";
import {
  admittedPanels, designSchema, headroomGate, MIN_TRAIN_MODELS, MIN_TRAIN_PROMPTS, panelCoverage,
} from "./gates";

const BASELINES = [...FIXED_BASELINES, "popularity", "matrix-factorization", "knn"];
const SEED = 20261129;
const { values } = parseArgs({ options: { design: { type: "string" } } });
const load = (path: string) => readFile(path, "utf8");
const designText = values.design ? await load(values.design) : null;
const design = designText === null ? null : designSchema.parse(JSON.parse(designText));
const [freeze, corpus, snapshot, overlay] = await Promise.all([
  load("training/data/exports/freeze.json"), load("training/data/exports/corpus.json"),
  load("catalog/snapshot.json"), load("catalog/research/routing-catalog.json"),
]);
const freezeSha256 = sha256(freeze);
if (design && design.freezeSha256 !== freezeSha256) throw new Error("The approved design belongs to a different data freeze.");
const frozen = verifyFreeze({ freeze, corpus, snapshot, overlay });
const catalog = mergeResearchOverlay(parseCatalogSnapshot(snapshot), researchOverlaySchema.parse(JSON.parse(overlay)));
if (catalog.version !== frozen.freeze.catalog.version) throw new Error("Catalog version does not match the data freeze.");

const modelIds = new Set(catalog.models.map(({ id }) => id));
if (design && design.pool.some((id) => !modelIds.has(id))) throw new Error("The design references a noncanonical model ID.");
const pool = design ? new Set(design.pool) : modelIds;
const panels = admittedPanels(frozen, pool);
const inventory = panels.map(({ protocol, labelClass, train, development, developmentPrompts }) => ({
  protocol, labelClass, train: panelCoverage(train), development: panelCoverage(development), developmentPrompts: developmentPrompts.length,
}));
const matching = design && panels.find(({ protocol, labelClass }) => protocol === design.protocol && labelClass === design.labelClass);
const fitCoverage = matching ? panelCoverage(matching.train) : null;
const fitReady = fitCoverage
  ? fitCoverage.prompts >= MIN_TRAIN_PROMPTS && fitCoverage.models >= MIN_TRAIN_MODELS
  : !design && inventory.some(({ train }) => train.prompts >= MIN_TRAIN_PROMPTS && train.models >= MIN_TRAIN_MODELS);
const blockers: string[] = [];
if (!fitReady) blockers.push(`Need ${MIN_TRAIN_PROMPTS} eligible training prompts and ${MIN_TRAIN_MODELS} canonical models in one comparable panel.`);
if (!design) blockers.push("A frozen design with the approved practical effect and development coverage criteria is absent.");
if (!(matching ? matching.development.length : !design && inventory.some(({ development }) => development.outcomes > 0))) {
  blockers.push("No comparable approved development outcomes for evaluation.");
}

let result;
if (design && matching && blockers.length === 0) {
  const referenceFiles = await Promise.all([
    load("catalog/research/index.json"), load("catalog/research/router-prior.v1.json"), load("catalog/research/router-model.json"),
  ] as const);
  const [research, prior, legacy] = referenceFiles;
  const panel = panelCatalog(catalog, design.pool);
  const empirical = fitEmpiricalBaselines({
    prompts: frozen.corpus.prompts, outcomes: matching.train, sources: frozen.freeze.sources,
    modelFeatures: panel.listModels(), fitProtocol: { protocol: design.protocol, labelClass: design.labelClass },
  });
  const evaluate = createPolicyEvaluator({
    context: {
      catalog: panel, policy: defaultPolicy(), research: ProfileIndex.parse(research),
      ranker: createRanker(parseRouterModel(legacy)), now: Date.UTC(2026, 10, 29), seed: SEED,
    },
    prior: parsePriorArtifact(prior),
  });
  const scored = indexScores(matching.development, pool);
  const rows: EvaluationRow[] = matching.developmentPrompts.map((prompt) => {
    const plan = evaluate(prompt);
    const predictions = empirical.predict(prompt, plan.eligible);
    return {
      promptHash: prompt.promptHash, cluster: prompt.cluster, scores: scored.get(prompt.promptHash) ?? {},
      eligible: plan.eligible,
      picks: {
        ...plan.picks,
        popularity: predictions.popularity.modelId ? [predictions.popularity.modelId] : null,
        "matrix-factorization": predictions.matrixFactorization.modelId ? [predictions.matrixFactorization.modelId] : null,
        knn: predictions.knn.modelId ? [predictions.knn.modelId] : null,
      },
    };
  });
  const summary = summarizeEvaluation(rows, BASELINES, { seed: SEED, bootstrapIterations: 2_000, comparisonBaselines: BASELINES });
  const gate = headroomGate(summary, design, BASELINES);
  if (!gate.passed) blockers.push(gate.reason);
  result = {
    gate, oracle: summary.oracle, strongest: summary.strongestBaseline, oracleGap: summary.strongestOracleGap,
    baselineArtifactSha256: referenceFiles.map(sha256),
  };
}

console.log(JSON.stringify({
  version: "routerlm-wave-4-preflight-v1", freezeSha256,
  catalogVersion: catalog.version, featureVersion: TOWER_FEATURE_VERSION, seed: SEED,
  designSha256: designText ? sha256(designText) : null,
  status: result?.gate.passed ? "ready-to-fit" : "blocked",
  inventory, development: result ?? null, blockers,
}, null, 2));
if (!result?.gate.passed) process.exitCode = 2;
