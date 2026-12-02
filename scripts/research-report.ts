/**
 * Regenerate `catalog/research/report.md` from the cached raw sources without
 * rewriting the artifacts. Useful in review and CI.
 */
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { buildResearch, type ModelsDevProvider, type OpenRouterModel, type SwebenchSplit } from "../server/research/build";
import { renderResearchReport } from "../server/research/report";
import { RESEARCH_SOURCES } from "./research-collect";

const ROOT = resolve(process.cwd(), "catalog/research");

interface RawMeta {
  id: string;
  retrievedAt: string;
}

async function main(): Promise<void> {
  const meta = JSON.parse(await readFile(resolve(ROOT, "raw/_index.json"), "utf8")) as RawMeta[];
  const read = (file: string) => readFile(resolve(ROOT, "raw", file), "utf8");
  const retrievedAt = meta.map((entry) => entry.retrievedAt).sort().at(-1) ?? new Date().toISOString();

  const result = buildResearch({
    modelsDev: JSON.parse(await read("modelsdev.json")) as Record<string, ModelsDevProvider>,
    openrouter: JSON.parse(await read("openrouter.json")) as { data?: OpenRouterModel[] },
    aiderYaml: await read("aider.yml"),
    swebench: Object.entries(JSON.parse(await read("swebench.json")) as Record<string, SwebenchSplit>)
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([, split]) => split),
    retrievedAt,
  });

  await writeFile(
    resolve(ROOT, "report.md"),
    renderResearchReport({ result, retrievedAt, sources: RESEARCH_SOURCES }),
  );
  console.log(`[research] report regenerated for ${result.records.length} models`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
