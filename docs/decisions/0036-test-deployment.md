# 0036: One test deployment at staging.router.000577.xyz

## Context

The Cloudflare deployment was never production: the user runs it as a test
site. Live checks on it (decision 0029) need provider keys and an admin
token, which belong on a site named and treated as a test environment.

## Decision

- The Worker `modelrouter-console` on the AXH Cloudflare account serves only
  `staging.router.000577.xyz`, declared in `wrangler.jsonc` as a custom domain.
  `router.000577.xyz` no longer points at it.
- `ENVIRONMENT` is `staging`. It keeps its D1 database `modelrouter-bench`
  and its secrets. Demo mode stays on.
- Deploy with `pnpm run deploy`, with `CLOUDFLARE_ACCOUNT_ID` set to the AXH
  account, so the deploy never goes to another account the login can reach.
- Provider keys are Worker secrets that the owner sets with
  `wrangler secret put`: `GOOGLE_API_KEY` and `CLOUDFLARE_WORKERS_AI_TOKEN` so
  far. They are free-tier keys and will be rotated when the project is
  finished. An `ADMIN_TOKEN` secret, used only for scripted checks, lets
  admin API calls authenticate with a bearer token.

## Workers AI (2026-12-20)

The Worker sets the AXH account id as the plain var `CLOUDFLARE_ACCOUNT_ID`.
The id is not a secret; the token is the `CLOUDFLARE_WORKERS_AI_TOKEN`
secret. With both set, the `cloudflare-workers-ai` provider shows as ready
with 3 models. A 20-token test call pinned to it answered with HTTP 200.
It was a reasoning model, so it spent all 20 tokens reasoning and ended with
`finish_reason: length`. `router/cascade` treats that as a cut-off answer.
