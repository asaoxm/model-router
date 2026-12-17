/**
 * Train the frozen router prior from committed data only.
 *
 *   npm run train:prior
 *
 * Inputs:
 *   - catalog/research/models.jsonl (candidate features + evidence labels)
 *   - the 60 built-in prompts (query/cluster features only; no text is stored)
 *
 * There is no network call and no clock read: the same checkout always produces
 * the same artifact, which is what makes the content hash meaningful.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { builtinSuite, BUILTIN_LICENSE } from "../server/bench/sources/builtin";
import { hashString, hashValue } from "../server/core/rng";
import type { Category } from "../server/research/types";
import { researchModelSchema } from "../server/research/schema";
import { serializePriorArtifact } from "../server/router/prior/artifact";
import { buildPairs, priorModelFromResearch, promptsFromBuiltin } from "../server/router/prior/dataset";
import { trainPrior } from "../server/router/prior/train";

const ROOT = resolve(process.cwd(), "catalog/research");

function main(): void {
  const text = readFileSync(resolve(ROOT, "models.jsonl"), "utf8");
  const records = text
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => researchModelSchema.parse(JSON.parse(line)));

  const models = records.map(priorModelFromResearch);
  const prompts = promptsFromBuiltin();
  const pairs = buildPairs(models, prompts);

  const labelCounts = { measured: 0, weakAffinity: 0, unknownEvidence: 0, weakPreference: 0 };
  for (const model of models) {
    for (const category of Object.keys(model.affinity) as Category[]) {
      const evidence = model.evidence[category] ?? 0;
      if (evidence >= 2) labelCounts.measured++;
      else if (evidence === 1) labelCounts.weakAffinity++;
      else labelCounts.unknownEvidence++;
    }
  }

  const suite = builtinSuite(Date.UTC(2026, 0, 1));
  const trainedAt = records.map((record) => record.provenance.updatedAt).sort().at(-1) ?? "2026-11-01T00:00:00.000Z";

  const artifact = trainPrior({
    pairs,
    trainedAt,
    labelCounts,
    datasets: [
      {
        id: "research-models",
        path: "catalog/research/models.jsonl",
        hash: hashString(text),
        rows: records.length,
        license: "models.dev MIT plus cited sources (see catalog/research/sources.jsonl)",
        labelClass: "measured+weak-affinity",
        redistributable: true,
      },
      {
        id: "builtin-smoke",
        path: "server/bench/sources/builtin.ts",
        hash: hashValue(
          suite.tasks.map((task) => ({
            id: task.id,
            category: task.category,
            text: task.messages.map((message) => message.content).join("\n"),
          })),
        ),
        rows: suite.tasks.length,
        license: BUILTIN_LICENSE,
        labelClass: "prompt-category",
        redistributable: true,
      },
    ],
    notes: [
      "The query-side corpus is only the 60 committed built-in prompts, so cluster-out intervals are coarse.",
      "Models without an A/B/C evidence entry are excluded from pairs rather than scored as mediocre.",
    ],
  });

  writeFileSync(resolve(ROOT, "router-prior.v1.json"), serializePriorArtifact(artifact));

  const metrics = artifact.metrics;
  console.log(`[prior] ${pairs.length} pairs, ${artifact.categories.length} categories, ${artifact.manifest.omittedCategories.length} omitted`);
  console.log(
    `[prior] pairwise ${metrics.pairwiseAccuracy} | model-out ${metrics.bySplit["model-out"]?.accuracy ?? 0} (${metrics.bySplit["model-out"]?.pairs ?? 0}) | family-out ${metrics.bySplit["family-out"]?.accuracy ?? 0} (${metrics.bySplit["family-out"]?.pairs ?? 0}) | cluster-out ${metrics.bySplit["cluster-out"]?.accuracy ?? 0} (${metrics.bySplit["cluster-out"]?.pairs ?? 0})`,
  );
  for (const [category, row] of Object.entries(metrics.byCategory)) {
    console.log(
      `[prior]   ${category}: ${row.pairs} pairs, ${row.heldOutPairs} held out @ ${row.accuracy}`,
    );
  }
  console.log(
    `[prior] measured ${metrics.byLabelClass.measured?.pairs ?? 0} pairs @ ${metrics.byLabelClass.measured?.accuracy ?? 0} | weak-affinity ${metrics.byLabelClass["weak-affinity"]?.pairs ?? 0} pairs @ ${metrics.byLabelClass["weak-affinity"]?.accuracy ?? 0}`,
  );
  console.log(
    `[prior] Brier ${metrics.calibration.brier} ECE ${metrics.calibration.ece} | n-gram ${metrics.ngramAblation.withNgrams} vs ${metrics.ngramAblation.withoutNgrams} | regret ${metrics.meanRegret}`,
  );
  console.log(`[prior] labels ${JSON.stringify(labelCounts)}`);
  console.log(`[prior] wrote catalog/research/router-prior.v1.json (contentHash ${artifact.contentHash})`);
}

main();
