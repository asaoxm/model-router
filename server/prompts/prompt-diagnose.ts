/**
 * Plain observations about failed answers, found by rules, so even a small
 * editor model is told what kind of mistake to fix. Pure; no model call.
 */
import { extractJson } from "../bench/scorers/json-schema";
import { normalizeText } from "../bench/scorers/normalize";

export interface FailureCase { input: string; expected: string; output: string }

/** "In every failed case", "In most failed cases", "In some failed cases". */
const inCases = (count: number, total: number) =>
  count === total ? (total === 1 ? "In the failed case" : "In every failed case") : count * 2 > total ? "In most failed cases" : "In some failed cases";

/** True when the pattern, freed of its ^ and $ anchors, matches part of the output but not all of it. */
function patternInside(pattern: string, output: string): boolean {
  try {
    if (new RegExp(pattern).test(output.trim())) return false;
    const loose = pattern.replace(/^\^/, "").replace(/\$$/, "");
    return loose !== pattern && new RegExp(loose).test(output);
  } catch {
    return false;
  }
}

export function diagnoseFailures(failures: readonly FailureCase[], check: string): string[] {
  const total = failures.length;
  if (!total) return [];
  const notes: string[] = [];
  const empty = failures.filter((failure) => !failure.output.trim()).length;
  if (empty) notes.push(`${inCases(empty, total)} the model gave no answer, often because it ran out of tokens.`);
  const answered = failures.filter((failure) => failure.output.trim());
  if (check === "exact" || check === "regex") {
    const wrapped = answered.filter((failure) => check === "regex" ? patternInside(failure.expected, failure.output) : (() => {
      const output = normalizeText(failure.output);
      const expected = normalizeText(failure.expected);
      return expected && output !== expected && ` ${output} `.includes(` ${expected} `);
    })()).length;
    if (wrapped) notes.push(`${inCases(wrapped, total)} the right answer was inside a longer reply, but the check needs the answer alone.`);
  }
  if (check === "json") {
    const none = answered.filter((failure) => extractJson(failure.output) === undefined).length;
    if (none) notes.push(`${inCases(none, total)} the reply contained no valid JSON.`);
    const wrapped = answered.filter((failure) => extractJson(failure.output) !== undefined && !/^[[{]/.test(failure.output.trim())).length;
    if (wrapped) notes.push(`${inCases(wrapped, total)} the JSON was surrounded by other text.`);
  }
  const long = answered.filter((failure) => failure.output.length > Math.max(100, failure.expected.length * 3)).length;
  if (long) notes.push(`${inCases(long, total)} the reply was much longer than the expected answer.`);
  const caseOnly = answered.filter((failure) => failure.output.trim() !== failure.expected.trim()
    && failure.output.trim().toLowerCase() === failure.expected.trim().toLowerCase()).length;
  if (caseOnly && check === "regex") notes.push("Some failed replies differed from the expected answer only in letter case.");
  return notes;
}
