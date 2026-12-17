# 0008 — Provider performance preferences and unsupported routing fields

Date: 2026-11-12
Status: accepted

## Context

The compatibility matrix promised soft handling for
`provider.preferred_min_throughput` and `provider.preferred_max_latency`, but the
request schema accepted them while the router ignored them. The same schema
silently dropped `provider.enforce_distillable_text`, and the chat body forwarded
`service_tier` / `speed` upstream even though this gateway does not implement
service tiers. Accepting those fields without effect is worse than rejecting
them: the caller believes a latency, throughput, distillation, or billing
constraint was applied.

## Decision

1. **Numeric soft hints reorder, never filter.** After the requested strategy
   orders endpoints, endpoints that meet both thresholds move ahead of those that
   miss them. Misses remain in the chain as fallbacks. A missing measurement
   counts as a miss, because no data cannot prove a threshold was met.
2. **Units follow the public API.** `preferred_min_throughput` is tokens per
   second and `preferred_max_latency` is seconds. Measured TTFB is stored in
   milliseconds, so the comparison multiplies the hint by 1,000.
3. **Explicit provider order wins.** When `provider.order` is present it is the
   caller's strongest instruction, so the soft hints do not reshuffle it.
4. **Unsupported forms are typed 400s.** Percentile objects for the performance
   hints are rejected because only EWMAs are stored, not percentiles.
   `enforce_distillable_text` is rejected because the catalog has no
   distillation field, and `service_tier` / `speed` are rejected because routing
   or billing them as the default tier would be a lie.

## Consequences

- The compatibility matrix keeps `partial` for the performance hints: the
  number form works, percentile objects remain unimplemented.
- Existing requests that sent the unsupported fields now fail at the boundary
  instead of being served with a silently different routing decision.
- Cold-start installs with no measurements put every endpoint in the same
  non-preferred bucket, so their existing order is unchanged.
