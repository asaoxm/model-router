import { describe, expect, it } from "vitest";
import {
  costPico,
  costPerCorrectAnswer,
  costPerThousandTasks,
  picoFromUsd,
  picoPerTokenFromPerMTok,
  sumPico,
  usdFromPico,
} from "./money";
import { errorResponseBody, GatewayError } from "./errors";
import { canonicalJson, createRng, hashValue } from "./rng";

describe("money", () => {
  it("keeps fractional cent prices exact", () => {
    // $0.15 per 1M tokens = 0.15 pico? No: 0.15 USD/Mtok = 150_000 pico/token.
    expect(picoPerTokenFromPerMTok(0.15)).toBe(150_000);
    expect(picoPerTokenFromPerMTok(15)).toBe(15_000_000);
    expect(picoFromUsd(1)).toBe(1_000_000_000_000);
    expect(usdFromPico(300_000_000_000)).toBe(0.3);
  });

  it("computes request cost with integer arithmetic", () => {
    const pricing = { promptPico: 150_000, completionPico: 600_000 };
    expect(costPico({ promptTokens: 1_000, completionTokens: 250 }, pricing)).toBe(150_000_000 + 150_000_000);
    expect(costPico({ promptTokens: 0, completionTokens: 0 }, pricing)).toBe(0);
    expect(costPico({ promptTokens: 1, completionTokens: 0 }, { ...pricing, requestPico: 5 })).toBe(150_005);
  });

  it("adds thousands of small costs without float drift", () => {
    const total = sumPico(Array.from({ length: 10_000 }, () => 3));
    expect(total).toBe(30_000);
    expect(Number.isInteger(total)).toBe(true);
  });

  it("does not invent a cost per correct answer when nothing is correct", () => {
    expect(costPerCorrectAnswer(1_000, 0)).toBeNull();
    expect(costPerCorrectAnswer(1_000, 4)).toBe(250);
    expect(costPerThousandTasks(2_000, 500)).toBe(4_000);
  });

  it("rejects invalid inputs instead of rounding them silently", () => {
    expect(() => costPico({ promptTokens: -1, completionTokens: 0 }, { promptPico: 1, completionPico: 1 })).toThrow();
    expect(() => picoPerTokenFromPerMTok(Number.NaN)).toThrow();
  });
});

describe("errors", () => {
  it("maps to an OpenAI-style envelope with a readable message", () => {
    const { status, body } = errorResponseBody(GatewayError.tooManyRequests("Slow down.", 1_500));
    expect(status).toBe(429);
    expect(body.error.code).toBe("rate_limit_exceeded");
    expect(body.error.message).toBe("Slow down.");
    expect(body.error.type).toBe("rate_limit_error");
  });

  it("hides internal error details", () => {
    const { status, body } = errorResponseBody(new Error("database password leaked"));
    expect(status).toBe(500);
    expect(body.error.message).not.toContain("password");
  });

  it("uses 402 for the spend cap", () => {
    const { status, body } = errorResponseBody(GatewayError.budget("Monthly cap reached."));
    expect(status).toBe(402);
    expect(body.error.code).toBe("budget_exhausted");
  });
});

describe("seeded rng", () => {
  it("is reproducible for a seed and different across seeds", () => {
    const a = createRng(42).shuffle([1, 2, 3, 4, 5, 6, 7, 8]);
    const b = createRng(42).shuffle([1, 2, 3, 4, 5, 6, 7, 8]);
    const c = createRng(43).shuffle([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
  });

  it("hashes canonically ordered objects equally", () => {
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }));
    expect(hashValue({ a: 1, b: 2 })).toBe(hashValue({ b: 2, a: 1 }));
    expect(hashValue({ a: 1 })).not.toBe(hashValue({ a: 2 }));
  });
});
