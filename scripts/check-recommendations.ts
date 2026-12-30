/**
 * Scores recommendations on hand-written tasks (fixtures/recommend-cases.jsonl), with no key and no model call:
 *
 *   npx tsx scripts/check-recommendations.ts dev      while changing the router
 *   npx tsx scripts/check-recommendations.ts final    once, after a finished change
 *
 * A case names the kind of work, never the right model. Every suggestion is checked for known mistakes.
 */
import { readFileSync } from "node:fs";
import { loadCatalogIndex } from "../server/catalog/load";
import { createCatalogApi } from "../server/gateway/catalog-api";
import { isModifiedCopy, modelGroup } from "../server/router/model-identity";
import { defaultPolicy } from "../server/router/policy";
import { createValueRouter, isSpecialPurpose, parseValueArtifact } from "../server/router/value/rank";
import { smartRoutingSchema, type SmartRoutingResult } from "../src/lib/api/schemas";

interface Case { id: string; split: "dev" | "final"; work: "chat" | "agent"; image?: boolean; prompt: string }
const split = process.argv[2];
if (split !== "dev" && split !== "final") throw new Error("Usage: npx tsx scripts/check-recommendations.ts <dev|final>");

const read = (path: string) => readFileSync(path, "utf8");
const catalog = loadCatalogIndex(read("catalog/snapshot.json"), read("catalog/research/routing-catalog.json"));
const app = createCatalogApi({ clock: { now: () => catalog.generatedAt }, routing: {
  catalog, policy: defaultPolicy(), configuredProviders: new Set(), value: createValueRouter(parseValueArtifact(read("catalog/research/router-value.v1.json"))),
} });

function mistakes(result: SmartRoutingResult, test: Case): string[] {
  const found: string[] = [];
  const picks = result.picks.flatMap(({ option }) => option ?? []);
  const groups = result.overall.map(({ modelId }) => modelGroup(modelId));
  if (new Set(groups).size < groups.length) found.push("the same model twice");
  for (const option of new Set([...result.overall, ...picks])) {
    if (option.estimatedCostUsd === 0) found.push(`${option.modelId} at ${option.providerId} looks free`);
    if (isModifiedCopy(option.modelId) || isSpecialPurpose(option.modelId)) found.push(`${option.modelId} is not a general model`);
    if (test.image && !catalog.getModel(option.modelId)?.modalities.input.includes("image")) found.push(`${option.modelId} cannot see images`);
  }
  for (const kind of ["best", "value"]) if (!result.picks.find((pick) => pick.kind === kind)?.option) found.push(`no pick for ${kind}`);
  if (test.work === "agent" && picks.some(({ estimatedCostUsd }) => (estimatedCostUsd ?? 1) < 0.01)) found.push("a coding task priced as one reply");
  return found;
}

const cases = read("fixtures/recommend-cases.jsonl").trim().split("\n").map((line) => JSON.parse(line) as Case).filter((test) => test.split === split);
let rightWork = 0, clean = 0;
const chosen = new Map<string, number>();
for (const test of cases) {
  const response = await app.request("/admin/api/routing/recommend", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: test.prompt, ...(test.image ? { inputModalities: ["image"] } : {}) }) });
  const result = smartRoutingSchema.parse(await response.json());
  const found = mistakes(result, test);
  if (result.work.kind === test.work) rightWork += 1; else console.log(`${test.id}: took ${test.work} work for ${result.work.kind}: ${test.prompt.slice(0, 90)}`);
  if (found.length) console.log(`${test.id}: ${found.join("; ")}`); else clean += 1;
  for (const { kind, option } of result.picks) if (option) {
    const key = `${test.work} ${kind}: ${option.modelId}`;
    chosen.set(key, (chosen.get(key) ?? 0) + 1);
  }
}
console.log(`${split}: right kind of work ${rightWork}/${cases.length}, suggestions without a mistake ${clean}/${cases.length}`);
for (const [key, count] of [...chosen].sort()) console.log(`  ${key} × ${count}`);
