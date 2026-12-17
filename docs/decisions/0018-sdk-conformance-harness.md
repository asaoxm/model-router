# 0018 — Black-box conformance with the real OpenAI SDK

- Status: accepted
- Date: 2026-11-27

## Context

The static-router plan (and AGENTS.md) called for a conformance suite using the
`openai` SDK as the client, run against the Node server and `wrangler dev`. The
`openai` package was a devDependency that no test imported, and there was no
`test:conformance` script, so the acceptance client was never exercised.

A suite that hits real providers would need keys, money and network. The
router's no-SSRF rule also forbids request-supplied base URLs, so the test
cannot point a provider somewhere else at request time.

## Decision

`npm run test:conformance` runs `scripts/conformance.ts`:

- **Synthetic catalog.** The runner writes a one-provider, one-model snapshot
  whose `baseUrl` is the local mock upstream, then boots the Node server with
  `CATALOG_PATH` pointing at it. The mock provider is declared with an env var
  (`CONFORMANCE_UPSTREAM_KEY`) that the runner sets, so provider auth is
  exercised without a real secret.
- **Mock upstream.** A `node:http` server answers `POST /v1/chat/completions`
  (JSON and SSE) and `GET /v1/models`, records every request, and returns
  OpenAI-shaped tool calls when tools are sent.
- **SDK checks.** The suite uses `new OpenAI({ baseURL })` and asserts:
  `models.list`, non-stream content + usage, bearer key forwarding, streamed
  deltas and `finish_reason`, tool definition forwarding + `tool_calls` parsing,
  `router/best` serving a concrete model with the `x-modelrouter-provider`
  header, and a typed 404 for an unknown model.
- **Targets.** `--target local|worker|all` (default all). Local boots
  `next start`; Worker boots `wrangler dev` and runs a preflight (health, typed
  `not_configured` chat error) before checking whether a catalog is loaded.
- **Honest Worker result.** The Worker does not load a catalog yet (the comment
  in `server/runtime.ts` leaves that to KV). When `/api/v1/models` is empty the
  chat suite is reported as *not run*, not passing, and the process exits 0 so
  the local result drives CI. `--require-worker` turns that into a failure.

Prerequisites are checked, not assumed: `.next/BUILD_ID` for the Node target and
`.open-next/worker.js` for the Worker target; the runner exits 2 with the build
command to run.

## Consequences

- The acceptance client is now real code: the SDK parses gateway responses,
  including SSE and tool calls, instead of tests calling handlers directly.
- Conformance covers the path a provider key and the catalog take to the wire,
  because the mock sees the actual request.
- The Worker half is a preflight until the catalog has a Worker home. That gap
  is visible in the run output and in `docs/PLAN_STATUS.md`; it is not counted
  as passing.
- The mock upstream is localhost only and bound to a random port; the temp
  catalog is written under `.wrangler/` and removed after the run.
