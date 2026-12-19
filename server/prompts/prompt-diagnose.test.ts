import { describe, expect, it } from "vitest";
import { diagnoseFailures } from "./prompt-diagnose";

describe("diagnoseFailures", () => {
  it("names answers wrapped in a longer reply, for exact checks", () => {
    const failures = [
      { input: "France", expected: "Paris", output: "The capital of France is Paris." },
      { input: "Peru", expected: "Lima", output: "Peru's capital is Lima." },
    ];
    expect(diagnoseFailures(failures, "exact")).toEqual([
      "In every failed case the right answer was inside a longer reply, but the check needs the answer alone.",
    ]);
    expect(diagnoseFailures(failures, "contains")).toEqual([]);
  });

  it("names empty and overlong replies", () => {
    expect(diagnoseFailures([{ input: "x", expected: "4", output: "" }], "contains"))
      .toEqual(["In the failed case the model gave no answer, often because it ran out of tokens."]);
    const long = { input: "x", expected: "4", output: "Let me think. ".repeat(30) };
    expect(diagnoseFailures([long, { input: "y", expected: "5", output: "6" }, { input: "z", expected: "7", output: "8" }], "judge"))
      .toEqual(["In some failed cases the reply was much longer than the expected answer."]);
  });

  it("finds an anchored pattern inside a longer reply", () => {
    expect(diagnoseFailures([{ input: "212°F", expected: "^100\\s*°?C$", output: "(212 - 32) × 5/9 = 100°C." }], "regex"))
      .toEqual(["In the failed case the right answer was inside a longer reply, but the check needs the answer alone."]);
  });

  it("names missing and wrapped JSON", () => {
    expect(diagnoseFailures([
      { input: "a", expected: "{\"n\":1}", output: "Here you go: {\"n\": 2}" },
      { input: "b", expected: "{\"n\":2}", output: "n is two" },
    ], "json")).toEqual([
      "In some failed cases the reply contained no valid JSON.",
      "In some failed cases the JSON was surrounded by other text.",
    ]);
  });
});
