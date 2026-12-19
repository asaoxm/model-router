/**
 * Finds prompt versions that give an example away. A version that contains an
 * expected answer, or names a test input, can pass that example without being
 * a better prompt. Such examples are not scored for that version.
 *
 * Text is compared after case, accents and punctuation are folded, on whole
 * words, and only text the original prompt did not already contain counts.
 */
import { normalizeText } from "../bench/scorers/normalize";

export type PromptCheck = "contains" | "exact" | "regex" | "judge" | "json";
export interface LeakExample { input: string; expected: string }
export interface Leak { example: number; kind: "answer" | "input" }

/** A reference answer leaks when any run of this many words from it appears. */
const JUDGE_WINDOW = 6;
/** Inputs shorter than this (after folding) are too common to count, like "a" or "it". */
const MIN_INPUT_CHARS = 3;

const words = (text: string) => normalizeText(text).split(" ").filter(Boolean);

/** How often the phrase occurs as whole words. */
function occurrences(haystack: readonly string[], phrase: readonly string[]): number {
  if (!phrase.length || phrase.length > haystack.length) return 0;
  let found = 0;
  for (let start = 0; start + phrase.length <= haystack.length; start++) {
    if (phrase.every((word, offset) => haystack[start + offset] === word)) found++;
  }
  return found;
}

/** True when the version holds the phrase more often than the original did. */
function added(version: readonly string[], original: readonly string[], phrase: readonly string[]): boolean {
  return occurrences(version, phrase) > occurrences(original, phrase);
}

function answerLeaks(version: string[], original: string[], expected: string, check: PromptCheck): boolean {
  // A pattern is not an answer; JSON answers are compared as words like any other text.
  if (check === "regex") return false;
  const answer = words(expected);
  if (!answer.length) return false;
  if (check !== "judge" || answer.length <= JUDGE_WINDOW) return added(version, original, answer);
  for (let start = 0; start + JUDGE_WINDOW <= answer.length; start++) {
    if (added(version, original, answer.slice(start, start + JUDGE_WINDOW))) return true;
  }
  return false;
}

function inputLeaks(version: string[], original: string[], input: string): boolean {
  const phrase = words(input);
  if (phrase.join(" ").length < MIN_INPUT_CHARS) return false;
  return added(version, original, phrase);
}

/** Examples this version gives away, by index. The original prompt is the user's own and never checked. */
export function findLeaks(version: string, original: string, examples: readonly LeakExample[], check: PromptCheck): Leak[] {
  const versionWords = words(version.replaceAll("{{input}}", " "));
  const originalWords = words(original.replaceAll("{{input}}", " "));
  const leaks: Leak[] = [];
  for (const [example, { input, expected }] of examples.entries()) {
    if (answerLeaks(versionWords, originalWords, expected, check)) leaks.push({ example, kind: "answer" });
    else if (inputLeaks(versionWords, originalWords, input)) leaks.push({ example, kind: "input" });
  }
  return leaks;
}

/** A bracketed aside, or an "e.g." / "for example" / "such as" clause up to the next punctuation. */
const ASIDES = /\s*\([^()]*\)|\s*\[[^[\]]*\]|,?\s*\b(?:e\.g\.,?|for example,?|for instance,?|such as|like)\s+[^.,;:!?\n]*/giu;

/**
 * Removes the asides that give an example away, such as "(e.g., 'Paris')",
 * and keeps the rest of the version. Returns null when a leak remains, or
 * when nothing could be removed.
 */
export function removeLeakedAsides(version: string, original: string, examples: readonly LeakExample[], check: PromptCheck): string | null {
  if (!findLeaks(version, original, examples, check).length) return null;
  const cleaned = version.replace(ASIDES, (aside) => (findLeaks(aside, "", examples, check).length ? "" : aside))
    .replace(/[ \t]+([.,;:!?])/g, "$1").replace(/[ \t]{2,}/g, " ").trim();
  if (cleaned === version.trim() || findLeaks(cleaned, original, examples, check).length) return null;
  return cleaned;
}
