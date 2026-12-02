import raw from "./seeds.json";

/**
 * The landing page owns its copy of the seed list. It must never import from
 * the console (`src/`), so a test compares the two lists instead of sharing a
 * package. Changing one without the other fails that test.
 */
export type SeedId = "blue" | "teal" | "green" | "amber" | "purple" | "rose";

export interface Seed {
  id: SeedId;
  label: string;
  hex: string;
}

export const SEEDS = raw as unknown as Seed[];
export const DEFAULT_SEED: Seed = SEEDS[0]!;
