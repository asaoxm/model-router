/**
 * Train the learned router from the research knowledge base and write
 * `catalog/research/router-model.json`.
 *
 *   npm run train:router
 *
 * Deterministic: the same research artifact produces the same weights.
 */
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { researchModelSchema } from "../server/research/schema";
import type { Category } from "../server/research/types";
import { evidenceCode } from "../server/research/affinity";
import { trainRanker, type TrainingModel } from "../server/router/learned/train";

const ROOT = resolve(process.cwd(), "catalog/research");

async function main(): Promise<void> {
  const text = await readFile(resolve(ROOT, "models.jsonl"), "utf8").catch(() => {
    throw new Error("catalog/research/models.jsonl is missing. Run `npm run research:normalize` first.");
  });

  const records = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => researchModelSchema.parse(JSON.parse(line)));

  const models: TrainingModel[] = records.map((record) => {
    const affinity: TrainingModel["affinity"] = {};
    const evidence: TrainingModel["evidence"] = {};
    for (const [category, profile] of Object.entries(record.profile.categories) as [
      Category,
      (typeof record.profile.categories)[Category],
    ][]) {
      if (profile.affinity === null) continue;
      affinity[category] = profile.affinity;
      evidence[category] = evidenceCode(profile.evidence);
    }
    const features = new Set(
      Object.entries(record.features)
        .filter(([, value]) => value?.value === true)
        .map(([key]) => key),
    );
    return {
      id: record.id,
      tier: record.profile.tier,
      affinity,
      evidence,
      pricePerMTok:
        Number(record.pricing.inputPerMTok?.value ?? 0) + Number(record.pricing.outputPerMTok?.value ?? 0),
      contextLength: Number(record.limits.contextWindow?.value ?? 0),
      hasTools: features.has("tools"),
      hasVision: features.has("vision") || record.modalities.input.includes("image"),
      hasReasoning: features.has("reasoning"),
      hasStructured: features.has("structuredOutputs"),
      openWeights: record.architecture.openWeights?.value === true,
    };
  });

  const trainedAt = records.map((record) => record.provenance.updatedAt).sort().at(-1) ?? new Date().toISOString();
  const artifact = trainRanker(models, { trainedAt });

  await writeFile(resolve(ROOT, "router-model.json"), `${JSON.stringify(artifact, null, 2)}\n`);

  const metrics = artifact.metrics;
  console.log(
    `[train] ${metrics.models} models, ${metrics.pairsTrained} pairs trained, held-out pairs ${metrics.heldOutPairs}`,
  );
  console.log(
    `[train] pairwise ${metrics.pairwiseAccuracy} (held-out ${metrics.heldOutAccuracy}), top-1 ${metrics.top1Accuracy}, top-3 ${metrics.top3Recall}, mean regret ${metrics.meanRegret}, within 0.02 ${metrics.top1WithinTolerance}`,
  );
  console.log(`[train] wrote catalog/research/router-model.json (${artifact.categories.length} category weight vectors)`);
  if (metrics.pairwiseAccuracy < 0.6) {
    console.warn("[train] accuracy below 0.6; do not rely on learned ordering over an explicit provider.sort");
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
