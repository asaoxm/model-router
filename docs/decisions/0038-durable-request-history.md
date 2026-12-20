# 0038: Durable request history and provider health

Status: accepted (2026-12-20). Phase A of [the router roadmap](../router-roadmap.md).

## Context

The request log was an array in memory, so every restart lost it, and Workers
lost it on every new isolate. Provider health and the routing simulator
(phase C) both need real history.

## Decision

- **Storage.** The log moves into the bench SQL store as table `request_log`
  (migration `0007_request_log`), so it uses SQLite locally and D1 on Workers.
  The indexed columns are the ones that rollups need. The full entry is stored
  as JSON. `MemoryRequestLog` keeps the same contract for tests.
- **Order and paging.** Newest first. The cursor is `<at>_<id>`.
- **Retention.** The `retentionDays` setting prunes old entries, at most once
  an hour, as part of a write. Reads never prune.
- **Writes are awaited.** On Workers, an unawaited D1 write can be cut off once
  the response is sent. One insert adds a few milliseconds before the first
  byte.
- **Failures are logged.** When every upstream attempt fails, the executor puts
  its attempts on the error. The gateway logs a failed entry for the last
  provider tried. Before this, failed requests were not logged at all.
- **Features, never text.** Each entry keeps what routing saw: task type,
  estimated prompt tokens, images, tools, JSON schema and max tokens. Prompt
  text is still stored only when prompt logging is on.
- **Provider health.** `providerHealth` is a pure function over the last 24
  hours (at most 2,000 requests):
  - Quiet: fewer than 5 requests.
  - Failing: under 50% succeeded. The provider shows as "Failing" (status
    `paused`).
  - Degraded: under 90% succeeded.
  - Healthy: otherwise.
  The providers API sets each provider's status from this health. A provider
  with no key keeps its "missing key" status.

## UX

There is no new screen. Settings → Providers already shows Ready, Degraded and
Failing. A non-healthy provider gets one templated sentence under it, for
example "82% of 40 requests succeeded in the last 24 hours; median 910 ms."
Healthy providers show nothing extra.

## Not done

Health does not change routing yet. The per-endpoint circuit breaker still
handles live failures. Using history in ranking is part of phase C, and only
if the simulator shows that it helps.
