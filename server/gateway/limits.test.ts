import { describe, expect, it } from "vitest";
import { checkMonthlyCap, rateLimitError, spendCapError, startOfNextMonth, TokenBucketRateLimiter } from "./limits";

describe("token bucket", () => {
  it("allows the burst, then refuses with a retry hint", async () => {
    let now = 0;
    const limiter = new TokenBucketRateLimiter(2, () => now);
    expect((await limiter.consume("k")).allowed).toBe(true);
    expect((await limiter.consume("k")).allowed).toBe(true);
    const denied = await limiter.consume("k");
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterMs).toBeGreaterThan(0);
    expect(rateLimitError(denied).status).toBe(429);
  });

  it("refills over time and isolates keys", async () => {
    let now = 0;
    const limiter = new TokenBucketRateLimiter(2, () => now);
    await limiter.consume("a");
    await limiter.consume("a");
    expect((await limiter.consume("b")).allowed).toBe(true);
    now = 30_000;
    expect((await limiter.consume("a")).allowed).toBe(true);
  });
});

describe("monthly spend cap", () => {
  it("is a no-op when no cap is configured", () => {
    const check = checkMonthlyCap(10_000, null);
    expect(check.allowed).toBe(true);
    expect(check.capUsd).toBeNull();
  });

  it("blocks at the cap and reports the reset date", () => {
    const cap = 1;
    const half = checkMonthlyCap(500_000_000_000, cap, Date.UTC(2026, 9, 21));
    expect(half.allowed).toBe(true);
    const over = checkMonthlyCap(1_000_000_000_000, cap, Date.UTC(2026, 9, 21));
    expect(over.allowed).toBe(false);
    expect(over.resetsAt).toBe(Date.UTC(2026, 10, 1));
  });

  it("returns a readable 402, not a generic failure", () => {
    const error = spendCapError(checkMonthlyCap(2_000_000_000_000, 1));
    expect(error.status).toBe(402);
    expect(error.message).toContain("$1.00");
    expect(error.message).toContain("Access keys");
  });

  it("resets on the first of the next month in UTC", () => {
    expect(startOfNextMonth(Date.UTC(2026, 11, 31, 23, 59))).toBe(Date.UTC(2027, 0, 1));
  });
});
