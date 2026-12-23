/**
 * Trains the gateway's value artifact on the whole local-and-cloud panel and the short prompts:
 *
 *   npx tsx training/towers/value-train.ts <unpacked Epoch folder>
 *
 * Models are placed as `unseen-eval.ts` tested with "never seen, Epoch index"; `value-short.ts`
 * tests the short prompts.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { valueArtifactSchema, type ValueArtifact } from "../../server/router/value/predict";
import { PANEL_FOLDER, type PanelData } from "./cloud-panel-data";
import { estimateError, familyDates, fitIndexGuess, indexTable, readEpochIndex, releaseDates } from "./epoch-index";
import { shortPrompts } from "./short-prompts";
import { fitPrompts, mean, panelOffsets, round, SLOPE } from "./value-fit";

const OUTPUT = "catalog/research/router-value.v1.json";
const epochFolder = process.argv[2];
if (!epochFolder) throw new Error("Usage: npx tsx training/towers/value-train.ts <unpacked Epoch folder>");

const epoch = readEpochIndex(epochFolder);
const recent = epoch.filter((model) => model.facts.released! >= "2025-12-22").map((model) => model.index).sort((a, b) => a - b);
const data = JSON.parse(readFileSync(join(PANEL_FOLDER, "dataset.json"), "utf8")) as PanelData;
const panel = panelOffsets(data);
const ability = {
  index: indexTable(epoch), families: familyDates(), released: releaseDates(), weights: fitIndexGuess(epoch).map(round),
  // An offset error is worth this many index points.
  publishedSd: round(Math.sqrt(mean(panel.misses.map((miss) => miss * miss))) / panel.line[1]! * 10),
  estimatedSd: round(estimateError(epoch)),
  // Without a published score, a model may not outrank the median scored release of the last year.
  estimatedCap: recent[Math.floor(recent.length / 2)]!,
};
const { outlooks, typical } = fitPrompts(data, shortPrompts(), panel, ability);
const artifact = valueArtifactSchema.parse({
  version: "router-value.v1", generatedAt: "2026-12-23",
  sources: [
    { name: "LLMRouterBench per-prompt results", url: "https://huggingface.co/datasets/NPULH/LLMRouterBench", license: "MIT" },
    { name: "Epoch Capabilities Index, Epoch AI", url: "https://epoch.ai/benchmarks", license: "CC BY 4.0" },
    { name: "Models.dev", url: "https://github.com/anomalyco/models.dev", license: "MIT" },
  ],
  ...outlooks(), slope: SLOPE, typical: typical(), offset: panel.line.map(round), ability,
} satisfies ValueArtifact);
writeFileSync(OUTPUT, `${JSON.stringify(artifact)}\n`);
console.log(`${OUTPUT}: ${(JSON.stringify(artifact).length / 1024).toFixed(0)} KB, offset ${artifact.offset.join(", ")}, sd ${artifact.ability.publishedSd} and ${artifact.ability.estimatedSd}, length ${artifact.direct.tokenFactor} x tokens^${artifact.direct.tokenSlope}, ${artifact.reasoning.tokenFactor} x tokens^${artifact.reasoning.tokenSlope}`);
