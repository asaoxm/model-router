import { collapseWhitespace, fail, normalizeText, pass, type ScorerResult } from "./normalize";

export function scoreExact(expected: unknown, output: string): ScorerResult {
  if (expected === undefined || expected === null) return fail("This task has no expected answer.");
  const want = normalizeText(String(expected));
  const got = normalizeText(output);
  // An empty expected answer means the task is misconfigured, not that every
  // empty response is correct.
  if (!want) return fail("This task has no usable expected answer.", { expected: String(expected) });
  return want === got
    ? pass({ expected: String(expected), normalized: got })
    : fail("The answer did not match exactly.", { expected: String(expected), normalized: got });
}

export function scoreContains(expected: unknown, output: string, caseSensitive = false): ScorerResult {
  const needle = String(expected ?? "");
  if (!needle) return fail("This task has no expected text.");
  const haystack = caseSensitive ? collapseWhitespace(output) : normalizeText(output);
  const target = caseSensitive ? collapseWhitespace(needle) : normalizeText(needle);
  return haystack.includes(target)
    ? pass({ expected: needle })
    : fail("The expected text was not found.", { expected: needle });
}

export function scoreRegex(pattern: string, flags: string, output: string): ScorerResult {
  let expression: RegExp;
  try {
    expression = new RegExp(pattern, flags.replace(/[gy]/g, ""));
  } catch {
    return fail("The task's pattern is not a valid regular expression.", { pattern });
  }
  const match = expression.exec(output);
  return match
    ? pass({ pattern, match: match[0] })
    : fail("The output did not match the pattern.", { pattern });
}
