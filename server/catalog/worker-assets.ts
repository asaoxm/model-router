/** Versioned with the Worker deployment through Workers Static Assets. */
export const WORKER_CATALOG_ASSETS = {
  snapshot: "modelrouter-data/catalog.json",
  research: "modelrouter-data/research-index.json",
  ranker: "modelrouter-data/router-model.json",
  value: "modelrouter-data/router-value.json",
} as const;

/**
 * The Worker build checks these files in full and marks them. A cold start then only parses them:
 * checking again costs more CPU than everything else it does with them.
 */
export const CHECKED_AT_BUILD = "checkedAtBuild";

/** The marked content, or null when the file was not prepared by the build and needs a full check. */
export function checkedAsset<T>(text: string): T | null {
  try {
    const raw = JSON.parse(text) as { [CHECKED_AT_BUILD]?: unknown; data?: T } | null;
    return raw?.[CHECKED_AT_BUILD] === true && raw.data ? raw.data : null;
  } catch {
    return null;
  }
}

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
