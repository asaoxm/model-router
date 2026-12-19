import { describe, expect, it } from "vitest";
import { paretoFront } from "./benchmark-run-view";

describe("quality vs cost", () => {
  it("keeps the models no other beats on both score and cost, cheapest first", () => {
    const points = [
      { id: "a", score: 0.9, costPico: 100 },
      { id: "b", score: 0.6, costPico: 10 },
      { id: "c", score: 0.5, costPico: 50 },
      { id: "d", score: 0.9, costPico: 200 },
      { id: "e", score: 0.95, costPico: 300 },
    ];
    expect(paretoFront(points).map((point) => point.id)).toEqual(["b", "a", "e"]);
  });
});
