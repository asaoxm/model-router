import { API_BASE, USE_MOCKS } from "./client";
import type { ChatMessage } from "./schemas";

export interface StreamChatOptions {
  model: string;
  messages: ChatMessage[];
  systemPrompt?: string;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  onToken: (token: string) => void;
}

export interface StreamChatResult {
  generationId: string | null;
  model: string | null;
  text: string;
}

/**
 * Reads an SSE chat completion without pulling in an SDK. The generation id is
 * returned in a header so the UI can fetch the routing trace afterwards.
 */
export async function streamChat({
  model,
  messages,
  systemPrompt,
  temperature,
  maxTokens,
  signal,
  onToken,
}: StreamChatOptions): Promise<StreamChatResult> {
  const aliases: Record<string, string> = {
    auto: "router/rules", cheapest: "router/cheapest", fastest: "router/fastest", "router/small": "router/tiny",
  };
  const routeId = USE_MOCKS ? model : (aliases[model] ?? model);
  const payload = {
    model: routeId,
    stream: true,
    messages: [
      ...(systemPrompt?.trim() ? [{ role: "system" as const, content: systemPrompt.trim() }] : []),
      ...messages,
    ],
    ...(temperature !== undefined && !(routeId === "router/smart" && temperature === 1) ? { temperature } : {}),
    ...(maxTokens !== undefined ? { max_tokens: maxTokens } : {}),
  };

  const response = await fetch(`${API_BASE}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify(payload),
    signal,
  });

  if (!response.ok || !response.body) {
    const body = await response.text().catch(() => "");
    let message = "";
    try {
      const parsed = JSON.parse(body) as { error?: { message?: unknown }; message?: unknown };
      message = typeof parsed.error?.message === "string" ? parsed.error.message : typeof parsed.message === "string" ? parsed.message : "";
    } catch {
      message = body.trim();
    }
    throw new Error(message || (response.status === 429 ? "The gateway is rate limiting. Try again." : "The gateway could not answer."));
  }

  const generationId = response.headers.get("x-generation-id");
  const resolved = response.headers.get("x-router-model");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let text = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const data = trimmed.slice(5).trim();
      if (data === "[DONE]") continue;
      try {
        const parsed = JSON.parse(data) as { choices?: Array<{ delta?: { content?: string } }> };
        const token = parsed.choices?.[0]?.delta?.content;
        if (token) {
          text += token;
          onToken(token);
        }
      } catch {
        // Ignore keep-alive frames.
      }
    }
  }

  return { generationId, model: resolved, text };
}
