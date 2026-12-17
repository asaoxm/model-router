export type SeedId = "blue" | "teal" | "green" | "amber" | "purple" | "rose";

export interface Seed {
  id: SeedId;
  label: string;
  hex: string;
}

/** Six swatches, all drawn from the Google family of hues. */
export const SEEDS: Seed[] = [
  { id: "blue", label: "Blue", hex: "#1a73e8" },
  { id: "teal", label: "Teal", hex: "#00897b" },
  { id: "green", label: "Green", hex: "#188038" },
  { id: "amber", label: "Amber", hex: "#e37400" },
  { id: "purple", label: "Purple", hex: "#8430ce" },
  { id: "rose", label: "Rose", hex: "#d01884" },
];

export const DEFAULT_SEED: Seed = SEEDS[0]!;

export function seedById(id: string | null | undefined): Seed {
  return SEEDS.find((s) => s.id === id) ?? DEFAULT_SEED;
}
