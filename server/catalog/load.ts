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
  return CatalogIndex.fromSnapshot(workersAiAccount ? withWorkersAi(snapshot, workersAiAccount) : snapshot);
}
