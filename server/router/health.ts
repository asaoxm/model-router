/**
 * Per-endpoint circuit breaker. Best-effort on Workers (isolates are
 * ephemeral); correctness never depends on it, and the router reads an
 * immutable snapshot so planning stays pure.
 */
export type HealthSnapshot = ReadonlyMap<string, number>;

export class CircuitBreaker {
  private readonly failures = new Map<string, number>();
  private readonly openUntil = new Map<string, number>();

  constructor(
    private readonly threshold = 3,
    private readonly cooldownMs = 30_000,
  ) {}

  recordSuccess(endpointId: string): void {
    this.failures.delete(endpointId);
    this.openUntil.delete(endpointId);
  }

  recordFailure(endpointId: string, now: number): void {
    const count = (this.failures.get(endpointId) ?? 0) + 1;
    this.failures.set(endpointId, count);
    if (count >= this.threshold) this.openUntil.set(endpointId, now + this.cooldownMs);
  }

  isOpen(endpointId: string, now: number): boolean {
    const until = this.openUntil.get(endpointId);
    if (until === undefined) return false;
    if (until <= now) {
      // Half-open: allow the next attempt. A success clears; a failure reopens.
      this.openUntil.delete(endpointId);
      this.failures.set(endpointId, this.threshold - 1);
      return false;
    }
    return true;
  }

  snapshot(now: number): HealthSnapshot {
    const map = new Map<string, number>();
    for (const [endpointId, until] of this.openUntil) if (until > now) map.set(endpointId, until);
    return map;
  }
}
