import { fail, normalizeText, pass, type ScorerResult } from "./normalize";

const EXPLICIT =
  /(?:\b(?:final\s+)?answer|\boption|\bchoice)\s*(?:is|:|=)?\s*\(?\s*([A-Za-z])\s*\)?(?![A-Za-z])/gi;
const PARENTHESIZED = /\(([A-Za-z])\)/g;
const STANDALONE = /(?<![A-Za-z])([A-Z])(?![A-Za-z])/g;

/** Expected answers may be "B", "(B)", "b", 1 (one-based) or 0 (zero-based). */
export function normalizeChoice(expected: unknown): string | null {
  if (typeof expected === "number") {
    if (!Number.isInteger(expected)) return null;
    return expected >= 0 && expected <= 25 ? String.fromCharCode(65 + expected) : null;
  }
  const text = String(expected ?? "").trim();
  const match = /^\(?([A-Za-z])\)?$/.exec(text);
  return match ? match[1]!.toUpperCase() : null;
}

/**
 * Extract a multiple-choice letter. Ambiguous answers ("I think B or C") score
 * zero rather than guessing: a coin flip is not a measurement.
 */
export function extractChoice(output: string): { letter: string | null; ambiguous: boolean; reason?: string } {
  const explicit = [...output.matchAll(EXPLICIT)];
  const explicitLetters = new Set(explicit.map((m) => m[1]!.toUpperCase()));
  // "Answer: B or C" reads as explicit but is still a guess between two options.
  if (explicitLetters.size === 1 && /\b(?:or|and)\s*\(?[A-Z]\)?\b/.test(output)) {
    return { letter: null, ambiguous: true, reason: "Several answers were given." };
  }
  if (explicitLetters.size === 1) return { letter: [...explicitLetters][0]!, ambiguous: false };
  if (explicitLetters.size > 1) {
    return { letter: null, ambiguous: true, reason: "Several explicit answers were given." };
  }

  const parenthesized = new Set([...output.matchAll(PARENTHESIZED)].map((m) => m[1]!.toUpperCase()));
  if (parenthesized.size === 1) return { letter: [...parenthesized][0]!, ambiguous: false };
  if (parenthesized.size > 1) {
    return { letter: null, ambiguous: true, reason: "Several letters were given." };
  }

  const standalone = new Set([...output.matchAll(STANDALONE)].map((m) => m[1]!));
  if (standalone.size === 1) return { letter: [...standalone][0]!, ambiguous: false };
  if (standalone.size > 1) {
    return { letter: null, ambiguous: true, reason: "Several letters were given." };
  }
  return { letter: null, ambiguous: false, reason: "No answer letter was found." };
}

export function scoreChoice(expected: unknown, output: string): ScorerResult {
  const want = normalizeChoice(expected);
  if (!want) return fail("This task's expected answer is not a choice letter.", { expected });
  const { letter, ambiguous, reason } = extractChoice(output);
  if (ambiguous) return fail(reason ?? "The answer was ambiguous.", { expected: want });
  if (!letter) return fail(reason ?? "No answer letter was found.", { expected: want });
  return letter === want
    ? pass({ expected: want, got: letter })
    : fail("The wrong choice was selected.", { expected: want, got: letter });
}

/** Used by the UI when it needs the normalized answer for display. */
export const normalizeChoiceText = normalizeText;
