# 0041: Access keys are checked, durable and carry rules

Status: accepted (2026-12-20). Phase D of [the router roadmap](../router-roadmap.md).

## Context

The console could create access keys, but nothing checked them. The
OpenAI-compatible API was open to any caller, including on the Worker, where
provider secrets are set. Keys lived in memory, and their rate limit and
monthly cap were stored but never enforced.

## Decision

- **Who may call** `/api/v1/chat/completions`, `/v1/chat/completions` and
  `/api/v1/generation`:
  - a bearer access key (`sk-mr-…`) that is not revoked;
  - or any credential the admin API accepts, which covers the console's
    sign-in, the admin token and loopback in open local mode.

  An unknown or revoked key gets 401 "This access key is invalid or revoked."
  A remote caller with no key (a tunnel, or a Worker without sign-in) gets the
  admin API's 401, 403 or 503. `/api/v1/models` stays public.
- **Durable keys.** Table `access_keys` (migration `0008_access_keys`) stores
  a SHA-256 hash of the secret, never the secret. `last_used_at` is written at
  most once a minute per key.
- **Spend per key.** Each request log entry has `keyId`, in an indexed
  `key_id` column. The monthly cap sums this calendar month's (UTC) logged
  cost for the key and returns 402 once the sum reaches the cap.
- **Rate limit.** A token bucket per key, at `rateLimitPerMin`, returns 429.
  On Workers it is per isolate, so it is best effort, like the circuit
  breaker.
- **Rules.** These are hard constraints, applied before planning. No preset,
  ranking or cascade can bypass them.
  - `privacy: "zdr"` adds `provider.zdr = true`.
  - `privacy: "local"` limits `provider.only` to local providers. If the
    caller asked only for cloud providers, the request gets 403.
  - `defaultRoute` replaces `auto` and `router/auto`, for example with
    `router/cascade`. Any other model name is left alone.
- **Console.** Playground sends the console's sign-in token with its chat
  calls.

## UX

The create-key dialog has two selects. Their defaults change nothing:

- **Data rule:** Any provider, Zero-retention providers only, or Local models
  only.
- **When an app asks for auto:** Your routing policy, Cheapest, Smart static,
  or Cheap, then checked.

A key with rules shows one badge, for example "Zero retention only · Auto:
Cheap, then checked". An optional "Monthly spending cap in USD" field sets
the cap (shown as "Cap $5/month"). The rate limit stays API-only.

## Live check (2026-12-20, test deployment)

- **No credential:** a chat call got 401.
- **Admin credential:** `router/cascade` answered with a small Groq model and
  the check passed (`x-router-cascade: passed`).
- **Throwaway key:** it persisted in D1 and recorded its use. Its
  zero-retention rule found no allowed provider (the test deployment's Groq
  and Google keys are not zero-retention), and the error now says so. Once
  revoked, the key got 401.
- **History, health and simulator:** request history survived across
  isolates, provider health showed "quiet", and the simulator replayed the
  stored requests without calling a model.
