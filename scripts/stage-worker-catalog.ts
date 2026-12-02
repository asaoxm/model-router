import { copyFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { WORKER_CATALOG_ASSETS } from "../server/catalog/worker-assets";

const files = {
  [WORKER_CATALOG_ASSETS.snapshot]: "catalog/snapshot.json",
  [WORKER_CATALOG_ASSETS.overlay]: "catalog/research/routing-catalog.json",
  [WORKER_CATALOG_ASSETS.research]: "catalog/research/index.json",
  [WORKER_CATALOG_ASSETS.ranker]: "catalog/research/router-model.json",
};

await Promise.all(Object.entries(files).map(async ([asset, input]) => {
  const target = resolve(".open-next/assets", asset);
  await mkdir(dirname(target), { recursive: true });
  await copyFile(input, target);
}));
console.log("[worker] Prepared the catalog and research assets.");
