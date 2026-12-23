/**
 * How able a model is, on the scale of the Epoch Capabilities Index: the published number when
 * the index lists the model, otherwise an estimate from facts any catalog entry or local tag has.
 */
export interface AbilityFacts {
  /** Catalog id, upstream id, display name or local tag. The first one in the index wins. */
  names: readonly string[];
  reasoning: boolean;
  /** ISO date or YYYY-MM. */
  released?: string;
  /** Highest listed USD price per million output tokens; leave out for free and local models. */
  outputPerMTok?: number;
  /** Billions of parameters. Read from the names when missing. */
  paramsB?: number;
}

export interface Ability { index: number; sd: number; source: "published" | "estimated" }

const SIZE = /^\d+(?:\.\d+)?[bm]$/;

function nameTokens(name: string): string[] {
  return name.toLowerCase().split("/").at(-1)!
    .replace(/:(?:free|batch|thinking)$/, "")
    .replace(/[\s_:-]+/g, " ")
    .replace(/ (?:instruct|it|latest|fp8|fp16|bf16|tee|maas|turbo|gguf|q\d(?: k(?: [msl])?)?|q\d \d)\b/g, "")
    .trim().split(" ");
}

/** `qwen/Qwen3-8B`, `qwen3:8b` and `Qwen3 8B` all become `qwen38b`. */
export const abilityKey = (name: string): string => nameTokens(name).join("");

/** The name up to its size, so `qwen3.5:4b` finds the release date of its siblings. Null without a size. */
export function familyKey(name: string): string | null {
  const tokens = nameTokens(name);
  const size = tokens.findIndex((token) => SIZE.test(token));
  return size > 0 ? tokens.slice(0, size).join("") : null;
}

export function paramsFromNames(names: readonly string[]): number | undefined {
  for (const name of names) {
    const match = /(?:^|[^a-z0-9.])(\d+(?:\.\d+)?)\s?(b|m)(?![a-z0-9])/i.exec(name.split("/").at(-1)!);
    if (match) return Number(match[1]) / (match[2]!.toLowerCase() === "m" ? 1000 : 1);
  }
  return undefined;
}

export const ABILITY_INPUTS = ["bias", "years since 2025", "log price", "price known", "log size", "size known", "reasoning"] as const;

export function abilityInputs(facts: AbilityFacts): number[] | null {
  const date = /^(\d{4})-(\d{2})/.exec(facts.released ?? "");
  const paramsB = facts.paramsB ?? paramsFromNames(facts.names);
  const priced = facts.outputPerMTok !== undefined && facts.outputPerMTok > 0;
  if (!date || (!priced && !paramsB)) return null;
  return [1, Number(date[1]) - 2025 + (Number(date[2]) - 1) / 12, priced ? Math.log(facts.outputPerMTok!) : 0, Number(priced),
    paramsB ? Math.log(paramsB) : 0, Number(Boolean(paramsB)), Number(facts.reasoning)];
}

export interface AbilityTable {
  index: Readonly<Record<string, number>>;
  /** First release month of each sized family, by `familyKey`. */
  families: Readonly<Record<string, string>>;
  /** Release month by `abilityKey`, for catalog entries that carry no date. */
  released: Readonly<Record<string, string>>;
  /** Leave-one-maker-out error of the published number as a guide to the panel's results. */
  publishedSd: number;
  weights: readonly number[];
  estimatedSd: number;
  /** The highest index an estimate may claim. */
  estimatedCap: number;
}

const UNDATED = "2025-01";

/** Null when a model is not in the index and has neither a price nor a size. */
export function abilityOf(facts: AbilityFacts, table: AbilityTable): Ability | null {
  for (const name of facts.names) {
    // `nemotron-3-ultra-550b-a55b` is listed by its product name alone.
    const index = table.index[abilityKey(name)] ?? table.index[abilityKey(name).replace(/\d+ba\d+b$/, "")];
    if (index !== undefined) return { index, sd: table.publishedSd, source: "published" };
  }
  const sibling = facts.names.map(familyKey).find((key) => key !== null && table.families[key] !== undefined);
  const listed = facts.names.map(abilityKey).find((key) => table.released[key] !== undefined);
  const released = facts.released ?? (listed ? table.released[listed] : sibling ? table.families[sibling] : undefined);
  // A sized model of unknown age is placed at the middle of the training range, with less trust.
  const inputs = abilityInputs({ ...facts, released: released ?? UNDATED });
  if (!inputs) return null;
  // Marked down by one standard error: among many estimates, the highest is usually a lucky one.
  const error = table.estimatedSd * (released ? 1 : 2);
  const index = Math.min(table.estimatedCap, inputs.reduce((sum, value, at) => sum + value * table.weights[at]!, 0) - error);
  return { index, sd: Math.hypot(table.publishedSd, error), source: "estimated" };
}
