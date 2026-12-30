import { describe, expect, it } from "vitest";
import { GAP, gaps, inputsOf, mathsExamples, needsOf, overlapTest, planOf, quoteFor, roughen, sentences, statedNumbers } from "./prompt-train-data";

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

  it("quotes the draft for every value before solving, and stops at the missing one", () => {
    expect(quoteFor("0.2", "She saves 20% of her pay. Then rests.")).toBe("She saves 20% of her pay");
    expect(planOf(needsOf("tom buys three pens, Each pen costs $2, how much", "3*2=<<3*2=6>>6", null))).toBe('- "tom buys three pens"\n- "Each pen costs $2"\nAll stated.');
    expect(planOf(needsOf("Tom buys 3 pens. How much does he pay?", "3*2=<<3*2=6>>6", "Each pen costs $2."))).toBe(`- "Tom buys 3 pens"\n- ${GAP}: not stated\nNot all stated.`);
    // A value found nowhere can't be traced, so there is no lesson.
    expect(needsOf("Tom buys 3 pens.", "3*9=<<3*9=27>>27", null)).toBeNull();
    for (let at = 0; at < 40; at++) for (const { draft, plan } of mathsExamples(`p/${at}`, question, answer)) for (const [, quote] of (plan ?? "").matchAll(/^- "(.*)"$/gm)) expect(draft).toContain(quote);
  });

  it("needs the same values with and without the gap", () => {
    const [whole, gap] = mathsExamples("x/1", question, answer);
    expect(gap!.needs!.map(({ value }) => value)).toEqual(whole!.needs!.map(({ value }) => value));
    expect(whole!.needs!.every(({ quote }) => quote)).toBe(true);
    expect(gap!.needs!.filter(({ quote }) => !quote)).toHaveLength(1);
  });

  it("keeps every place that states a number and marks quotes that may be about something else", () => {
    const steps = "3*2=<<3*2=6>>6\n6*5=<<6*5=30>>30";
    expect(needsOf("In 3 hours Tom fills 2 bags, 3 pens each.", "3*2=<<3*2=6>>6", null)![0]).toEqual({ value: "3", quote: "In 3 hours Tom fills 2", others: ["3 pens each"] });
    const needs = needsOf("Tom has 3 bags for 2 days.", steps, "Each bag holds 5 pens in 2 colors.")!;
    expect(needs.map(({ value, unclear }) => [value, Boolean(unclear)])).toEqual([["3", false], ["2", true], ["5", false]]);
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
