/**
 * Black-box conformance checks using the real `openai` SDK against the gateway.
 * The same suite runs against the Node server and `wrangler dev`; the runner
 * decides which target to boot.
 */
import OpenAI from "openai";
import {
  CONFORMANCE_PROVIDER_NAME,
  CONFORMANCE_RETAINING_PROVIDER_ID,
  CONFORMANCE_RETAINING_PROVIDER_NAME,
  CONFORMANCE_UPSTREAM_KEY_ENV,
} from "./catalog";
import type { MockUpstream } from "./upstream";

export interface ConformanceCheck {
  name: string;
  ok: boolean;
  detail: string;
}

/** The credential the SDK client sends. The Worker target requires one (decision 0041). */
export const CONFORMANCE_CLIENT_TOKEN = "conformance-client";

export interface SuiteInput {
  /** Gateway root, for example `http://127.0.0.1:8791/api/v1`. */
  baseUrl: string;
  modelId: string;
  providerId: string;
  apiKey: string;
  upstream: MockUpstream;
}

async function check(
  checks: ConformanceCheck[],
  name: string,
  run: () => Promise<string>,
): Promise<void> {
  try {
    checks.push({ name, ok: true, detail: await run() });
  } catch (error) {
    checks.push({ name, ok: false, detail: (error as Error).message });
  }
}

function fail(message: string): never {
  throw new Error(message);
}

export async function runConformanceSuite(input: SuiteInput): Promise<ConformanceCheck[]> {
  const checks: ConformanceCheck[] = [];
  const client = new OpenAI({ baseURL: input.baseUrl, apiKey: CONFORMANCE_CLIENT_TOKEN, maxRetries: 0 });
  const messages = [{ role: "user" as const, content: "Say hi" }];

  await check(checks, "models.list returns the catalog entry", async () => {
    const list = await client.models.list();
    const found = list.data.find((model) => model.id === input.modelId);
    if (!found) fail(`${input.modelId} missing from ${list.data.length} models`);
    return `${list.data.length} model(s)`;
  });

  await check(checks, "models/count uses the public count envelope and modality filter", async () => {
    type ModelCount = { data: { count: number } };
    const [list, textCount, imageCount, allCount] = await Promise.all([
      client.models.list(),
      client.get<ModelCount>("/models/count"),
      client.get<ModelCount>("/models/count", { query: { output_modalities: "image" } }),
      client.get<ModelCount>("/models/count", { query: { output_modalities: "all" } }),
    ]);
    if (textCount.data.count !== 1 || textCount.data.count !== list.data.length) {
      fail("default model count did not match the synthetic text model list");
    }
    if (imageCount.data.count !== 0 || allCount.data.count !== 1) {
      fail("output_modalities did not select the expected fixture models");
    }
    return "1 text model, 0 image models, 1 across all modalities";
  });

  await check(checks, "providers expose only public discovery metadata", async () => {
    const { data } = await client.get<{ data: Array<Record<string, unknown>> }>("/providers");
    const publicFields = new Set([
      "name", "slug", "privacy_policy_url", "terms_of_service_url", "status_page_url", "datacenters", "headquarters",
    ]);
    const names = new Map([
      [input.providerId, CONFORMANCE_PROVIDER_NAME],
      [CONFORMANCE_RETAINING_PROVIDER_ID, CONFORMANCE_RETAINING_PROVIDER_NAME],
    ]);
    for (const provider of data) {
      if (typeof provider.slug !== "string" || names.get(provider.slug) !== provider.name) {
        fail("provider row has an unexpected name or slug");
      }
      names.delete(provider.slug);
      if (provider.privacy_policy_url !== null || Object.keys(provider).some((key) => !publicFields.has(key))) {
        fail("provider row has undocumented fields or substitutes unknown privacy metadata");
      }
    }
    if (names.size !== 0) fail("one or more fixture providers were missing");
    const serialized = JSON.stringify(data);
    if ([input.upstream.url, input.apiKey, CONFORMANCE_UPSTREAM_KEY_ENV].some((value) => serialized.includes(value))) {
      fail("provider response divulged private upstream configuration");
    }
    return "two provider names and slugs with nullable privacy metadata";
  });

  await check(checks, "endpoints/zdr returns only the active zero-retention offer", async () => {
    const { data } = await client.get<{ data: Array<{
      model_id: string;
      model_name: string;
      provider_name: string;
      context_length: number;
      max_completion_tokens: number;
      pricing: { prompt: string; completion: string };
      supported_parameters: string[];
    }> }>("/endpoints/zdr");
    const [endpoint] = data;
    if (data.length !== 1 || !endpoint?.model_name || endpoint.model_id !== input.modelId
      || endpoint.provider_name !== CONFORMANCE_PROVIDER_NAME) {
      fail("ZDR discovery did not isolate the fixture's active zero-retention offer");
    }
    if (endpoint.context_length !== 128_000 || endpoint.max_completion_tokens !== 4_096
      || !endpoint.supported_parameters.includes("tools")) {
      fail("ZDR endpoint omitted catalog limits or capabilities");
    }
    if (typeof endpoint.pricing.prompt !== "string" || Number(endpoint.pricing.prompt) !== 1e-9
      || typeof endpoint.pricing.completion !== "string" || Number(endpoint.pricing.completion) !== 2e-9) {
      fail("ZDR endpoint did not express USD per-token pricing as strings");
    }
    return "one ZDR offer with model metadata, limits, and USD per-token prices";
  });

  await check(checks, "chat.completions (non-stream) returns content and usage", async () => {
    const completion = await client.chat.completions.create({ model: input.modelId, messages });
    const content = completion.choices[0]?.message.content;
    if (content !== "conformance says hi") fail(`unexpected content: ${JSON.stringify(content)}`);
    if (completion.model !== input.modelId) fail(`model was ${completion.model}`);
    if (completion.usage?.total_tokens !== 8) fail(`usage total ${completion.usage?.total_tokens}`);
    return "content and usage parsed";
  });

  await check(checks, "provider key is forwarded as a bearer token", async () => {
    const sent = input.upstream.last();
    const header = sent?.headers.authorization;
    if (header !== `Bearer ${input.apiKey}`) fail(`authorization was ${JSON.stringify(header)}`);
    return "authorization header reached the upstream";
  });

  await check(checks, "chat.completions (stream) passes SSE through", async () => {
    const stream = await client.chat.completions.create({
      model: input.modelId,
      messages,
      stream: true,
    });
    let text = "";
    let finish: string | null = null;
    for await (const chunk of stream) {
      const choice = chunk.choices[0];
      if (choice?.delta?.content) text += choice.delta.content;
      if (choice?.finish_reason) finish = choice.finish_reason;
    }
    if (text !== "conformance says hi") fail(`streamed text: ${JSON.stringify(text)}`);
    if (finish !== "stop") fail(`finish_reason was ${finish}`);
    return "3 deltas, finish_reason stop";
  });

  await check(checks, "tools are forwarded and tool calls are returned", async () => {
    const completion = await client.chat.completions.create({
      model: input.modelId,
      messages,
      tools: [
        {
          type: "function",
          function: {
            name: "get_weather",
            description: "Look up the weather",
            parameters: { type: "object", properties: { city: { type: "string" } } },
          },
        },
      ],
      tool_choice: "auto",
    });
    const call = completion.choices[0]?.message.tool_calls?.[0];
    if (call?.type !== "function" || call.function.name !== "get_weather") {
      fail("no get_weather tool call in the response");
    }
    const sent = input.upstream.last()?.body;
    if (!Array.isArray(sent?.tools) || sent.tools.length !== 1) fail("tools were not forwarded upstream");
    return "tool definition forwarded, tool_calls parsed";
  });

  await check(checks, "router/best serves a concrete model and reports the provider", async () => {
    const { data, response } = await client.chat.completions
      .create({ model: "router/best", messages })
      .withResponse();
    if (data.model !== input.modelId) fail(`served ${data.model} instead of ${input.modelId}`);
    const provider = response.headers.get("x-modelrouter-provider");
    if (provider !== input.providerId) fail(`provider header was ${JSON.stringify(provider)}`);
    return `${data.model} via ${provider}`;
  });

  await check(checks, "unknown model is a typed 404", async () => {
    try {
      await client.chat.completions.create({ model: "conformance/does-not-exist", messages });
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status !== 404) fail(`status was ${status}`);
      return "404 model_not_found";
    }
    return fail("the request unexpectedly succeeded");
  });

  await check(checks, "router/smart executes the selected model", async () => {
    const { data, response } = await client.chat.completions.create({ model: "router/smart", messages }).withResponse();
    if (data.model !== input.modelId) fail(`served ${data.model} instead of ${input.modelId}`);
    const provider = response.headers.get("x-modelrouter-provider");
    if (provider !== input.providerId) fail(`provider header was ${JSON.stringify(provider)}`);
    return `${data.model} via ${provider}`;
  });
  return checks;
}
