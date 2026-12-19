/** Shared text normalization for the deterministic scorers. */

const LEADING_ARTICLE = /^(?:a|an|the)\s+/;

/**
 * Bumped whenever a deterministic scorer can give a different score for the
 * same output. Recorded in each run's manifest.
 * 1: original. 2: normalized matching ignores Latin-script accents (2026-12-17).
 * 3: JSON schema `const` compares objects and arrays deeply, and JSON may be an
 *    array (2026-12-19).
 */
export const SCORER_VERSION = "3";

/**
 * Only the Combining Diacritical Marks block (U+0300–U+036F): é, í, ñ, ü and the
 * like. Marks in other scripts carry meaning and are kept: Devanagari vowel
 * signs (कि is not क) and Japanese voicing marks (が is not か).
 */
const LATIN_ACCENTS = /[\u0300-\u036f]/g;

/** Case, whitespace, punctuation, Latin accents and leading articles are not signal. */
export function normalizeText(value: string): string {
  return value
    .normalize("NFKD")
    .replace(LATIN_ACCENTS, "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[“”‘’]/g, "'")
    .replace(/[.,!?;:'"()[\]{}]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(LEADING_ARTICLE, "");
}

/** Trim only; used where punctuation is meaningful (regex, contains). */
export function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export interface ScorerResult {
  /** 0..1 */
  score: number;
  detail: Record<string, unknown>;
}

export function pass(detail: Record<string, unknown> = {}): ScorerResult {
  return { score: 1, detail: { ...detail, passed: true } };
}

export function fail(reason: string, detail: Record<string, unknown> = {}): ScorerResult {
  return { score: 0, detail: { ...detail, passed: false, reason } };
}
