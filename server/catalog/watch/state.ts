import { z } from "zod";
import type { CatalogSnapshot } from "../schema";
import type { OpenRouterModel } from "./openrouter";

const heldSchema = z.object({
  id: z.string(), about: z.string(), kind: z.enum(["everything", "address", "key", "price"]),
  subject: z.string(), before: z.string(), after: z.string(), usedFrom: z.number().nullable(),
});

const newModelSchema = z.object({
  modelId: z.string(), name: z.string(), maker: z.string(), group: z.string(),
  released: z.string().nullable(), seenAt: z.number(),
  /** Tasks for which this model became a suggestion on the day it was added. */
  suggestedFor: z.array(z.string()),
});
export type NewModel = z.infer<typeof newModelSchema>;

export const watchStateSchema = z.object({
  version: z.literal(1),
  /** Off after going back to the previous list, until someone turns it on again. */
  auto: z.boolean(),
  checkedAt: z.number().nullable(),
  sources: z.array(z.object({ name: z.string(), ok: z.boolean(), message: z.string() })),
  held: z.array(heldSchema),
  decisions: z.record(z.string(), z.boolean()),
  firstSeen: z.record(z.string(), z.number()),
  news: z.array(newModelSchema),
  /** Every model group ever listed, so a model that comes back is not news. */
  groups: z.array(z.string()),
  /** Models on their way from an estimated to a published score. */
  estimated: z.array(z.string()),
  sizes: z.record(z.string(), z.object({ paramsB: z.number().positive(), source: z.string(), quote: z.string().nullable() })),
  /** Repositories already looked at, so that each is read once. */
  sizesTried: z.array(z.string()),
  scores: z.object({ index: z.record(z.string(), z.number()), families: z.record(z.string(), z.string()), released: z.record(z.string(), z.string()), at: z.number() }).nullable(),
  /** Models that a provider with a saved key lists and the catalog does not know. */
  unlisted: z.array(z.object({ providerId: z.string(), id: z.string(), seenAt: z.number() })),
  providerLists: z.record(z.string(), z.array(z.string())),
});
export type WatchState = z.infer<typeof watchStateSchema>;

export const emptyState = (): WatchState => ({
  version: 1, auto: true, checkedAt: null, sources: [], held: [], decisions: {}, firstSeen: {}, news: [], groups: [], estimated: [],
  sizes: {}, sizesTried: [], scores: null, unlisted: [], providerLists: {},
});

/** A dated guess about a new model, written before its results are known. Rows are only ever added. */
export interface Prediction {
  at: string; modelId: string; group: string; source: "published" | "estimated"; index: number; sd: number;
  released: string | null; reasoning: boolean; outputPerMTok: number | null; paramsB: number | null; scoresFrom: string; catalog: string;
}

export type CatalogSlot = "live" | "previous" | "fetched";
export interface WatchStore {
  loadState(): Promise<WatchState>;
  saveState(state: WatchState): Promise<void>;
  /** Null when there is none, or when the file cannot be read. */
  loadCatalog(slot: CatalogSlot): Promise<CatalogSnapshot | null>;
  hasCatalog(slot: CatalogSlot): Promise<boolean>;
  saveCatalog(slot: CatalogSlot, snapshot: CatalogSnapshot): Promise<void>;
  loadOpenRouter(): Promise<OpenRouterModel[] | null>;
  saveOpenRouter(models: readonly OpenRouterModel[]): Promise<void>;
  addPredictions(rows: readonly Prediction[]): Promise<void>;
}
