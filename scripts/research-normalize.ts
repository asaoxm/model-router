/**
 * Normalise cached raw sources into the research artifacts:
 *
 *   catalog/research/models.jsonl     one canonical model per line
 *   catalog/research/sources.jsonl    every source, with license and purpose
 *   catalog/research/index.json       compact runtime index
 *   catalog/research/report.md        coverage, evidence, conflicts, gaps
 *
 * Reads only the cache, so `--offline` is the default behaviour and re-runs are
 * byte-identical.
 */
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { buildResearch, type ModelsDevProvider, type OpenRouterModel, type SwebenchSplit } from "../server/research/build";
import { renderResearchReport } from "../server/research/report";
import { RESEARCH_SOURCES } from "./research-collect";

interface RawMeta {
  id: string;
  url: string;
  title: string;
  file: string;
  retrievedAt: string;
  license: string;
  usedFor: string[];
}

const ROOT = resolve(process.cwd(), "catalog/research");

async function readRaw(file: string): Promise<string> {
  try {
    return await readFile(resolve(ROOT, "raw", file), "utf8");
  } catch {
    throw new Error(`Missing raw/${file}. Run \`npm run research:collect\` first.`);
  }
}

async function main(): Promise<void> {
  const meta = JSON.parse(await readFile(resolve(ROOT, "raw/_index.json"), "utf8")) as RawMeta[];
  const byId = new Map(meta.map((entry) => [entry.id, entry]));
  const modelsDev = JSON.parse(await readRaw("modelsdev.json")) as Record<string, ModelsDevProvider>;
  const openrouter = JSON.parse(await readRaw("openrouter.json")) as { data?: OpenRouterModel[] };
  const aiderYaml = await readRaw("aider.yml");
  const swebenchHtml = await readRaw("swebench.json");
  const swebench = JSON.parse(swebenchHtml) as Record<string, SwebenchSplit>;

  const retrievedAt = meta
    .map((entry) => entry.retrievedAt)
    .sort()
    .at(-1) ?? new Date().toISOString();

  const result = buildResearch({
    modelsDev,
    openrouter,
    aiderYaml,
    swebench: Object.entries(swebench)
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([, split]) => split),
    retrievedAt,
  });

  if (result.records.length === 0) throw new Error("Normalisation produced no models; refusing to write empty artifacts.");
  if (result.records.length < 1_000) {
    console.warn(`[research] only ${result.records.length} canonical models; the 1,000 gate is not met (reported, not padded).`);
  }

  await writeFile(
    resolve(ROOT, "models.jsonl"),
    result.records.map((record) => JSON.stringify(record)).join("\n") + "\n",
  );
  await writeFile(resolve(ROOT, "index.json"), `${JSON.stringify(result.index, null, 2)}\n`);
  await writeFile(
    resolve(ROOT, "sources.jsonl"),
    RESEARCH_SOURCES.map((source) => {
      const raw = byId.get(source.id);
      return JSON.stringify({
        id: source.id,
        url: source.url,
        title: source.title,
        retrievedAt: raw?.retrievedAt ?? retrievedAt,
        license: source.license,
        usedFor: source.usedFor,
        ...(raw ? { sha256: (raw as RawMeta & { sha256?: string }).sha256 ?? null } : {}),
      });
    }).join("\n") + "\n",
  );
  await writeFile(
    resolve(ROOT, "report.md"),
    renderResearchReport({ result, retrievedAt, sources: RESEARCH_SOURCES }),
  );

  console.log(
    `[research] ${result.records.length} models, ${result.index.counts.measured} with measured evidence, ${result.index.counts.vendors} vendors -> catalog/research/`,
  );
  console.log(
    `[research] matched aider ${result.stats.aiderMatched}/${result.stats.aiderRows}, swebench ${result.stats.swebenchMatched}/${result.stats.swebenchRows}`,
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
