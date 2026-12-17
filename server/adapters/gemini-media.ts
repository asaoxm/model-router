import { GatewayError } from "../core/errors";
import { encodeSseFrame, SSE_DONE } from "../core/sse";
import { asRecord, joinUrl, numberOr, type Adapter } from "./types";

type GeminiPart = { text: string } | { inlineData: { mimeType: string; data: string } };
type GeminiTurn = { role: "user" | "model"; parts: GeminiPart[] };
const MAX_INLINE_BODY_CHARS = 19_000_000;

export function supportsGeminiMedia(providerId: string, upstreamModelId: string): boolean {
  return providerId === "google" && /^gemini-(4-(neon|carbon|argon|hydrogen)|3\.8-flash)$/.test(upstreamModelId);
}

/** The gateway forwards inline bytes only. It never downloads provider input URLs. */
export function parseGeminiMedia(messages: unknown): { contents: GeminiTurn[]; system: Array<{ text: string }> } | null {
  if (!Array.isArray(messages)) return null;
  let size = 0;
  const contents: GeminiTurn[] = [];
  const system: Array<{ text: string }> = [];
  for (const value of messages) {
    const message = asRecord(value);
    const role = message.role;
    if (role !== "user" && role !== "assistant" && role !== "system" && role !== "developer") return null;
    const parts: GeminiPart[] = [];
    const content = typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content;
    if (!Array.isArray(content)) return null;
    for (const item of content) {
      const part = asRecord(item);
      if ((part.type === "text" || part.type === "input_text") && typeof part.text === "string") {
        size += part.text.length * 4;
        parts.push({ text: part.text });
        continue;
      }
      if (role !== "user") return null;
      const file = asRecord(part.file ?? part.input_file);
      const url = asRecord(part.video_url ?? part.image_url ?? part.audio_url);
      const dataUrl = file.file_data ?? url.url ?? part.file_data ?? part.video_url ?? part.image_url ?? part.audio_url ?? part.url;
      if (typeof dataUrl !== "string") return null;
      size += dataUrl.length;
      if (size > MAX_INLINE_BODY_CHARS) return null;
      const data = /^data:(application\/pdf|(?:video|image|audio)\/[a-z0-9.+-]+);base64,([a-z0-9+/]+=*)$/i.exec(dataUrl);
      if (!data || data[2]!.length % 4 !== 0 || data[2]!.endsWith("===")) return null;
      parts.push({ inlineData: { mimeType: data[1]!.toLowerCase(), data: data[2]! } });
    }
    if (!parts.length) return null;
    if (role === "system" || role === "developer") {
      for (const part of parts) if ("text" in part) system.push(part);
    } else {
      contents.push({ role: role === "assistant" ? "model" : "user", parts });
    }
  }
  return contents.length && size <= MAX_INLINE_BODY_CHARS ? { contents, system } : null;
}

function choice(value: unknown) {
  const candidate = asRecord(value);
  const parts = asRecord(candidate.content).parts;
  const text = Array.isArray(parts)
    ? parts.map(asRecord).filter((part) => part.thought !== true && typeof part.text === "string").map((part) => part.text).join("")
    : "";
  const finish = candidate.finishReason;
  const finishReason = finish === "MAX_TOKENS" ? "length" : finish === "STOP" ? "stop" : finish ? "content_filter" : null;
  return { text, finishReason };
}

function usage(value: unknown) {
  const meta = asRecord(value);
  if (typeof meta.promptTokenCount !== "number") return undefined;
  const completion = numberOr(meta.candidatesTokenCount, 0) + numberOr(meta.thoughtsTokenCount, 0);
  return { prompt_tokens: meta.promptTokenCount, completion_tokens: completion, total_tokens: meta.promptTokenCount + completion };
}

export const geminiMediaAdapter: Adapter = {
  id: "gemini-media",
  buildRequest({ provider, upstreamModelId, body, apiKey, stream }) {
    const input = parseGeminiMedia(body.messages);
    if (!input) throw GatewayError.badRequest("Use inline base64 data URLs for Gemini PDF and video requests.", "messages");
    const format = asRecord(body.response_format);
    const schema = asRecord(format.json_schema).schema;
    const generationConfig = {
      maxOutputTokens: body.max_completion_tokens ?? body.max_tokens,
      temperature: body.temperature,
      topP: body.top_p,
      responseMimeType: format.type === "json_object" || format.type === "json_schema" ? "application/json" : undefined,
      responseJsonSchema: format.type === "json_schema" ? schema : undefined,
    };
    return {
      url: joinUrl(provider.baseUrl.replace(/\/openai\/?$/, ""), `models/${encodeURIComponent(upstreamModelId)}:${stream ? "streamGenerateContent?alt=sse" : "generateContent"}`),
      headers: { "x-goog-api-key": apiKey ?? "", "content-type": "application/json", accept: stream ? "text/event-stream" : "application/json" },
      body: JSON.stringify({ contents: input.contents, systemInstruction: input.system.length ? { parts: input.system } : undefined, generationConfig }),
    };
  },
  translateResponse(value, ctx) {
    const response = asRecord(value);
    const candidate = choice(Array.isArray(response.candidates) ? response.candidates[0] : undefined);
    return {
      id: ctx.responseId, object: "chat.completion", created: ctx.created, model: ctx.model,
      choices: [{ index: 0, message: { role: "assistant", content: candidate.text }, finish_reason: candidate.finishReason ?? "content_filter" }],
      usage: usage(response.usageMetadata),
    };
  },
  createStreamTranslator(ctx) {
    let started = false;
    return {
      push(frame) {
        if (!frame.data || frame.data === SSE_DONE) return [];
        const response = asRecord(JSON.parse(frame.data));
        const candidate = choice(Array.isArray(response.candidates) ? response.candidates[0] : undefined);
        const tokens = usage(response.usageMetadata);
        if (!candidate.text && !candidate.finishReason && !tokens) return [];
        const delta = { ...(!started ? { role: "assistant" } : {}), ...(candidate.text ? { content: candidate.text } : {}) };
        started = true;
        return [encodeSseFrame({ data: JSON.stringify({
          id: ctx.responseId, object: "chat.completion.chunk", created: ctx.created, model: ctx.model,
          choices: [{ index: 0, delta, finish_reason: candidate.finishReason }], usage: tokens,
        }) })];
      },
      finish: () => [encodeSseFrame({ data: SSE_DONE })],
    };
  },
};
