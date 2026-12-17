# OpenRouter public API parity for local ModelRouter

Snapshot retrieved 2026-11-29 from the public OpenAPI document, version 1.0.0. It contains 177 HTTP operations across 124 paths, including one operation marked deprecated. Snapshot SHA-256 `18920dc34dc667c5b3fd6785d53605fa493b80a82ffd61838e67a012dcd8646d`. The published contract is the implementation reference. [OpenAPI specification](https://openrouter.ai/openapi.json) · [API overview](https://openrouter.ai/docs/api_reference/overview) · [Feature and reference index](https://openrouter.ai/docs/llms.txt)

## Current gateway

Eight documented operations have matching local routes. Chat Completions supports the existing fallback and provider routing features. Its validator requires `model` and `messages` and rejects `service_tier` and `speed`. Check those fields against the current schema before extending the contract. Catalog and endpoint reads use the local catalog. Generation lookup returns local request metadata. A route registration identifies coverage of the path. Field-level parity is tracked separately.

| Public operation | Local code |
| --- | --- |
| `POST /chat/completions` | [Chat gateway](../server/gateway/chat.ts) |
| `GET /models`, `GET /models/count`, `GET /model/{author}/{slug}`, `GET /models/{author}/{slug}/endpoints`, `GET /providers`, `GET /endpoints/zdr` | [Catalog gateway](../server/gateway/catalog-api.ts) |
| `GET /generation` | [Gateway app](../server/gateway/app.ts) |

The console also has local benchmarks, provider settings, access keys, requests, usage statistics, and policy versions. These can supply local data and operations for several public endpoints. See the [Phase 1 matrix](openrouter-compat-matrix.md) for field-level static routing and Chat Completions coverage.

## Implementation order

| Wave | Independent work and owners | Dependencies and exit checks |
| --- | --- | --- |
| P1 · Discovery and gateway contract | `server/gateway/` owns Models, Providers, Endpoints, Generations, and Chat contract checks. `scripts/conformance/` owns endpoint fixtures and SDK checks. | Start with read-only discovery. Match query filters, response envelopes, errors, and supported fields. Cover streaming first-data and usage behavior. Run the static routing golden traces before and after the changes. |
| P2 · Client protocols and modalities | `server/gateway/` owns Responses, Anthropic Messages, embeddings, rerank, speech, transcription, images, videos, and tool discovery. `server/adapters/` owns provider translation and capability checks. | Responses and Messages first. Test SSE event order, structured output, tools, cancellation, provider errors, and capability mismatches with mock adapters. Bound file size and remote-media handling by the applicable provider capabilities and local policy. |
| P3 · Local jobs and resources | `server/gateway/` and runtime storage own Batch, Files, Containers, and Presets. `server/bench/` owns the benchmark adapter over measured local data. | Add owned resources, retention rules, upload limits, pagination, job retries, and atomic budget usage. Local code execution and containers need a defined isolation model. |
| P4 · Account and policy equivalents | `server/gateway/` and runtime storage own API keys, BYOK, analytics, guardrails, organizations, workspace settings, external users, and configured providers and endpoints. The console owns the management screens. | Bind resources and usage to their owners. Cover key redaction, quotas, retention, permission checks, provider URL configuration, and workspace accounting. Observability exports use configured destinations. |
| P5 · Hosted integrations and enterprise extensions | `docs/` owns availability. Gateway and provider adapters own optional OAuth, SCIM, vault integrations, hosted metadata, and experimental surfaces. | Credits, payments, marketplace data, hosted identity, managed tools, and experimental services depend on the service that supplies them. Show each capability’s availability and exercise alpha and deprecated routes independently from stable client support. |

Feature checks extend beyond HTTP paths. Track provider preferences, routing variants, reasoning and tool calls, structured outputs, attachments, usage accounting, prompt caching, and data-policy flags. Verify errors and streaming with the SDK for each protocol. Start with local storage and mock upstreams. Workerd conformance belongs to the later Worker milestone. [Public feature index](https://openrouter.ai/docs/llms.txt) · [Local project guide](run-local.md)

The [RouterLM plan](routerlm-plan.md) tracks the learned router release gate. This inventory prepares the subsequent compatibility work.

### P1 discovery implementation plan

Add the public provider list, model count, and zero-data-retention endpoint list in the gateway. Use the same output-modality filter for model lists and counts. Match the documented pagination envelope and preserve the existing `total` as a client compatibility field. Expose public provider fields from catalog metadata. Treat a ZDR row as an active offering with an explicit strict retention policy. Leave performance telemetry nullable.

`server/gateway/` owns catalog mapping and edge cases. `scripts/conformance/` owns SDK checks with fixed mock offerings. Run the full verification suite and the local SDK checks. Account-scoped model discovery requires a caller policy source. Marketplace-specific filters and provider metadata require independently sourced facts. [Public OpenAPI](https://openrouter.ai/openapi.json) · [Models reference](https://openrouter.ai/docs/api/api-reference/models/get-models) · [Provider reference](https://openrouter.ai/docs/api/api-reference/providers/list-all-providers) · [Public ZDR listing](https://openrouter.ai/api/v1/endpoints/zdr)

### P1 discovery coverage

- `GET /models` and `GET /models/count` default to text output. `output_modalities=all` includes all catalog models. A comma-separated list matches any of the requested modalities. Selection for embeddings requires the catalog’s explicit embedding fact. The model list returns `total_count` and `links.next`, and retains `total` for existing clients. Explicit page sizes must be 1–1,000. Requests without pagination parameters return the full matching list. Validation errors use ModelRouter’s existing OpenAI-style envelope.
- `GET /providers` exposes catalog display names and slugs. The snapshot has no privacy-policy URLs, so the required `privacy_policy_url` is nullable. Other optional public provider metadata can be added once sourced for the same provider.
- `GET /endpoints/zdr` lists active offerings with explicit zero retention and a compatible catalog and research policy. The bundled snapshot has no provider marked for strict ZDR, so its list is empty. Mock conformance covers a positive case. Endpoint metrics are nullable because ModelRouter tracks moving averages and the public contract calls for rolling percentiles and uptime.
- `GET /models/user` awaits caller-scoped policies. The more detailed model filters and sorting, generation detail and feedback, and Chat field conformance remain in P1.

## Operation checklist

Paths below are relative to `/api/v1`. The two entries with a `/api/alpha/` prefix use the alternate host-root base in the published specification. **Route present** identifies a matching registration. Unmarked operations have no matching public route in this checkout.

<details>
<summary>P1 operations</summary>

#### Chat

- `POST /chat/completions` — route present

#### Models

- `GET /model/{author}/{slug}` — route present
- `GET /models` — route present
- `GET /models/count` — route present
- `GET /models/user`

#### Endpoints

- `GET /endpoints/zdr` — route present
- `GET /models/{author}/{slug}/endpoints` — route present

#### Providers

- `GET /providers` — route present

#### Generations

- `GET /generation` — route present
- `GET /generation/content`
- `POST /generation/feedback`

</details>

<details>
<summary>P2 operations</summary>

#### Responses+beta.responses

- `POST /responses`

#### Anthropic Messages

- `POST /messages`

#### Embeddings

- `POST /embeddings`
- `GET /embeddings/models`

#### Rerank

- `POST /rerank`

#### TTS

- `POST /audio/speech`
- `GET /audio/speech/models`
- `GET /audio/speech/models/{author}/{slug}`

#### STT

- `POST /audio/transcriptions`

#### Images

- `POST /images`
- `GET /images/models`
- `GET /images/models/{author}/{slug}/endpoints`

#### Video Generation

- `POST /videos`
- `GET /videos/{jobId}`
- `GET /videos/{jobId}/content`
- `GET /videos/models`

#### Tools

- `GET /tools`
- `GET /tools/{name}`

</details>

<details>
<summary>P3 operations</summary>

#### Batch

- `GET /batches`
- `POST /batches`
- `DELETE /batches/{id}`
- `GET /batches/{id}`
- `GET /batches/{id}/results`

#### Files

- `GET /files`
- `POST /files`
- `DELETE /files/{file_id}`
- `GET /files/{file_id}`
- `GET /files/{file_id}/content`

#### Containers

- `GET /containers/{container_id}/files`
- `GET /containers/{container_id}/files/{file_id}`
- `GET /containers/{container_id}/files/{file_id}/content`
- `POST /containers/{container_id}/files/{file_id}/promote`

#### Benchmarks

- `GET /benchmarks`

#### Presets

- `GET /presets`
- `DELETE /presets/{slug}`
- `GET /presets/{slug}`
- `POST /presets/{slug}/chat/completions`
- `POST /presets/{slug}/messages`
- `POST /presets/{slug}/responses`
- `POST /presets/{slug}/restore`
- `GET /presets/{slug}/versions`
- `GET /presets/{slug}/versions/{version}`

</details>

<details>
<summary>P4 operations</summary>

#### API Keys

- `GET /key`
- `GET /keys`
- `POST /keys`
- `DELETE /keys/{hash}`
- `GET /keys/{hash}`
- `PATCH /keys/{hash}`

#### BYOK

- `GET /byok`
- `POST /byok`
- `DELETE /byok/{id}`
- `GET /byok/{id}`
- `PATCH /byok/{id}`

#### Analytics

- `GET /activity`
- `GET /analytics/meta`
- `POST /analytics/query`

#### Observability

- `GET /observability/destinations`
- `POST /observability/destinations`
- `DELETE /observability/destinations/{id}`
- `GET /observability/destinations/{id}`
- `PATCH /observability/destinations/{id}`

#### Guardrails

- `GET /guardrails`
- `POST /guardrails`
- `DELETE /guardrails/{id}`
- `GET /guardrails/{id}`
- `PATCH /guardrails/{id}`
- `GET /guardrails/{id}/assignments/keys`
- `POST /guardrails/{id}/assignments/keys`
- `POST /guardrails/{id}/assignments/keys/remove`
- `GET /guardrails/{id}/assignments/members`
- `POST /guardrails/{id}/assignments/members`
- `POST /guardrails/{id}/assignments/members/remove`
- `GET /guardrails/assignments/keys`
- `GET /guardrails/assignments/members`

#### Guardrail Policies

- `GET /guardrails/policies/account`
- `POST /guardrails/policies/account`
- `DELETE /guardrails/policies/account/{id}`
- `PUT /guardrails/policies/account/{id}`
- `GET /guardrails/policies/assignments/api-keys/{hash}`
- `PUT /guardrails/policies/assignments/api-keys/{hash}`
- `GET /guardrails/policies/assignments/members/{member_id}`
- `PUT /guardrails/policies/assignments/members/{member_id}`
- `GET /guardrails/policies/budget`
- `POST /guardrails/policies/budget`
- `DELETE /guardrails/policies/budget/{id}`
- `GET /guardrails/policies/budget/{id}`
- `PUT /guardrails/policies/budget/{id}`
- `GET /guardrails/policies/model-availability`
- `POST /guardrails/policies/model-availability`
- `DELETE /guardrails/policies/model-availability/{id}`
- `GET /guardrails/policies/model-availability/{id}`
- `PUT /guardrails/policies/model-availability/{id}`
- `GET /guardrails/policies/moderation`
- `POST /guardrails/policies/moderation`
- `DELETE /guardrails/policies/moderation/{id}`
- `GET /guardrails/policies/moderation/{id}`
- `PUT /guardrails/policies/moderation/{id}`

#### Organization

- `GET /organization/members`
- `GET /organization/settings`
- `PATCH /organization/settings`

#### Workspaces

- `GET /workspaces`
- `POST /workspaces`
- `DELETE /workspaces/{id}`
- `GET /workspaces/{id}`
- `PATCH /workspaces/{id}`
- `GET /workspaces/{id}/members`
- `POST /workspaces/{id}/members/add`
- `POST /workspaces/{id}/members/remove`
- `GET /workspaces/{workspace_ref}/budgets`
- `DELETE /workspaces/{workspace_ref}/budgets/{interval}`
- `GET /workspaces/{workspace_ref}/budgets/{interval}`
- `PUT /workspaces/{workspace_ref}/budgets/{interval}`

#### External Users+End Users

- `GET /external-users`
- `POST /external-users`
- `DELETE /external-users/{user}`
- `GET /external-users/{user}`
- `PATCH /external-users/{user}`

#### Private Providers

- `GET /private-providers`
- `POST /private-providers`
- `DELETE /private-providers/{slug}`
- `GET /private-providers/{slug}`
- `PATCH /private-providers/{slug}`

#### Private Endpoints

- `GET /private-endpoints`
- `POST /private-endpoints`
- `DELETE /private-endpoints/{id}`
- `GET /private-endpoints/{id}`
- `PATCH /private-endpoints/{id}`
- `POST /private-endpoints/{id}/activate`
- `POST /private-endpoints/{id}/disable`
- `POST /private-endpoints/{id}/enable`
- `POST /private-endpoints/{id}/validate`

</details>

<details>
<summary>P5 operations</summary>

#### OAuth

- `POST /auth/keys`
- `POST /auth/keys/code`
- `GET /oauth/jwks`
- `POST /oauth/token`

#### SCIM

- `GET /scim/group-mappings`
- `POST /scim/group-mappings`
- `DELETE /scim/group-mappings/{id}`
- `GET /scim/group-mappings/{id}`
- `PATCH /scim/group-mappings/{id}`
- `GET /scim/groups`
- `POST /scim/sync-jobs`
- `GET /scim/sync-jobs/{id}`

#### Vault

- `GET /vault/interns/{internId}/connections`
- `GET /vault/interns/{internId}/effective-secrets`
- `GET /vault/interns/{internId}/secrets`
- `DELETE /vault/interns/{internId}/secrets/{name}`
- `PUT /vault/interns/{internId}/secrets/{name}`
- `POST /vault/interns/{internId}/secrets/copy`
- `GET /vault/secrets`
- `DELETE /vault/secrets/{name}`
- `PUT /vault/secrets/{name}`

#### Credits

- `GET /credits`
- `POST /credits/coinbase` — deprecated upstream
- `GET /credits/purchases`
- `POST /credits/purchases`
- `GET /credits/purchases/{id}`
- `GET /credits/purchases/setup`
- `GET /credits/purchases/SKILL.md`

#### Datasets

- `GET /datasets/app-rankings`
- `GET /datasets/rankings-daily`
- `GET /datasets/session-cost`

#### Classifications

- `GET /classifications/task`

#### SystemOne

- `POST /systemone`

#### alpha.decisions

- `POST /api/alpha/decisions`

#### alpha.extractions

- `POST /api/alpha/extractions`

</details>
