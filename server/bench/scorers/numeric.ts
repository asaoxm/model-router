import { fail, pass, type ScorerResult } from "./normalize";

const NUMBER = /-?\d[\d,]*(?:\.\d+)?/g;

/**
 * Extract the number a model meant as its answer. Handles wording, thousands
 * separators, `#### 42` (GSM8K) and `\boxed{42}`.
 */
export function extractNumber(value: string): number | null {
  const boxed = [...value.matchAll(/\\boxed\s*\{([^}]*)\}/g)].at(-1)?.[1];
  if (boxed) {
    const parsed = parseNumber(boxed);
    if (parsed !== null) return parsed;
  }

  const hashed = [...value.matchAll(/####\s*([^\n]+)/g)].at(-1)?.[1];
  if (hashed) {
    const parsed = parseNumber(hashed);
    if (parsed !== null) return parsed;
  }

  // Last number in the text, which is where "so the answer is 42" lands.
  const matches = [...value.matchAll(NUMBER)];
  if (matches.length === 0) return null;
  return parseNumber(matches.at(-1)![0]);
}

function parseNumber(raw: string): number | null {
  const cleaned = raw.replace(/,/g, "").replace(/[^\d.+-]/g, "");
  if (!cleaned) return null;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

export function scoreNumeric(expected: unknown, output: string, tolerance = 0): ScorerResult {
  const want = typeof expected === "number" ? expected : extractNumber(String(expected ?? ""));
  if (want === null || !Number.isFinite(want)) return fail("This task has no numeric expected answer.");
  const got = extractNumber(output);
  if (got === null) return fail("No number was found in the output.", { expected: want });
  const difference = Math.abs(got - want);
  return difference <= tolerance
    ? pass({ expected: want, got, difference })
    : fail("The number was wrong.", { expected: want, got, difference });
}
