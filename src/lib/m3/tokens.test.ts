import { describe, expect, it } from "vitest";
import { CONTRAST_PAIRS, cssVarName, rolesForSeed, themeCss } from "./tokens";
import { AA_NORMAL, contrastRatio } from "./contrast";
import { SEEDS } from "./seeds";

const SEED_HEXES = [SEEDS[0]!.hex, SEEDS[1]!.hex, SEEDS[4]!.hex];

describe.each(SEED_HEXES)("M3 tokens for seed %s", (seed) => {
  it.each([false, true])("meets AA for every text pair (dark=%s)", (dark) => {
    const roles = rolesForSeed(seed, dark);
    for (const [foreground, background] of CONTRAST_PAIRS) {
      const ratio = contrastRatio(roles[foreground], roles[background]);
      expect(ratio, `${foreground} on ${background}`).toBeGreaterThanOrEqual(AA_NORMAL);
    }
  });
});

describe("themeCss", () => {
  it("emits both modes with kebab-case custom properties", () => {
    const css = themeCss(SEEDS[0]!.hex);
    expect(css).toContain(":root {");
    expect(css).toContain(".dark {");
    expect(css).toContain(cssVarName("surfaceContainerHigh"));
    expect(css).toContain("--md-sys-color-surface-container-high:");
    expect(css).toContain("--md-sys-color-on-surface-variant:");
  });

  it("produces different surfaces for light and dark", () => {
    const light = rolesForSeed(SEEDS[0]!.hex, false);
    const dark = rolesForSeed(SEEDS[0]!.hex, true);
    expect(light.surface).not.toBe(dark.surface);
    expect(contrastRatio(light.surface, dark.surface)).toBeGreaterThan(10);
  });
});
