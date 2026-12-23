import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { WORKER_CATALOG_ASSETS } from "../server/catalog/worker-assets";

const files = {
  [WORKER_CATALOG_ASSETS.snapshot]: "catalog/snapshot.json",
  [WORKER_CATALOG_ASSETS.overlay]: "catalog/research/routing-catalog.json",
  [WORKER_CATALOG_ASSETS.research]: "catalog/research/index.json",
  [WORKER_CATALOG_ASSETS.ranker]: "catalog/research/router-model.json",
  [WORKER_CATALOG_ASSETS.value]: "catalog/research/router-value.v1.json",
};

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

await Promise.all(Object.entries(files).map(async ([asset, input]) => {
  const target = resolve(".open-next/assets", asset);
  await mkdir(dirname(target), { recursive: true });
  if (asset === WORKER_CATALOG_ASSETS.snapshot) {
    const raw = JSON.parse(await readFile(input, "utf8")) as { generatedAt?: number };
    const updatedAt = Math.max(raw.generatedAt ?? 0, mainMtimeMs);
    await writeFile(target, JSON.stringify({ ...raw, generatedAt: updatedAt }));
    return;
  }
  await copyFile(input, target);
}));
console.log("[worker] Prepared the catalog and research assets.");
