# 0047: Local provider keys, a lighter Worker start, and longer last attempts

Date: 2026-12-24. Status: accepted.

## Provider keys saved from the console

- **Add key** called `PUT /admin/api/providers/:id/key`, which only the mock API had. The gateway now has it.
- The local gateway keeps the keys in `data/provider-keys.json` (git-ignored, mode 0600). `PROVIDER_KEYS_PATH`
  moves the file. The keys are plain text, as they would be in `.env`. With `BENCH_DB_PATH=memory` they stay in memory.
- An environment variable comes first. A provider that has one cannot be changed from the console.
- The key is tried with the free check from [0046](0046-provider-connection-test.md) before it is saved. One that
  the provider refuses is not saved. If the provider cannot be reached, the key is saved.
- A key file that cannot be read is reported in the log and never overwritten.
- The Worker has no store: the route returns 503 and names the secret to set.

## Worker start

- Validating the catalog, research index and router data took most of the time spent loading them.
  `scripts/stage-worker-catalog.ts` now validates them during the build, merges the research into the catalog, and
  marks each file `checkedAtBuild`. The Worker only parses marked files. Unmarked ones, such as a custom
  `MODELROUTER_CATALOG_ASSET`, still get the full check.
- Next's own server cost more than that: it took hundreds of milliseconds of CPU to start, even for `/health`.
  `worker.ts` now sends `/health`, `/ready`, `/api/v1/*` and `/admin/api/*` straight to the gateway with the same
  security headers (`worker-direct.ts`, also used by `next.config.ts`). Pages still go through Next, and so do
  `OPTIONS`, `HEAD` and paths with a trailing slash.
- Measured on the test deployment, CPU per request for `/health`: a cold start went from 177–398 ms to 63–198 ms, and
  a warm request from 3–18 ms to 0–1 ms. That is still above the Free plan's 10 ms, so a rare 503 is possible.
  Pages cost the same as before.
- `worker-assets.test.ts` proves that both ways give the same catalog.

## Last attempt

- An attempt is limited to 30 seconds so that a fallback has time to run. The last attempt has no fallback, and an
  unstreamed answer arrives all at once, so it may now use what is left of the 90-second deadline.
- Streamed requests, earlier attempts and an explicit `attemptTimeoutMs` keep their limits.
