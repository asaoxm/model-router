/**
 * Login rate limiting. Two independent limits — per account and per IP — are
 * checked *before* any password hashing, so an attacker cannot buy CPU with
 * bogus attempts.
 *
 * This is a single-process fixed-window counter. It is honest about its scope:
 * on Workers each isolate has its own counter, so the durable limiter belongs in
 * storage. The interface is the same, which is why this lives behind a class
 * rather than inline in the route.
 */
import { AuthError } from "./tokens";

export interface WindowLimit {
  /** Attempts allowed per window. */
  limit: number;
  windowMs: number;
}

export interface LoginLimits {
  account: WindowLimit;
  ip: WindowLimit;
}

export const DEFAULT_LOGIN_LIMITS: LoginLimits = {
  // A human typo is fine; 10 failures in 15 minutes is not.
  account: { limit: 10, windowMs: 15 * 60 * 1_000 },
  // An office behind one NAT must still be able to sign in, so this is looser.
  ip: { limit: 50, windowMs: 15 * 60 * 1_000 },
};

export interface RateLimitDecision {
  allowed: boolean;
  scope: "account" | "ip" | null;
  retryAfterMs: number;
  remaining: { account: number; ip: number };
}

interface Counter {
  count: number;
  resetAt: number;
}

const MAX_TRACKED_KEYS = 20_000;

export class LoginRateLimiter {
  private readonly counters = new Map<string, Counter>();

  constructor(
    private readonly limits: LoginLimits = DEFAULT_LOGIN_LIMITS,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** Count an attempt and report whether it may proceed. */
  attempt(input: { account: string; ip: string }): RateLimitDecision {
    const now = this.now();
    this.prune(now);
    const accountKey = `acct:${normalise(input.account)}`;
    const ipKey = `ip:${input.ip || "unknown"}`;

    const account = this.hit(accountKey, this.limits.account, now);
    const ip = this.hit(ipKey, this.limits.ip, now);

    const accountBlocked = account.count > this.limits.account.limit;
    const ipBlocked = ip.count > this.limits.ip.limit;
    const blocked = accountBlocked || ipBlocked;

    return {
      allowed: !blocked,
      scope: accountBlocked ? "account" : ipBlocked ? "ip" : null,
      retryAfterMs: blocked
        ? Math.max(0, (accountBlocked ? account.resetAt : ip.resetAt) - now)
        : 0,
      remaining: {
        account: Math.max(0, this.limits.account.limit - account.count),
        ip: Math.max(0, this.limits.ip.limit - ip.count),
      },
    };
  }

  /** A successful login clears the account's counter but not the IP's. */
  resetAccount(account: string): void {
    this.counters.delete(`acct:${normalise(account)}`);
  }

  /** Number of tracked keys, for tests and diagnostics. */
  size(): number {
    return this.counters.size;
  }

  private hit(key: string, limit: WindowLimit, now: number): Counter {
    const existing = this.counters.get(key);
    if (!existing || existing.resetAt <= now) {
      const fresh: Counter = { count: 1, resetAt: now + limit.windowMs };
      this.counters.set(key, fresh);
      return fresh;
    }
    existing.count += 1;
    return existing;
  }

  private prune(now: number): void {
    if (this.counters.size < MAX_TRACKED_KEYS) return;
    for (const [key, counter] of this.counters) {
      if (counter.resetAt <= now) this.counters.delete(key);
    }
  }
}

/** Throws the OpenAI-shaped auth error the route layer already understands. */
export function assertLoginAllowed(decision: RateLimitDecision): void {
  if (decision.allowed) return;
  const seconds = Math.max(1, Math.ceil(decision.retryAfterMs / 1_000));
  throw new AuthError(
    "rate_limited",
    `Too many sign-in attempts. Try again in ${seconds} second${seconds === 1 ? "" : "s"}.`,
    429,
    decision.retryAfterMs,
  );
}

function normalise(account: string): string {
  return account.trim().toLowerCase();
}
