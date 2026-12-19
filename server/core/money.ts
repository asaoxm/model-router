/**
 * Money is integer pico-USD everywhere. 1 USD = 1e12 pico, and
 * 1 USD per 1M tokens = 1,000,000 pico per token, so token prices stay exact.
 *
 * Never use floating point for a total. Floats are only accepted at a boundary
 * (a user typing dollars, a provider reporting a decimal string).
 */

export type PicoUsd = number;

export const PICO_PER_USD = 1_000_000_000_000;
export const PICO_PER_MTOK = 1_000_000;

/** Convert a dollar amount from a boundary into integer pico-USD. */
export function picoFromUsd(usd: number): PicoUsd {
  if (!Number.isFinite(usd)) throw new RangeError("usd must be finite");
  return Math.round(usd * PICO_PER_USD);
}

/** Convert integer pico-USD back to dollars for display only. */
export function usdFromPico(pico: PicoUsd): number {
  return pico / PICO_PER_USD;
}

/** A catalog price given in USD per million tokens, as pico-USD per token. */
export function picoPerTokenFromPerMTok(usdPerMTok: number): number {
  if (!Number.isFinite(usdPerMTok) || usdPerMTok < 0) throw new RangeError("price must be >= 0");
  return Math.round(usdPerMTok * PICO_PER_MTOK);
}

/**
 * Catalog price for a model. With a provider, the price of that provider's
 * endpoint (a pinned candidate is served there); without one, the cheapest.
 */
export type PriceLookup = (modelId: string, providerId?: string) => TokenPricing | null;

export interface TokenPricing {
  promptPico: number;
  completionPico: number;
  /** Optional per-request fee in pico-USD. */
  requestPico?: number;
}

/** Exact integer cost of one request. */
export function costPico(
  usage: { promptTokens: number; completionTokens: number },
  pricing: TokenPricing,
): PicoUsd {
  assertTokenCount(usage.promptTokens);
  assertTokenCount(usage.completionTokens);
  return (
    usage.promptTokens * pricing.promptPico +
    usage.completionTokens * pricing.completionPico +
    (pricing.requestPico ?? 0)
  );
}

/** Sum pico amounts without float drift. */
export function sumPico(values: readonly PicoUsd[]): PicoUsd {
  let total = 0;
  for (const value of values) {
    if (!Number.isInteger(value)) throw new TypeError("pico amounts must be integers");
    total += value;
  }
  return total;
}

/** Cost per 1,000 tasks, rounded to the nearest pico. */
export function costPerThousandTasks(totalPico: PicoUsd, tasks: number): PicoUsd {
  if (tasks <= 0) return 0;
  return Math.round((totalPico * 1000) / tasks);
}

/**
 * Cost per correct answer. Returns null when nothing was correct: dividing by
 * zero would produce a number that reads like a measurement.
 */
export function costPerCorrectAnswer(totalPico: PicoUsd, correct: number): PicoUsd | null {
  if (correct <= 0) return null;
  return Math.round(totalPico / correct);
}

function assertTokenCount(tokens: number): void {
  if (!Number.isInteger(tokens) || tokens < 0) throw new TypeError("token counts must be non-negative integers");
}
