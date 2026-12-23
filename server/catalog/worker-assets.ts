/** Versioned with the Worker deployment through Workers Static Assets. */
export const WORKER_CATALOG_ASSETS = {
  snapshot: "modelrouter-data/catalog.json",
  overlay: "modelrouter-data/routing-research.json",
  research: "modelrouter-data/research-index.json",
  ranker: "modelrouter-data/router-model.json",
  value: "modelrouter-data/router-value.json",
} as const;

export interface WorkerAssets {
  fetch(request: Request): Promise<Response>;
}

export async function readWorkerAsset(binding: WorkerAssets, asset: string): Promise<string> {
  const url = new URL(`/${asset}`, "https://modelrouter.invalid");
  if (!url.pathname.startsWith("/modelrouter-data/") || url.search || url.hash) {
    throw new Error("Invalid Worker catalog asset path.");
  }
  const response = await binding.fetch(new Request(url));
  if (!response.ok) throw new Error(`Worker catalog asset ${url.pathname} returned ${response.status}.`);
  return response.text();
}
