import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { mergedSnapshot } from "../server/catalog/load";
import { CHECKED_AT_BUILD, WORKER_CATALOG_ASSETS } from "../server/catalog/worker-assets";
import { profileIndexSchema } from "../server/research/schema";
import { parseRouterModel } from "../server/router/learned/ranker";
import { parseValueArtifact } from "../server/router/value/rank";

const M_TIME_CANDIDATES = [
  "catalog/snapshot.json",
  "worker.ts",
  "wrangler.jsonc",
  "next.config.ts",
];

async function latestModifiedMs(): Promise<number> {
  const mtimes = await Promise.all(
    M_TIME_CANDIDATES.map(async (path) => {
      try {
        return Math.round((await stat(path)).mtimeMs);
      } catch {
        return 0;
      }
    }),
  );
  return Math.max(0, ...mtimes);
}

const mainMtimeMs = await latestModifiedMs();

// Everything is validated here, once, so a cold start does not have to.
const input = (path: string) => readFile(path, "utf8");
const [snapshot, overlay, research, ranker, value] = await Promise.all([
  input("catalog/snapshot.json"), input("catalog/research/routing-catalog.json"), input("catalog/research/index.json"),
  input("catalog/research/router-model.json"), input("catalog/research/router-value.v1.json"),
]);
const catalog = mergedSnapshot(snapshot, overlay);
const prepared = {
  [WORKER_CATALOG_ASSETS.snapshot]: { ...catalog, generatedAt: Math.max(catalog.generatedAt, mainMtimeMs) },
  [WORKER_CATALOG_ASSETS.research]: profileIndexSchema.parse(JSON.parse(research)),
  [WORKER_CATALOG_ASSETS.ranker]: parseRouterModel(ranker),
  [WORKER_CATALOG_ASSETS.value]: parseValueArtifact(value),
};
await Promise.all(Object.entries(prepared).map(async ([asset, data]) => {
  const target = resolve(".open-next/assets", asset);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, JSON.stringify({ [CHECKED_AT_BUILD]: true, data }));
}));
console.log("[worker] Checked and prepared the catalog and research assets.");
