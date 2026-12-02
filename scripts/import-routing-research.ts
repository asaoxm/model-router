import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { researchOverlaySchema } from "../server/catalog/research-overlay";
import type { ModelResearch } from "../server/catalog/schema";

const directory = process.argv[2];
if (!directory) throw new Error("Usage: npm run catalog:import-research -- <research CSV directory>");

function csv(file: string): Record<string, string>[] {
  const input = readFileSync(resolve(directory!, file), "utf8").replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < input.length; i++) {
    const char = input[i]!;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (input[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (char === '"' && !cell) quoted = true;
    else if (char === ",") { row.push(cell); cell = ""; }
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && input[i + 1] === "\n") i++;
      row.push(cell);
      if (row.some(Boolean)) rows.push(row);
      row = [];
      cell = "";
    } else cell += char;
  }
  if (quoted) throw new Error(file + " ends inside a quoted field");
  if (row.length || cell) rows.push([...row, cell]);
  const [header = [], ...body] = rows;
  return body.map((fields) => {
    if (fields.length !== header.length) throw new Error("Inconsistent CSV width in " + file);
    return Object.fromEntries(header.map((column, i) => [column, fields[i]!]));
  });
}

const types = new Map(csv("data_dictionary.csv").map((row) => [row.column, row.type]));
const sourceRows = csv("sources.csv").filter((row) => row.access_status === "ok");
const sourceById = new Map(sourceRows.map((row) => [row.source_id, row]));
const sourceIdsByModel = new Map<string, Set<string>>();
for (const row of csv("field_sources.csv")) {
  if (!row.real_model_key || !row.source_id || row.note?.startsWith("Offer: ")) continue;
  const assigned = sourceIdsByModel.get(row.real_model_key) ?? new Set<string>();
  assigned.add(row.source_id);
  sourceIdsByModel.set(row.real_model_key, assigned);
}
const scores = new Map(csv("capability_scores.csv").map((row) => [row.real_model_key, row]));
const training = new Map(csv("training_info.csv").map((row) => [row.real_model_key, row]));
const codeObservations = new Map<string, NonNullable<ModelResearch["codeObservation"]>>();
for (const row of csv("benchmarks_long.csv")) {
  if (row.benchmark_id !== "epoch_mirrorcode" || row.self_reported !== "false" || row.unit !== "percent"
    || !row.setting?.endsWith("effort=max") || !row.run_date || !row.real_model_key) continue;
  const previous = codeObservations.get(row.real_model_key);
  if (!previous || previous.runDate < row.run_date) codeObservations.set(row.real_model_key, {
    benchmark: "MirrorCode", percent: Number(row.value), runDate: row.run_date, setting: "max effort",
  });
}
const models: ModelResearch[] = csv("models_core.csv").map((row) => {
  const id = row.real_model_key!;
  const facts: ModelResearch["facts"] = {};
  for (const [key, value] of Object.entries({ ...row, ...training.get(id) })) {
    if (key === "real_model_key" || !value) continue;
    const type = types.get(key);
    facts[key] = type === "number" ? Number(value) : type === "boolean" ? value === "true" : value;
  }
  const measured: ModelResearch["scores"] = {};
  const score = scores.get(id);
  for (const category of ["code", "math", "reasoning"]) {
    const affinity = score?.[category + "_affinity"];
    const lower = score?.[category + "_lower_bound"];
    if (score?.[category + "_evidence_level"] === "B" && affinity && lower) {
      measured[category] = { affinity: Number(affinity), lower: Number(lower) };
    }
  }
  const ids = sourceIdsByModel.get(id) ?? new Set();
  const codeObservation = codeObservations.get(id);
  if (Object.keys(measured).length || codeObservation) ids.add("epoch_internal_runs");
  const sources = [...ids].flatMap((key) => {
    const source = sourceById.get(key);
    return source?.url && source.publisher ? [{ url: source.url, publisher: source.publisher }] : [];
  });
  return { id, facts, scores: measured, sources, ...(codeObservation ? { codeObservation } : {}) };
});

// The research inventory may list thousands of reseller prices. Keep direct
// offers here. Existing reseller endpoints already have their own catalog.
const directProviders: Record<string, string> = {
  openai: "openai", anthropic: "anthropic", google: "google", xai: "xai",
  mistral: "mistral", deepseek: "deepseek", cohere: "cohere", perplexity: "perplexity",
};
const offers = csv("provider_offers.csv").flatMap((row) => {
  const id = row.real_model_key!;
  const provider = row.provider!;
  if (directProviders[id.split("/")[0] ?? ""] !== provider || row.provider_model_id !== id.split("/").slice(1).join("/")) return [];
  if (!row.input_price || !row.output_price || !(Number(row.context_window) > 0)) return [];
  return [{
    id, provider, upstream: row.provider_model_id,
    input: Number(row.input_price), output: Number(row.output_price), context: Number(row.context_window),
    status: row.availability_note || null,
    availabilityRestricted: /verification required|restricted|limited availability/i.test(row.availability_note ?? ""),
  }];
});
const routedProfiles = csv("routing_profiles.csv").map((row) => ({
  name: row.display_name,
  surface: row.surface,
  planner: row.planner_model_key,
  executor: row.executor_model_key,
  url: sourceById.get(row.source_id)?.url,
}));
const date = sourceRows.map((row) => row.retrieved_at ?? "").filter(Boolean).sort().at(-1)?.slice(0, 10);
const output = researchOverlaySchema.parse({ date, models, offers, routedProfiles });
writeFileSync(resolve("catalog/research/routing-catalog.json"), JSON.stringify(output) + "\n");
console.log("Imported", models.length, "model records and", offers.length, "direct offers");
