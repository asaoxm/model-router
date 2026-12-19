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
