import { z } from "zod";
import type { CatalogIndex } from "../../server/catalog/index";
import { parseCsvRows } from "../../server/bench/sources/parse";
import type { OutcomeInput, PromptInput } from "./curation";
import { AUTOBENCH } from "./sources";

const poolSchema = z.object({
  members: z.array(z.object({ display_id: z.string().min(1), openrouter_id: z.string().min(1), family: z.string().min(1) })),
});

const providerAliases: Readonly<Record<string, string>> = { "z-ai": "zhipuai" };

function readColumns<const T extends string>(text: string, file: string, columns: readonly T[]): Record<T, string>[] {
  const [header, ...rows] = parseCsvRows(text);
  const indices = columns.map((key) => header?.indexOf(key) ?? -1);
  if (indices.some((index) => index < 0)) throw new Error(`Missing required columns in ${file}.`);
  return rows.map((row) => {
    if (row.length !== header!.length) throw new Error(`Invalid column count in ${file}.`);
    return Object.fromEntries(columns.map((key, index) => [key, row[indices[index]!]!])) as Record<T, string>;
  });
}

export function projectAutoBench(
  files: { "questions.csv": string; "matrix.csv": string; "pool.json": string },
  catalog: Pick<CatalogIndex, "resolveId">,
) {
  const pool = poolSchema.parse(JSON.parse(files["pool.json"])).members;
  const candidates = pool.map((member) => {
    const [author, ...name] = member.openrouter_id.split("/");
    const alias = providerAliases[author ?? ""];
    const modelId = catalog.resolveId(member.openrouter_id) ?? (alias ? catalog.resolveId(`${alias}/${name.join("/")}`) : null);
    return { sourceId: member.openrouter_id, displayId: member.display_id, modelId, family: member.family.trim().toLowerCase() };
  });
  const byDisplayId = new Map(candidates.map((row) => [row.displayId, row]));
  if (byDisplayId.size !== candidates.length) throw new Error("Ambiguous model display identifiers in AutoBench pool.");

  const prompts: PromptInput[] = readColumns(files["questions.csv"], "questions.csv", ["prompt_id", "question"]).map((row) => ({
    dataset: AUTOBENCH.id, sourceId: row.prompt_id, text: row.question, use: AUTOBENCH.use,
  }));
  const promptIds = new Set(prompts.map((row) => row.sourceId));
  if (promptIds.size !== prompts.length || promptIds.has("")) throw new Error("Invalid prompt identifiers in AutoBench questions.");

  const rows = readColumns(files["matrix.csv"], "matrix.csv", ["prompt_id", "model", "score", "n_judges", "source"]);
  const outcomes: OutcomeInput[] = [];
  const skipped = { laterProtocol: 0, missingScore: 0, unknownModel: 0, unknownPrompt: 0 };
  for (const row of rows) {
    // Subsequent fill runs have a separate scoring protocol and some alternative candidates.
    if (row.source !== "original") {
      skipped.laterProtocol++;
      continue;
    }
    if (!promptIds.has(row.prompt_id)) {
      skipped.unknownPrompt++;
      continue;
    }
    const score = Number(row.score);
    const judges = Number(row.n_judges);
    if (!row.score.trim() || !Number.isInteger(judges) || judges <= 0 || !Number.isFinite(score) || score < 0 || score > 5 + 1e-12) {
      skipped.missingScore++;
      continue;
    }
    const model = byDisplayId.get(row.model);
    if (!model?.modelId) {
      skipped.unknownModel++;
      continue;
    }
    outcomes.push({
      dataset: AUTOBENCH.id, sourceId: row.prompt_id, modelId: model.modelId, family: model.family,
      labelClass: "judge-score", protocol: "arb-2026-08-29-original", score: Math.min(1, score / 5),
    });
  }
  return { prompts, outcomes, candidates, sourceRows: rows.length, skipped };
}
