/**
 * Estimated energy, not measured energy. Coefficients are watt-hours per 1,000
 * tokens by model size class, drawn from published inference-energy ranges and
 * rounded for use as a comparison aid. Every surface that shows a number from
 * this table must also show ENERGY_CAVEAT.
 */
export const SIZE_CLASSES = ["tiny", "small", "medium", "large", "frontier", "unknown"] as const;
export type SizeClass = (typeof SIZE_CLASSES)[number];

export const ENERGY_TABLE_VERSION = "estimate-v1";

export const WH_PER_1K_TOKENS: Readonly<Record<SizeClass, number>> = {
  tiny: 0.01,
  small: 0.03,
  medium: 0.09,
  large: 0.25,
  frontier: 0.5,
  unknown: 0.09,
};

export const ENERGY_CAVEAT =
  "Estimated from tokens and a fixed table by model size. It is a comparison aid, not a measurement.";

export interface EnergyTable {
  version: string;
  whPer1kTokens: Record<SizeClass, number>;
}

export const DEFAULT_ENERGY_TABLE: EnergyTable = {
  version: ENERGY_TABLE_VERSION,
  whPer1kTokens: { ...WH_PER_1K_TOKENS },
};

/** Merge a config override over the defaults; unknown keys are ignored. */
export function resolveEnergyTable(override?: {
  version?: string;
  whPer1kTokens?: Partial<Record<SizeClass, number>>;
}): EnergyTable {
  const whPer1kTokens = { ...WH_PER_1K_TOKENS };
  for (const sizeClass of SIZE_CLASSES) {
    const value = override?.whPer1kTokens?.[sizeClass];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) whPer1kTokens[sizeClass] = value;
  }
  return { version: override?.version?.trim() || ENERGY_TABLE_VERSION, whPer1kTokens };
}

/** Catalog size classes are free-form strings; anything unknown is "unknown". */
export function normalizeSizeClass(value: string | undefined): SizeClass {
  return value && (SIZE_CLASSES as readonly string[]).includes(value) ? (value as SizeClass) : "unknown";
}

export function estimateEnergyWh(
  tokensIn: number,
  tokensOut: number,
  sizeClass: SizeClass = "unknown",
  table: Readonly<Record<SizeClass, number>> = WH_PER_1K_TOKENS,
): number {
  const coefficient = table[sizeClass] ?? table.unknown;
  return ((tokensIn + tokensOut) / 1_000) * coefficient;
}

export function energyTable(table: EnergyTable = DEFAULT_ENERGY_TABLE): EnergyTable & { caveat: string } {
  return { version: table.version, whPer1kTokens: { ...table.whPer1kTokens }, caveat: ENERGY_CAVEAT };
}
