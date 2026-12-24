# Catalog report

Generated: 2026-12-24T12:22:42.262Z
Version: `modelsdev-20261224-82209923`
Source: [models.dev](https://models.dev/api.json) — MIT (models.dev)
Raw payload: 7.1 MB

## Counts

| Metric | Value |
| --- | --- |
| Providers | 298 |
| Canonical models | 1277 |
| Endpoints | **8893** |
| Endpoints with tools | 8364 |
| Endpoints with vision | 6243 |
| Zero-priced endpoints | 457 |
| Aliases | 2396 |

Gate: at least 1,000 endpoints — **met**.

## Size classes (heuristic, overridable)

- frontier: 177
- small: 317
- large: 242
- tiny: 212
- medium: 329

Size class is derived from the parameter count in the model name when present,
otherwise from the highest output price per million tokens. It is routing
metadata, not a benchmark result.

## Top providers by endpoints

- nano-gpt: 589
- llmgateway-providers: 574
- kilo: 475
- vercel: 300
- edenai: 274
- llmgateway: 240
- trustedrouter: 235
- merge-gateway: 225
- requesty: 213
- concentrate: 173
- opencode: 164
- 302ai: 143
- orcarouter: 140
- aimlapi: 137
- cortecs: 114

## Skipped

- Providers (20): aihubmix (no API base URL), amazon-bedrock (no API base URL), azure (no API base URL), azure-cognitive-services (no API base URL), cerebras (no API base URL), cloudflare-ai-gateway (no API base URL), cloudflare-workers-ai (unsupported protocol in Phase 1), cohere (no API base URL), gitlab (no API base URL), google-vertex (no API base URL), google-vertex-anthropic (no API base URL), neon (no fixed HTTP base URL), openrouter (unsupported SDK @openrouter/ai-sdk-provider), perplexity (no API base URL), qvac (no API base URL), salad-cloud (no API base URL), sap-ai-core (no API base URL), venice (no API base URL), watsonx (no API base URL), xai (no API base URL)
- Models without pricing: 410
- Duplicate endpoint ids disambiguated: 0
- Alias conflicts: 0

## Caveats

Prices go stale and differ per provider. Every endpoint keeps its `fetchedAt`;
provider-reported usage wins when computing real cost. Model ids are canonical
across providers, but the same id can be served with different quantization or
context limits, which is why routing pins an endpoint and records what served.
