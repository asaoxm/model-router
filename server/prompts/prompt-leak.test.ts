import { describe, expect, it } from "vitest";
import { findLeaks, removeLeakedAsides } from "./prompt-leak";

const examples = [
  { input: "France", expected: "Paris" },
  { input: "Côte d'Ivoire", expected: "Yamoussoukro" },
  { input: "a", expected: "4" },
];

describe("findLeaks", () => {
  it("finds an added answer, ignoring case, accents and punctuation", () => {
    expect(findLeaks("Capital of {{input}}? (paris, if France.)", "Capital of {{input}}?", examples, "exact"))
      .toEqual([{ example: 0, kind: "answer" }]);
    expect(findLeaks("Name the capital of {{input}}. Not like COTE D’IVOIRE.", "Capital of {{input}}", examples, "contains"))
      .toEqual([{ example: 1, kind: "input" }]);
  });

  it("matches whole words only, and ignores text the original already had", () => {
    expect(findLeaks("Answer in 4 words about {{input}}", "Answer in 4 words about {{input}}", examples, "exact")).toEqual([]);
    expect(findLeaks("Comparisons: {{input}}", "{{input}}", examples, "exact")).toEqual([]); // "paris" inside "comparisons"
    expect(findLeaks("Use 4 words.", "Use words.", examples, "exact")).toEqual([{ example: 2, kind: "answer" }]);
  });

  it("skips pattern answers, and short inputs", () => {
    expect(findLeaks("Match ^Paris$ on {{input}}", "{{input}}", [{ input: "x", expected: "^Paris$" }], "regex")).toEqual([]);
    expect(findLeaks("Say a word", "Say word", [{ input: "a", expected: "zzz" }], "exact")).toEqual([]);
  });

  it("finds a six-word run of a grader's reference", () => {
    const reference = [{ input: "q", expected: "Water boils at one hundred degrees Celsius at sea level." }];
    expect(findLeaks("Note: water boils at one hundred degrees Celsius.", "Note:", reference, "judge")).toEqual([{ example: 0, kind: "answer" }]);
    expect(findLeaks("Mention the boiling point of water.", "Note:", reference, "judge")).toEqual([]);
  });
});

describe("removeLeakedAsides", () => {
  const capitals = [{ input: "France", expected: "Paris" }, { input: "Peru", expected: "Lima" }];
  it("drops only the aside that gives an answer away", () => {
    expect(removeLeakedAsides("Capital of {{input}}? Reply with ONLY the city (e.g., 'Paris'), with no other words.", "Capital of {{input}}?", capitals, "exact"))
      .toBe("Capital of {{input}}? Reply with ONLY the city, with no other words.");
    expect(removeLeakedAsides("Name it, for example Lima. Be brief (one word).", "Name it.", capitals, "exact"))
      .toBe("Name it. Be brief (one word).");
  });
  it("returns null when nothing leaks, or a leak is outside any aside", () => {
    expect(removeLeakedAsides("Reply with the city alone.", "", capitals, "exact")).toBeNull();
    expect(removeLeakedAsides("Paris is the answer for France.", "", capitals, "exact")).toBeNull();
  });
});
