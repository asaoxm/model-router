import { describe, expect, it } from "vitest";
import { gaps, inputsOf, mathsExamples, overlapTest, roughen, sentences, statedNumbers } from "./prompt-train-data";

const question = "Tom buys 3 pens. Each pen costs $2. A book costs $15. How much does he pay for the pens and a book?";
const answer = "The pens cost 3*2=$<<3*2=6>>6.\nIn total he pays 6+15=$<<6+15=21>>21.\n#### 21";

describe("prompt training examples", () => {
  it("reads numbers in digits and words, and keeps abbreviations and decimals whole", () => {
    expect([...statedNumbers("Two dozen eggs cost $1,250.50, half of it paid.")]).toEqual(expect.arrayContaining(["2", "12", "1250.5"]));
    expect(sentences("Mr. Lee has 2.5 kg. He sells it.")).toEqual(["Mr. Lee has 2.5 kg.", "He sells it."]);
  });

  it("finds only starting values, not worked-out ones", () => {
    expect(inputsOf(answer)).toEqual([{ line: 0, value: "3" }, { line: 0, value: "2" }, { line: 1, value: "15" }]);
  });

  it("removes a sentence only when its value is needed and stated nowhere else", () => {
    expect(gaps(question, answer).map(({ omitted, line }) => [omitted, line])).toEqual([["Tom buys 3 pens.", 0], ["Each pen costs $2.", 0], ["A book costs $15.", 1]]);
    expect(gaps(question.replace("How much", "He has $15. How much"), answer).map(({ omitted }) => omitted)).not.toContain("A book costs $15.");
  });

  it("stops the work before the missing value and never states it", () => {
    const [whole, gap] = mathsExamples("x/1", question, answer);
    expect(whole).toMatchObject({ omitted: null, clean: question, work: "The pens cost 3*2=$6.\nIn total he pays 6+15=$21.\nResult: 21" });
    expect(gap!.clean).not.toContain(gap!.omitted!);
    expect(gap!.work).toBe(gap!.omitted === "A book costs $15." ? "The pens cost 3*2=$6." : "");
    expect(gap!.split).toBe(whole!.split);
  });

  it("roughens repeatably without touching numbers, names or quotes", () => {
    const text = "Anna paid $18,000 for \"Blue Heron\" in 2019. She sold it for twice that price. How much did she earn?";
    for (let at = 0; at < 60; at++) {
      const draft = roughen(text, String(at));
      expect(roughen(text, String(at))).toBe(draft);
      for (const fact of ["$18,000", "\"Blue Heron\"", "2019"]) expect(draft).toContain(fact);
    }
  });

  it("spots near copies of a test task", () => {
    const copied = overlapTest([question]);
    expect(copied(question.replace("Tom", "Tim"))).toBe(true);
    expect(copied("A train leaves the station at noon and arrives four hours later in the city.")).toBe(false);
  });
});
