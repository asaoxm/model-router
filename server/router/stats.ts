/**
 * Passive endpoint statistics. Every real request updates an exponentially
 * weighted moving average, so `sort: latency|throughput` and `:nitro` reflect
 * what this gateway actually observed instead of a catalog guess.
 *
 * Missing stats rank last, never first: an unmeasured endpoint must not win a
 * latency sort by having no data.
 */

export interface EndpointStat {
  endpointId: string;
  ttfbMsEwma: number | null;
  tokensPerSecEwma: number | null;
  errorRateEwma: number | null;
  sampleCount: number;
  updatedAt: number;
}

export interface StatsSample {
  ttfbMs: number;
  tokensPerSec: number;
  error: boolean;
}

export const DEFAULT_ALPHA = 0.2;
export const MIN_SAMPLES_FOR_DISPLAY = 10;

export function ewma(previous: number | null, sample: number, alpha = DEFAULT_ALPHA): number {
  if (!Number.isFinite(sample)) throw new TypeError("sample must be finite");
  if (previous === null || !Number.isFinite(previous)) return sample;
  return previous + alpha * (sample - previous);
}

export function updateEndpointStat(
  previous: EndpointStat | null,
  endpointId: string,
  sample: StatsSample,
  now: number,
  alpha = DEFAULT_ALPHA,
): EndpointStat {
  return {
    endpointId,
    ttfbMsEwma: ewma(previous?.ttfbMsEwma ?? null, sample.ttfbMs, alpha),
    tokensPerSecEwma: ewma(previous?.tokensPerSecEwma ?? null, sample.tokensPerSec, alpha),
    errorRateEwma: ewma(previous?.errorRateEwma ?? null, sample.error ? 1 : 0, alpha),
    sampleCount: (previous?.sampleCount ?? 0) + 1,
    updatedAt: now,
  };
}

export function hasEnoughData(stat: EndpointStat | null | undefined): boolean {
  return Boolean(stat && stat.sampleCount >= MIN_SAMPLES_FOR_DISPLAY);
}

export interface EndpointStatsStore {
  get(endpointId: string): Promise<EndpointStat | null>;
  set(stat: EndpointStat): Promise<void>;
  list(endpointIds: readonly string[]): Promise<Map<string, EndpointStat>>;
}

export class MemoryEndpointStatsStore implements EndpointStatsStore {
  private readonly stats = new Map<string, EndpointStat>();

  async get(endpointId: string): Promise<EndpointStat | null> {
    return this.stats.get(endpointId) ?? null;
  }

  async set(stat: EndpointStat): Promise<void> {
    this.stats.set(stat.endpointId, { ...stat });
  }

  async list(endpointIds: readonly string[]): Promise<Map<string, EndpointStat>> {
    const result = new Map<string, EndpointStat>();
    for (const id of endpointIds) {
      const stat = this.stats.get(id);
      if (stat) result.set(id, { ...stat });
    }
    return result;
  }
}

export type EndpointSort = "latency" | "throughput";

/** `:nitro` means fastest; `:floor` means cheapest. */
export function sortFromVariant(variant: string): EndpointSort | "price" | null {
  switch (variant) {
    case "nitro":
      return "throughput";
    case "floor":
      return "price";
    default:
      return null;
  }
}

/**
 * Stable ordering with measured endpoints first. Ties keep the router's
 * original order, and endpoints without stats keep their relative order at the
 * end.
 */
export function rankEndpoints<T extends { id: string }>(
  endpoints: readonly T[],
  stats: ReadonlyMap<string, EndpointStat>,
  sort: EndpointSort,
): T[] {
  const measured: { endpoint: T; value: number; index: number }[] = [];
  const missing: { endpoint: T; index: number }[] = [];

  endpoints.forEach((endpoint, index) => {
    const stat = stats.get(endpoint.id);
    const value = sort === "latency" ? stat?.ttfbMsEwma : stat?.tokensPerSecEwma;
    if (!stat || typeof value !== "number" || !Number.isFinite(value)) {
      missing.push({ endpoint, index });
    } else {
      measured.push({ endpoint, value, index });
    }
  });

  measured.sort((a, b) => {
    const delta = sort === "latency" ? a.value - b.value : b.value - a.value;
    return delta !== 0 ? delta : a.index - b.index;
  });

  return [...measured.map((entry) => entry.endpoint), ...missing.sort((a, b) => a.index - b.index).map((entry) => entry.endpoint)];
}
