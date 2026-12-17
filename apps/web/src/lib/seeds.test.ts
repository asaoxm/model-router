/* eslint-disable no-restricted-imports -- the point of this test is to compare the two seed lists; it is not shipped. */
import { describe, expect, it } from "vitest";
import { DEFAULT_SEED as CONSOLE_DEFAULT, SEEDS as CONSOLE_SEEDS } from "../../../../src/lib/m3/seeds";
import { DEFAULT_SEED, SEEDS } from "./seeds";

describe("landing seed list", () => {
  it("matches the console exactly", () => {
    expect(SEEDS).toEqual(CONSOLE_SEEDS);
    expect(DEFAULT_SEED.hex).toBe(CONSOLE_DEFAULT.hex);
    expect(DEFAULT_SEED.hex).toBe("#1a73e8");
  });
});
