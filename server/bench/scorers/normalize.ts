/** Shared text normalization for the deterministic scorers. */

const LEADING_ARTICLE = /^(?:a|an|the)\s+/;

/** Case, whitespace, punctuation and leading articles are not signal. */
export function normalizeText(value: string): string {
  return value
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
