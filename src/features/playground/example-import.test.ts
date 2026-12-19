import { describe, expect, it } from "vitest";
import { exampleLine, parseDelimited, parseExampleFile, unescapeInput } from "./example-import";
import { diffWords } from "./word-diff";

describe("parseExampleFile", () => {
  it("reads CSV with a header, quoted commas, quotes and line breaks", () => {
    const csv = 'question,answer\n"Paris, France","Paris"\n"Say ""hi""\nthen stop",hi\n';
    expect(parseExampleFile("a.csv", csv, 50)).toEqual({
      examples: [{ input: "Paris, France", expected: "Paris" }, { input: 'Say "hi"\nthen stop', expected: "hi" }], notes: [],
    });
    expect(parseDelimited("a\tb\r\nc\td", "\t")).toEqual([["a", "b"], ["c", "d"]]);
  });

  it("falls back to the first two columns, and skips rows with no answer", () => {
    const result = parseExampleFile("a.tsv", "France\tParis\nJapan\t\n", 50);
    expect(result.examples).toEqual([{ input: "France", expected: "Paris" }]);
    expect(result.notes).toEqual([
      "No input and expected header was found, so the first two columns were used.",
      "1 row was skipped: it has no input or no expected answer.",
    ]);
  });

  it("reads JSONL and JSON arrays with common key names, keeping JSON answers as JSON", () => {
    expect(parseExampleFile("a.jsonl", '{"prompt":"2+2","completion":"4"}\nnot json\n{"input":"Ann","expected":{"name":"Ann"}}', 50)).toEqual({
      examples: [{ input: "2+2", expected: "4" }, { input: "Ann", expected: '{"name":"Ann"}' }], notes: ["Line 2 is not valid JSON."],
    });
    expect(parseExampleFile("a.json", '[{"text":"hi","label":"greeting"}]', 50).examples).toEqual([{ input: "hi", expected: "greeting" }]);
  });

  it("keeps this gateway's limit, and names the file types it reads", () => {
    const many = Array.from({ length: 12 }, (_, i) => `{"input":"q${i}","expected":"a${i}"}`).join("\n");
    const result = parseExampleFile("a.jsonl", many, 10);
    expect(result.examples).toHaveLength(10);
    expect(result.notes).toEqual(["Only the first 10 of 12 examples were kept: this gateway's limit."]);
    expect(parseExampleFile("a.xlsx", "", 10).notes).toEqual(["Choose a .csv, .tsv, .jsonl or .json file."]);
  });

  it("writes one line per example, and reads inputs back with their line breaks and backslashes", () => {
    const line = exampleLine({ input: "C:\\temp\nnext", expected: "a\nb" });
    expect(line).toBe("C:\\\\temp\\nnext => a b");
    expect(unescapeInput(line.split(" => ")[0]!)).toBe("C:\\temp\nnext");
  });
});

describe("diffWords", () => {
  it("marks added and removed words, keeping the rest", () => {
    expect(diffWords("Capital of {{input}}?", "Capital city of {{input}}? Reply with the city alone.")).toEqual([
      { kind: "same", text: "Capital " },
      { kind: "added", text: "city " },
      { kind: "same", text: "of {{input}}?" },
      { kind: "added", text: " Reply with the city alone." },
    ]);
    expect(diffWords("a b", "a")).toEqual([{ kind: "same", text: "a" }, { kind: "removed", text: " b" }]);
  });
});
