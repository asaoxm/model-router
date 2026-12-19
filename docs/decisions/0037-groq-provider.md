# 0037: Groq as a catalog provider

## Context

models.dev lists Groq but gives no API base URL, so the catalog sync skipped
it ("groq (no API base URL)" in the report), and a `GROQ_API_KEY` was never
used.

## Decision

- `scripts/catalog-sync.ts` lists Groq with its other known providers.
  Groq's documented OpenAI-compatible API is
  `https://api.groq.com/openai/v1`, with a bearer key from `GROQ_API_KEY`.
- The committed snapshot got only Groq, not a full refresh: the provider and
  its 7 endpoints were merged from a fresh sync. Every model they serve was
  already in the catalog. The snapshot now has 202 providers, 1,711 models and
  7,317 endpoints. A later full `pnpm catalog:sync` includes Groq the same way.
- Prices are Groq's list prices from models.dev. Groq's free tier is
  rate-limited and charges nothing, but the gateway still records list-price
  spend and holds against it, so spending limits stay conservative.

## Checked

On the Cloudflare test deployment, a 3-task benchmark on
`openai/gpt-oss-20b`, pinned to Groq with a $0.01 limit, completed 3 of 3,
all served by `groq:openai/gpt-oss-20b`. The pre-run estimate showed $0: it
prices a model at its cheapest endpoint and ignores the pinned provider. The
hard cap is unaffected. This is recorded as a follow-up.
