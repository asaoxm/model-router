import { emptyState, type CatalogSlot, type Prediction, type WatchState, type WatchStore } from "./state";
import type { CatalogSnapshot } from "../schema";
import type { OpenRouterModel } from "./openrouter";

/** For tests and replays. */
export function memoryWatchStore(): WatchStore & { predictions: Prediction[] } {
  let state: WatchState = emptyState();
  let listed: OpenRouterModel[] | null = null;
  const catalogs = new Map<CatalogSlot, CatalogSnapshot>();
  const predictions: Prediction[] = [];
  return {
    predictions,
    loadState: async () => structuredClone(state),
    saveState: async (next) => { state = structuredClone(next); },
    loadCatalog: async (slot) => catalogs.get(slot) ?? null,
    hasCatalog: async (slot) => catalogs.has(slot),
    saveCatalog: async (slot, snapshot) => { catalogs.set(slot, snapshot); },
    loadOpenRouter: async () => listed,
    saveOpenRouter: async (models) => { listed = [...models]; },
    addPredictions: async (rows) => { predictions.push(...rows); },
  };
}
