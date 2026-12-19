/**
 * What the request log keeps of a chat when prompt logging is on (decision
 * 0035): the last user message and, for a reply that was not streamed, its
 * text. Streams stay pass-through, so their replies are never kept.
 */
const MAX_CHARS = 8_000;

const clip = (text: string) => (text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}…` : text);

function textOf(content: unknown): string | null {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return null;
  const parts = content.flatMap((part) =>
    part && typeof part === "object" && (part as { type?: unknown }).type === "text" && typeof (part as { text?: unknown }).text === "string"
      ? [(part as { text: string }).text]
      : [],
  );
  return parts.length ? parts.join("\n") : null;
}

export function lastUserText(messages: ReadonlyArray<{ role: string; content: unknown }>): string | null {
  const message = [...messages].reverse().find((entry) => entry.role === "user");
  const text = message ? textOf(message.content) : null;
  return text?.trim() ? clip(text) : null;
}

export function replyText(body: unknown): string | null {
  const content = (body as { choices?: Array<{ message?: { content?: unknown } }> } | null)?.choices?.[0]?.message?.content;
  const text = textOf(content);
  return text?.trim() ? clip(text) : null;
}

/** Both switches: the operator's LOG_PROMPTS and the console's "store prompts" setting. */
export function keepsContent(logPrompts: boolean, settings: { storePrompts: boolean; keepRequestLog: boolean }): boolean {
  return logPrompts && settings.storePrompts && settings.keepRequestLog;
}
