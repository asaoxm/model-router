import { describe, expect, it } from "vitest";
import { formatContext, formatCost, formatLatency, formatPercent, formatPrice, formatRelativeTime } from "./format";

describe("formatCost", () => {
  it("keeps four decimals for tiny costs", () => {
    expect(formatCost(0.0004)).toBe("$0.0004");
  });
  it("shortens larger costs", () => {
    expect(formatCost(0.42)).toBe("$0.420");
    expect(formatCost(12.5)).toBe("$12.50");
    expect(formatCost(0)).toBe("Free");
  });
});

describe("formatLatency", () => {
  it("uses ms under a second", () => {
    expect(formatLatency(420)).toBe("420 ms");
  });
  it("uses seconds above that", () => {
    expect(formatLatency(2100)).toBe("2.1 s");
  });
});

describe("formatContext", () => {
  it("abbreviates thousands", () => {
    expect(formatContext(128000)).toBe("128K");
    expect(formatContext(8192)).toBe("8.2K");
    expect(formatContext(512)).toBe("512");
  });
});

describe("formatPrice", () => {
  it("drops trailing zeros", () => {
    expect(formatPrice(0.1)).toBe("$0.1");
    expect(formatPrice(2.5)).toBe("$2.50");
    expect(formatPrice(0)).toBe("Free");
  });
});

describe("formatRelativeTime", () => {
  const now = 1_700_000_000_000;
  it("handles minutes, hours, and days", () => {
    expect(formatRelativeTime(now - 30_000, now)).toBe("just now");
    expect(formatRelativeTime(now - 5 * 60_000, now)).toBe("5m ago");
    expect(formatRelativeTime(now - 3 * 3_600_000, now)).toBe("3h ago");
    expect(formatRelativeTime(now - 2 * 86_400_000, now)).toBe("2d ago");
  });
});

describe("formatPercent", () => {
  it("keeps precision for small rates", () => {
    expect(formatPercent(0.005)).toBe("0.50%");
    expect(formatPercent(0.12)).toBe("12.0%");
  });
});
