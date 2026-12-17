import type { Adapter, AdapterContext, BuildRequestInput, UpstreamRequest } from "./types";
import { asRecord, authHeaders, joinUrl, numberOr } from "./types";

/**
 * Any provider that already speaks the OpenAI chat-completions API. The
 * catalog's `quirks` cover the handful of differences worth knowing about.
 *
 * Streaming is pass-through: no translator, so the executor pipes upstream
 * bytes straight to the client.
 */
export const openAiCompatibleAdapter: Adapter = {
  id: "openai-compatible",

  buildRequest(input: BuildRequestInput): UpstreamRequest {
    const { provider, body, stream } = input;
    const payload: Record<string, unknown> = { ...body, model: input.upstreamModelId, stream };

    const modernOpenAi = provider.id === "openai" && /^gpt-6(?:\.[12])?-/.test(input.upstreamModelId);
    if ((provider.quirks.maxTokensField === "max_completion_tokens" || modernOpenAi) && "max_tokens" in payload) {
      if (!("max_completion_tokens" in payload)) payload.max_completion_tokens = payload.max_tokens;
      delete payload.max_tokens;
    }
    if (provider.quirks.noStreamUsage) delete payload.stream_options;
    if (provider.quirks.noTools) {
      delete payload.tools;
      delete payload.tool_choice;
      delete payload.parallel_tool_calls;
    }

    return {
      url: joinUrl(provider.baseUrl, "chat/completions"),
      headers: {
        "content-type": "application/json",
        accept: stream ? "text/event-stream" : "application/json",
        ...authHeaders(provider, input.apiKey),
        ...input.forwarded,
      },
      body: JSON.stringify(payload),
    };
  },

  translateResponse(json: unknown, ctx: AdapterContext): Record<string, unknown> {
    const body = asRecord(json);
    return {
      ...body,
      id: typeof body.id === "string" ? body.id : ctx.responseId,
      object: "chat.completion",
      created: numberOr(body.created, ctx.created),
      // The caller asked for our id, so that is the id it sees back.
      model: ctx.model,
    };
  },
};
