/**
 * Reads examples from a file the user picks: CSV or TSV with a header, JSONL,
 * or a JSON array. Runs in the browser; nothing is uploaded.
 */

export interface ImportedExamples {
  examples: Array<{ input: string; expected: string }>;
  /** Plain-words reasons rows were skipped or cut. */
  notes: string[];
}

const INPUT_KEYS = ["input", "question", "prompt", "text", "query"];
const EXPECTED_KEYS = ["expected", "answer", "output", "completion", "label", "target", "reference"];

/** Splits CSV or TSV text into rows, with quoted fields that may hold the separator, quotes and line breaks. */
export function parseDelimited(text: string, separator: "," | "\t"): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') { field += '"'; index++; }
      else if (char === '"') quoted = false;
      else field += char;
      continue;
    }
    if (char === '"' && field === "") quoted = true;
    else if (char === separator) { row.push(field); field = ""; }
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") index++;
      row.push(field);
      if (row.some((cell) => cell.trim())) rows.push(row);
      row = [];
      field = "";
    } else field += char;
  }
  row.push(field);
  if (row.some((cell) => cell.trim())) rows.push(row);
  return rows;
}

const pick = (record: Record<string, unknown>, keys: readonly string[]) => {
  const key = Object.keys(record).find((candidate) => keys.includes(candidate.trim().toLowerCase()));
  const value = key === undefined ? undefined : record[key];
  if (value === undefined || value === null) return undefined;
  return typeof value === "string" ? value : JSON.stringify(value);
};

export function parseExampleFile(name: string, text: string, maxExamples: number): ImportedExamples {
  const notes: string[] = [];
  const lower = name.toLowerCase();
  let records: Array<Record<string, unknown>> = [];
  if (lower.endsWith(".csv") || lower.endsWith(".tsv")) {
    const rows = parseDelimited(text, lower.endsWith(".tsv") ? "\t" : ",");
    const header = rows[0]?.map((cell) => cell.trim().toLowerCase()) ?? [];
    const hasHeader = header.some((cell) => INPUT_KEYS.includes(cell)) && header.some((cell) => EXPECTED_KEYS.includes(cell));
    const columns = hasHeader ? header : ["input", "expected"];
    if (!hasHeader) notes.push("No input and expected header was found, so the first two columns were used.");
    records = (hasHeader ? rows.slice(1) : rows).map((row) => Object.fromEntries(columns.map((column, index) => [column, row[index] ?? ""])));
  } else if (lower.endsWith(".jsonl") || lower.endsWith(".ndjson")) {
    for (const [index, line] of text.split(/\r?\n/).entries()) {
      if (!line.trim()) continue;
      try {
        const value = JSON.parse(line) as unknown;
        if (value && typeof value === "object" && !Array.isArray(value)) records.push(value as Record<string, unknown>);
        else notes.push(`Line ${index + 1} is not a JSON object.`);
      } catch {
        notes.push(`Line ${index + 1} is not valid JSON.`);
      }
    }
  } else if (lower.endsWith(".json")) {
    try {
      const value = JSON.parse(text) as unknown;
      if (Array.isArray(value)) records = value.filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object");
      else notes.push("The JSON file must hold an array of objects.");
    } catch {
      notes.push("The file is not valid JSON.");
    }
  } else {
    return { examples: [], notes: ["Choose a .csv, .tsv, .jsonl or .json file."] };
  }

  const examples: ImportedExamples["examples"] = [];
  let missing = 0;
  for (const record of records) {
    const input = pick(record, INPUT_KEYS);
    const expected = pick(record, EXPECTED_KEYS);
    if (input === undefined || expected === undefined || !expected.trim()) { missing++; continue; }
    examples.push({ input, expected });
  }
  if (missing) notes.push(`${missing} row${missing === 1 ? " was" : "s were"} skipped: ${missing === 1 ? "it has" : "they have"} no input or no expected answer.`);
  if (examples.length > maxExamples) {
    notes.push(`Only the first ${maxExamples} of ${examples.length} examples were kept: this gateway's limit.`);
    examples.length = maxExamples;
  }
  return { examples, notes };
}

/** One example per line in the form: line breaks in an input become \n, and a backslash becomes \\. */
export function exampleLine(example: { input: string; expected: string }): string {
  const input = example.input.replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n");
  // Expected answers stay on one line: a pattern or JSON keeps its backslashes as written.
  return `${input} => ${example.expected.replace(/\s*\r?\n\s*/g, " ")}`;
}

/** Undoes exampleLine's escaping of an input. */
export function unescapeInput(input: string): string {
  return input.replace(/\\(\\|n)/g, (_match, char: string) => (char === "n" ? "\n" : "\\"));
}
