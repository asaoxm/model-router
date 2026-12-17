/** Generous allowance for chat-template tokens around one message. */
const FRAMING_BOUND = 64;

/**
 * A hard upper bound on the prompt tokens of one message. Byte-level BPE and
 * byte-fallback tokenizers never emit more tokens than the text has UTF-8
 * bytes, so a spend hold can use this instead of the whole context window.
 */
export function promptTokenBound(text: string): number {
  return new TextEncoder().encode(text).length + FRAMING_BOUND;
}

/** The bound for a whole request: the sum over its messages, sent upstream unchanged. */
export function messagesTokenBound(messages: ReadonlyArray<{ content: string }>): number {
  return messages.reduce((sum, message) => sum + promptTokenBound(message.content), 0);
}
