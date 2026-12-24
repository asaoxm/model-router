import { CatalogIndex } from "./index";
import { snapshotSchema, type CatalogSnapshot } from "./schema";
import { mergeResearchOverlay, researchOverlaySchema } from "./research-overlay";
import { withWorkersAi } from "./workers-ai";

/** Parse and validate a snapshot payload. Runtime-specific file reading stays outside. */
export function parseCatalogSnapshot(text: string): CatalogSnapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("Catalog snapshot is not valid JSON. Run `npm run catalog:sync`.");
  }
  const parsed = snapshotSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`Catalog snapshot is invalid at ${issue?.path.join(".") || "root"}: ${issue?.message ?? "unknown"}`);
  }
  return parsed.data;
}

export function loadCatalogIndex(text: string, overlayText?: string, workersAiAccount?: string): CatalogIndex {
  const base = parseCatalogSnapshot(text);
  const snapshot = overlayText
    ? mergeResearchOverlay(base, researchOverlaySchema.parse(JSON.parse(overlayText)))
    : base;
  return indexSnapshot(snapshot, workersAiAccount);
}

/** Validates a snapshot and folds the research in, as `loadCatalogIndex` does, for a build to store. */
export function mergedSnapshot(text: string, overlayText: string): CatalogSnapshot {
  return mergeResearchOverlay(parseCatalogSnapshot(text), researchOverlaySchema.parse(JSON.parse(overlayText)));
}

/** For a snapshot that has already been validated. */
export function indexSnapshot(snapshot: CatalogSnapshot, workersAiAccount?: string): CatalogIndex {
  return CatalogIndex.fromSnapshot(workersAiAccount ? withWorkersAi(snapshot, workersAiAccount) : snapshot);
}
