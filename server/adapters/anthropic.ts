import { SSE_DONE, encodeSseFrame, type SseFrame } from "../core/sse";
import type { Adapter, AdapterContext, BuildRequestInput, StreamTranslator, UpstreamRequest } from "./types";
import { asRecord, authHeaders, joinUrl, numberOr } from "./types";

export const ANTHROPIC_VERSION = "2023-06-01";
const DEFAULT_MAX_TOKENS = 4_096;

/**
 * Anthropic Messages API adapter. The gateway speaks OpenAI, so the request is
 * rewritten (`system` is a top-level string, `max_tokens` is mandatory) and the
 * response is translated back, including streaming tool calls.
 */
export const anthropicAdapter: Adapter = {
  id: "anthropic",

  buildRequest(input: BuildRequestInput): UpstreamRequest {
    const { body, provider } = input;
    const system = systemText(body.messages);
    const payload: Record<string, unknown> = {
      model: input.upstreamModelId,
      max_tokens: numberOr(body.max_tokens, DEFAULT_MAX_TOKENS),
      messages: toAnthropicMessages(body.messages),
      stream: input.stream,
    };
    if (system) payload.system = system;
    for (const key of ["temperature", "top_p", "top_k"] as const) {
      if (typeof body[key] === "number") payload[key] = body[key];
    }
    if (body.stop !== undefined) payload.stop_sequences = body.stop;
    const tools = toAnthropicTools(body.tools);
    if (tools) {
      payload.tools = tools;
      const choice = toAnthropicToolChoice(body.tool_choice);
      if (choice) payload.tool_choice = choice;
    }

    return {
      url: messagesUrl(provider.baseUrl),
      headers: {
        "content-type": "application/json",
        accept: input.stream ? "text/event-stream" : "application/json",
        "anthropic-version": ANTHROPIC_VERSION,
        ...authHeaders(provider, input.apiKey),
        ...input.forwarded,
      },
      body: JSON.stringify(payload),
    };
  },

  translateResponse(json: unknown, ctx: AdapterContext): Record<string, unknown> {
    const body = asRecord(json);
    const blocks = Array.isArray(body.content) ? body.content.map(asRecord) : [];
    const text = blocks
      .filter((block) => block.type === "text" && typeof block.text === "string")
      .map((block) => block.text as string)
      .join("");
    const toolCalls = blocks
      .filter((block) => block.type === "tool_use")
      .map((block, index) => ({
        id: typeof block.id === "string" ? block.id : `toolu_${ctx.responseId}_${index}`,
        type: "function" as const,
        function: { name: String(block.name ?? ""), arguments: JSON.stringify(block.input ?? {}) },
      }));

    const usage = asRecord(body.usage);
    const prompt = numberOr(usage.input_tokens, 0);
    const completion = numberOr(usage.output_tokens, 0);

    return {
      id: typeof body.id === "string" ? body.id : ctx.responseId,
      object: "chat.completion",
      created: ctx.created,
      model: ctx.model,
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: text || null,
            ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
          },
          finish_reason: finishReason(body.stop_reason, toolCalls.length > 0),
        },
      ],
      usage: { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion },
    };
  },

  createStreamTranslator(ctx: AdapterContext): StreamTranslator {
    let toolIndex = 0;
    let finishEmitted = false;

    const chunk = (delta: Record<string, unknown>, finish: string | null, usage?: Record<string, number>): string =>
      encodeSseFrame({
        data: JSON.stringify({
          id: ctx.responseId,
          object: "chat.completion.chunk",
          created: ctx.created,
          model: ctx.model,
          choices: [{ index: 0, delta, finish_reason: finish }],
          ...(usage ? { usage } : {}),
        }),
      });

    return {
      push(frame: SseFrame): string[] {
        if (frame.data === SSE_DONE) return [];
        let payload: Record<string, unknown>;
        try {
          payload = asRecord(JSON.parse(frame.data));
        } catch {
          return [];
        }
        const type = typeof payload.type === "string" ? payload.type : frame.event;

        if (type === "message_start") {
          return [chunk({ role: "assistant", content: "" }, null)];
        }

        if (type === "content_block_start") {
          const block = asRecord(payload.content_block);
          if (block.type !== "tool_use") return [];
          const index = toolIndex++;
          return [
            chunk(
              {
                tool_calls: [
                  {
                    index,
                    id: typeof block.id === "string" ? block.id : `toolu_${ctx.responseId}_${index}`,
                    type: "function",
                    function: { name: String(block.name ?? ""), arguments: "" },
                  },
                ],
              },
              null,
            ),
          ];
        }

        if (type === "content_block_delta") {
          const delta = asRecord(payload.delta);
          if (delta.type === "text_delta" && typeof delta.text === "string") {
            return [chunk({ content: delta.text }, null)];
          }
          if (delta.type === "input_json_delta" && typeof delta.partial_json === "string") {
            // Tool blocks arrive in order, so the highest index is the current one.
            return [
              chunk(
                { tool_calls: [{ index: Math.max(0, toolIndex - 1), function: { arguments: delta.partial_json } }] },
                null,
              ),
            ];
          }
          return [];
        }

        if (type === "message_delta") {
          const usage = asRecord(payload.usage);
          const prompt = numberOr(usage.input_tokens, 0);
          const completion = numberOr(usage.output_tokens, 0);
          finishEmitted = true;
          return [
            chunk(
              {},
              finishReason(asRecord(payload.delta).stop_reason, toolIndex > 0),
              { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion },
            ),
          ];
        }

        if (type === "message_stop") {
          const frames = finishEmitted ? [] : [chunk({}, "stop")];
          return [...frames, encodeSseFrame({ data: SSE_DONE })];
        }

        // `ping`, `content_block_stop` and unknown future events carry nothing.
        return [];
      },

      finish(): string[] {
        // A truncated upstream stream still needs a terminal frame for the SDK.
        return finishEmitted ? [] : [encodeSseFrame({ data: SSE_DONE })];
      },
    };
  },
};

function messagesUrl(baseUrl: string): string {
  return /\/v1$/i.test(baseUrl.replace(/\/+$/, "")) ? joinUrl(baseUrl, "messages") : joinUrl(baseUrl, "v1/messages");
}

function systemText(messages: unknown): string {
  if (!Array.isArray(messages)) return "";
  return messages
    .map(asRecord)
    .filter((message) => message.role === "system" || message.role === "developer")
    .map((message) => messageText(message.content))
    .filter(Boolean)
    .join("\n\n");
}

function toAnthropicMessages(messages: unknown): Record<string, unknown>[] {
  if (!Array.isArray(messages)) return [];
  return messages
    .map(asRecord)
    .filter((message) => message.role !== "system" && message.role !== "developer")
    .map((message) => ({
      role: message.role === "assistant" ? "assistant" : "user",
      content: message.content ?? "",
    }));
}

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map(asRecord)
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text as string)
    .join("");
}

function toAnthropicTools(tools: unknown): Record<string, unknown>[] | null {
  if (!Array.isArray(tools) || tools.length === 0) return null;
  return tools.map((raw) => {
    const tool = asRecord(raw);
    const fn = asRecord(tool.function);
    return {
      name: String(fn.name ?? tool.name ?? ""),
      ...(typeof fn.description === "string" ? { description: fn.description } : {}),
      input_schema: asRecord(fn.parameters ?? { type: "object", properties: {} }),
    };
  });
}

function toAnthropicToolChoice(choice: unknown): Record<string, unknown> | null {
  if (typeof choice === "string") {
    if (choice === "auto") return { type: "auto" };
    if (choice === "required") return { type: "any" };
    return null;
  }
  const record = asRecord(choice);
  if (record.type === "function") {
    const name = asRecord(record.function).name;
    return name ? { type: "tool", name: String(name) } : null;
  }
  return null;
}

function finishReason(stopReason: unknown, hasTools: boolean): string {
  switch (stopReason) {
    case "max_tokens":
      return "length";
    case "tool_use":
      return "tool_calls";
    case "end_turn":
    case "stop_sequence":
      return hasTools ? "tool_calls" : "stop";
    default:
      return hasTools ? "tool_calls" : "stop";
  }
}
