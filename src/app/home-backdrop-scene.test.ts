import { describe, expect, it } from "vitest";
import { stageAt } from "./home-backdrop-scene";

const markers = [
  { center: 400, stage: 0 },
  { center: 1400, stage: 1 },
  { center: 2400, stage: 3 },
];

describe("stageAt", () => {
  it("starts at 0 with no markers", () => {
    expect(stageAt([], 500)).toBe(0);
  });

  it("holds the first and last shapes beyond the outer markers", () => {
    expect(stageAt(markers, 0)).toBe(0);
    expect(stageAt(markers, 9000)).toBe(3);
  });

  it("holds a shape near its section and morphs between sections", () => {
    expect(stageAt(markers, 500)).toBe(0);
    expect(stageAt(markers, 1300)).toBe(1);
    expect(stageAt(markers, 900)).toBeCloseTo(0.5, 5);
    expect(stageAt(markers, 1900)).toBeCloseTo(2, 5);
  });

  it("never runs backwards between two rising markers", () => {
    let previous = -1;
    for (let y = 0; y <= 2600; y += 25) {
      const stage = stageAt(markers, y);
      expect(stage).toBeGreaterThanOrEqual(previous);
      previous = stage;
    }
  });
});
