# Catalog report

Generated: 2026-10-21T12:26:10.519Z
Version: `modelsdev-20261021-11ab853a`
Source: [models.dev](https://models.dev/api.json) — MIT (models.dev)
Raw payload: 5.7 MB

## Counts

| Metric | Value |
| --- | --- |
| Providers | 201 |
| Canonical models | 1711 |
| Endpoints | **7310** |
| Endpoints with tools | 6555 |
| Endpoints with vision | 4468 |
| Zero-priced endpoints | 630 |
| Aliases | 1723 |

Gate: at least 1,000 endpoints — **met**.

## Size classes (heuristic, overridable)

- frontier: 264
- small: 336
- large: 342
- tiny: 287
- medium: 482

Size class is derived from the parameter count in the model name when present,
otherwise from the highest output price per million tokens. It is routing
metadata, not a benchmark result.

## Top providers by endpoints

- nano-gpt: 616
- llmgateway-providers: 432
- kilo: 396
- edenai: 353
- vercel: 292
- llmgateway: 212
- merge-gateway: 210
- requesty: 180
- aimlapi: 177
- ofox: 154
- opencode: 129
- zenmux: 126
- 302ai: 125
- pioneer: 116
- orcarouter: 114

## Skipped

- Providers (21): aihubmix (no API base URL), amazon-bedrock (no API base URL), azure (no API base URL), azure-cognitive-services (no API base URL), cerebras (no API base URL), cloudflare-ai-gateway (no API base URL), cloudflare-workers-ai (unsupported protocol in Phase 1), cohere (no API base URL), gitlab (no API base URL), google-vertex (no API base URL), google-vertex-anthropic (no API base URL), groq (no API base URL), neon (no fixed HTTP base URL), openrouter (unsupported SDK @openrouter/ai-sdk-provider), perplexity (no API base URL), qvac (no API base URL), salad-cloud (no API base URL), sap-ai-core (no API base URL), venice (no API base URL), watsonx (no API base URL), xai (no API base URL)
- Models without pricing: 410
- Duplicate endpoint ids disambiguated: 0
- Alias conflicts: 0

## Caveats

Prices go stale and differ per provider. Every endpoint keeps its `fetchedAt`;
provider-reported usage wins when computing real cost. Model ids are canonical
across providers, but the same id can be served with different quantization or
context limits, which is why routing pins an endpoint and records what served.
