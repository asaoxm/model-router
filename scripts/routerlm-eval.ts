import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseCatalogSnapshot } from "../server/catalog/load";
import { mergeResearchOverlay, researchOverlaySchema } from "../server/catalog/research-overlay";
import { canonicalJson } from "../server/core/rng";
import { ProfileIndex } from "../server/research/index";
import { createRanker, parseRouterModel } from "../server/router/learned/ranker";
import { defaultPolicy } from "../server/router/policy";
import { parsePriorArtifact } from "../server/router/prior/artifact";
import { sha256 } from "../training/data/curation";
import { AUTOBENCH } from "../training/data/sources";
import { fitEmpiricalBaselines } from "../training/eval/empirical";
import { summarizeEvaluation, type EvaluationRow } from "../training/eval/metrics";
import { autoBenchStrata, indexScores, verifyFreeze, type FrozenOutcome, type FrozenPrompt } from "../training/eval/panel";
import { createPolicyEvaluator, FIXED_BASELINES, panelCatalog } from "../training/eval/policies";

const DATA = "training/data";
const EXPORTS = join(DATA, "exports");
const RESEARCH = "catalog/research";
const SEED = 20261129;
const PLANNER_TIME = Date.UTC(2026, 10, 29);
const BOOTSTRAP_ITERATIONS = 2_000;
const EMPIRICAL_BASELINES = ["popularity", "matrix-factorization", "knn"] as const;
const BASELINES = [...FIXED_BASELINES, ...EMPIRICAL_BASELINES];
const EXTERNAL_PROTOCOL = { labelClass: "judge-score", protocol: "arb-2026-08-29-original" } as const;

async function load(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    throw new Error(`Missing evaluation input ${path}. Run pnpm routerlm:data to assemble the frozen corpus.`);
  }
}

const [freezeText, corpusText, snapshotText, overlayText, profileText, priorText, rankerText] = await Promise.all([
  load(join(EXPORTS, "freeze.json")), load(join(EXPORTS, "corpus.json")), load("catalog/snapshot.json"),
  load(join(RESEARCH, "routing-catalog.json")), load(join(RESEARCH, "index.json")),
  load(join(RESEARCH, "router-prior.v1.json")), load(join(RESEARCH, "router-model.json")),
]);
const { freeze, corpus } = verifyFreeze({ freeze: freezeText, corpus: corpusText, snapshot: snapshotText, overlay: overlayText });
const snapshot = mergeResearchOverlay(parseCatalogSnapshot(snapshotText), researchOverlaySchema.parse(JSON.parse(overlayText)));
if (snapshot.version !== freeze.catalog.version) throw new Error("Catalog version does not match the data freeze.");

const policy = defaultPolicy();
const research = ProfileIndex.parse(profileText);
const prior = parsePriorArtifact(priorText);
const legacy = parseRouterModel(rankerText);
const ranker = createRanker(legacy);
const empirical = fitEmpiricalBaselines({
  prompts: corpus.prompts, outcomes: corpus.outcomes, sources: freeze.sources, modelFeatures: snapshot.models,
});

function evaluateExternalPanel(input: {
  prompts: readonly FrozenPrompt[];
  outcomes: readonly FrozenOutcome[];
  pool: string[];
  strata: ReadonlyMap<string, Record<string, string>>;
}) {
  const panel = panelCatalog(snapshot, input.pool);
  const evaluate = createPolicyEvaluator({
    context: { catalog: panel, policy, research, ranker, seed: SEED, now: PLANNER_TIME }, prior,
  });
  const scores = indexScores(input.outcomes, new Set(input.pool));
  const priorDecisions = new Map<string, number>();
  const exclusions = new Map<string, { prompts: number; reasons: Set<string> }>();
  const empiricalPicks = Object.fromEntries(EMPIRICAL_BASELINES.map((name) => [name, null]));
  const rows: EvaluationRow[] = input.prompts.map((prompt) => {
    const plan = evaluate(prompt);
    priorDecisions.set(plan.priorDecision, (priorDecisions.get(plan.priorDecision) ?? 0) + 1);
    for (const { id, reasons } of plan.excluded) {
      const item = exclusions.get(id) ?? { prompts: 0, reasons: new Set<string>() };
      item.prompts++;
      for (const reason of reasons) item.reasons.add(reason);
      exclusions.set(id, item);
    }
    const sourceId = prompt.references.find((ref) => ref.dataset === AUTOBENCH.id)?.sourceId;
    const publisher = sourceId ? input.strata.get(sourceId) : undefined;
    if (!publisher) throw new Error("An external prompt has no verified question metadata.");
    return {
      promptHash: prompt.promptHash, cluster: prompt.cluster, scores: scores.get(prompt.promptHash) ?? {},
      eligible: plan.eligible, picks: { ...plan.picks, ...empiricalPicks }, strata: { ...publisher, ...plan.strata },
    };
  });
  const summarize = (members: readonly EvaluationRow[], stratifiedIntervals: boolean) => summarizeEvaluation(members, BASELINES, {
    seed: SEED, bootstrapIterations: BOOTSTRAP_ITERATIONS, stratifiedIntervals,
    comparisonBaselines: FIXED_BASELINES,
  });
  const completePool = rows.filter((row) => input.pool.every((id) => Object.hasOwn(row.scores, id)));
  const { strata: _strata, ...completePoolSensitivity } = summarize(completePool, false);
  return {
    pool: input.pool,
    observedCells: input.outcomes.length,
    clusters: new Set(rows.map(({ cluster }) => cluster)).size,
    priorDecisions: Object.fromEntries(priorDecisions),
    excluded: Object.fromEntries([...exclusions].map(([id, { prompts, reasons }]) => [id, { prompts, reasons: [...reasons].sort() }])),
    empiricalBaselines: "Only fixed policies are scored on this external diagnostic panel.",
    summary: summarize(rows, true),
    completePoolSensitivity,
    selections: rows.map(({ promptHash, cluster, eligible, picks }) => ({ promptHash, cluster, eligible, picks })),
  };
}

const externalPrompts = corpus.prompts.filter((prompt) => prompt.split === "external-test" &&
  prompt.references.some((ref) => ref.dataset === AUTOBENCH.id && ref.use === "external-evaluation"));
const externalHashes = new Set(externalPrompts.map(({ promptHash }) => promptHash));
const externalOutcomes = corpus.outcomes.filter((row) => externalHashes.has(row.promptHash) && row.dataset === AUTOBENCH.id &&
  row.protocol === EXTERNAL_PROTOCOL.protocol && row.labelClass === EXTERNAL_PROTOCOL.labelClass);
if (externalPrompts.length === 0 || externalOutcomes.length === 0) {
  throw new Error("No AutoBench observations in this freeze. Assemble the pinned publisher data with pnpm routerlm:data --fetch-autobench.");
}
const externalSource = freeze.sources.find((source) => source.dataset === AUTOBENCH.id);
if (externalSource?.revision !== AUTOBENCH.revision || externalSource.status !== "external-evaluation" ||
    externalSource.license !== AUTOBENCH.license) throw new Error("AutoBench source ledger differs from the pinned evaluation release.");
const questionMetadata = autoBenchStrata(await load(join(DATA, "cache", AUTOBENCH.id, "questions.csv")));
const external = evaluateExternalPanel({
  prompts: externalPrompts, outcomes: externalOutcomes, strata: questionMetadata,
  pool: freeze.candidates.flatMap(({ modelId }) => modelId ? [modelId] : []).sort(),
});

const approvedSources = new Set(freeze.sources.filter((source) => source.status === "training" && source.license?.trim())
  .map(({ dataset }) => dataset));
const devPrompts = corpus.prompts.filter((prompt) => prompt.split === "development");
const developmentReferences = new Map(devPrompts.map((prompt) => [
  prompt.promptHash, new Set(prompt.references.filter((ref) => ref.use === "training" && approvedSources.has(ref.dataset)).map((ref) => ref.dataset)),
]));
const devOutcomes = corpus.outcomes.filter((row) => developmentReferences.get(row.promptHash)?.has(row.dataset) &&
  row.protocol === empirical.fitProtocol?.protocol && row.labelClass === empirical.fitProtocol?.labelClass);
const fitDataGate = {
  result: empirical.trainingPrompts >= 20_000 && empirical.trainingModels >= 8 ? "count thresholds met" : "blocked",
  trainingPrompts: empirical.trainingPrompts, trainingModels: empirical.trainingModels, trainingOutcomes: empirical.trainingOutcomes,
  minimumPrompts: 20_000, minimumModels: 8,
};
const report = {
  version: "routerlm-eval-v1",
  input: {
    freezeSha256: sha256(freezeText), corpusSha256: freeze.dataSha256, catalog: freeze.catalog,
    profileSha256: sha256(profileText), priorSha256: sha256(priorText), rankerSha256: sha256(rankerText),
    policySha256: sha256(canonicalJson(policy)),
    priorTrainedAt: prior.trainedAt, legacyTrainedAt: legacy.trainedAt,
    seed: SEED, plannerTime: new Date(PLANNER_TIME).toISOString(), bootstrapIterations: BOOTSTRAP_ITERATIONS,
  },
  empirical: { fitDataGate, fitProtocol: empirical.fitProtocol, unavailableReason: empirical.unavailableReason },
  development: {
    prompts: devPrompts.length, comparableOutcomes: devOutcomes.length,
    gate: devOutcomes.length === 0 ? "blocked: no comparable held-out development outcomes" : "pending: predeclare the cohort and practical effect size",
  },
  externalDiagnostic: { dataset: AUTOBENCH.id, revision: AUTOBENCH.revision, ...EXTERNAL_PROTOCOL, ...external },
};
const path = join(EXPORTS, "wave-3-evaluation.json");
await writeFile(path, JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify({
  report: path, prompts: external.summary.rows, scores: external.observedCells, eligible: external.summary.oracle,
  strongest: external.summary.strongestBaseline, oracleGap: external.summary.strongestOracleGap,
  fitDataGate, development: report.development,
}, null, 2));
