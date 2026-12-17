import { GatewayError } from "../core/errors";
import { PICO_PER_USD, usdFromPico } from "../core/money";

/**
 * Limits are guardrails on your own provider spend, not billing. Both are
 * ports so Workers can use the Rate Limiting binding and local mode can use
 * the in-memory implementation below.
 */

export interface RateDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterMs: number;
}

export interface RateLimiter {
  consume(key: string, cost?: number): Promise<RateDecision>;
}

export class TokenBucketRateLimiter implements RateLimiter {
  private readonly buckets = new Map<string, { tokens: number; updatedAt: number }>();

  constructor(
    private readonly perMinute: number,
    private readonly now: () => number = () => Date.now(),
  ) {
    if (!Number.isFinite(perMinute) || perMinute <= 0) throw new RangeError("perMinute must be positive");
  }

  async consume(key: string, cost = 1): Promise<RateDecision> {
    const now = this.now();
    const refillPerMs = this.perMinute / 60_000;
    const current = this.buckets.get(key) ?? { tokens: this.perMinute, updatedAt: now };
    const refilled = Math.min(this.perMinute, current.tokens + (now - current.updatedAt) * refillPerMs);

    if (refilled < cost) {
      this.buckets.set(key, { tokens: refilled, updatedAt: now });
      const needed = cost - refilled;
      return {
        allowed: false,
        limit: this.perMinute,
        remaining: Math.floor(refilled),
        retryAfterMs: Math.ceil(needed / refillPerMs),
      };
    }

    const remaining = refilled - cost;
    this.buckets.set(key, { tokens: remaining, updatedAt: now });
    return { allowed: true, limit: this.perMinute, remaining: Math.floor(remaining), retryAfterMs: 0 };
  }
}

export function rateLimitError(decision: RateDecision): GatewayError {
  return GatewayError.tooManyRequests(
    `Rate limit reached for this key (${decision.limit} requests per minute). Retry in ${Math.max(1, Math.ceil(decision.retryAfterMs / 1_000))} s.`,
    decision.retryAfterMs,
  );
}

export interface SpendCapCheck {
  allowed: boolean;
  spentUsd: number;
  capUsd: number | null;
  resetsAt: number | null;
}

/**
 * Soft monthly spend cap from logged cost. When it is exceeded the gateway
 * returns a 402 with a readable message; the console shows a banner.
 */
export function checkMonthlyCap(
  spentPico: number,
  capUsd: number | null | undefined,
  now = Date.now(),
): SpendCapCheck {
  if (capUsd === null || capUsd === undefined) {
    return { allowed: true, spentUsd: usdFromPico(spentPico), capUsd: null, resetsAt: null };
  }
  const capPico = Math.round(capUsd * PICO_PER_USD);
  return {
    allowed: spentPico < capPico,
    spentUsd: usdFromPico(spentPico),
    capUsd,
    resetsAt: startOfNextMonth(now),
  };
}

export function spendCapError(check: SpendCapCheck): GatewayError {
  return GatewayError.budget(
    `This key reached its monthly spending cap of $${check.capUsd?.toFixed(2)}. It resets on ${new Date(
      check.resetsAt ?? Date.now(),
    ).toISOString().slice(0, 10)}. Raise the cap in Access keys to continue.`,
  );
}

export function startOfNextMonth(now: number): number {
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
}
