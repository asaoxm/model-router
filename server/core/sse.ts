/**
 * Server-sent events, at the byte level.
 *
 * The streaming path must not buffer a whole response and must not JSON.parse
 * every chunk, so this module only scans for `data:` lines. Adapters that must
 * translate (Anthropic) use `sseFrames` on decoded text; pass-through providers
 * never call it.
 */

export interface SseFrame {
  event: string | null;
  data: string;
  id: string | null;
}

/** A comment line (`: keepalive`) or a blank line carries no payload. */
export function isSseComment(line: string): boolean {
  return line.trimStart().startsWith(":");
}

/**
 * Incremental scanner for "has the upstream sent any real data yet?".
 *
 * Comment-only keepalives do not count: a provider that sends `: ping` and then
 * dies before producing content has not committed the response, so the
 * executor may still fail over.
 */
export class SseScanner {
  private decoder = new TextDecoder();
  private pending = "";
  private seen = false;

  push(chunk: Uint8Array): boolean {
    if (this.seen) return true;
    this.pending += this.decoder.decode(chunk, { stream: true });
    this.scan();
    // Keep only an unterminated tail so the buffer cannot grow with the stream.
    if (!this.seen) {
      const lastBreak = this.pending.lastIndexOf("\n");
      this.pending = lastBreak === -1 ? this.pending : this.pending.slice(lastBreak + 1);
    }
    return this.seen;
  }

  get hasPayload(): boolean {
    return this.seen;
  }

  private scan(): void {
    for (const line of this.pending.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || isSseComment(trimmed)) continue;
      if (!trimmed.startsWith("data:")) continue;
      if (trimmed.slice("data:".length).trim()) {
        this.seen = true;
        this.pending = "";
        return;
      }
    }
  }
}

/** Parse a complete SSE document. Used by adapters, fixtures and tests only. */
export function* sseFrames(text: string): Generator<SseFrame> {
  let event: string | null = null;
  let id: string | null = null;
  const data: string[] = [];

  for (const rawLine of text.split(/\r?\n/)) {
    if (rawLine === "") {
      if (data.length > 0) {
        yield { event, data: data.join("\n"), id };
      }
      event = null;
      id = null;
      data.length = 0;
      continue;
    }
    if (isSseComment(rawLine)) continue;

    const colon = rawLine.indexOf(":");
    const field = colon === -1 ? rawLine : rawLine.slice(0, colon);
    const value = colon === -1 ? "" : rawLine.slice(colon + 1).replace(/^ /, "");
    if (field === "event") event = value;
    else if (field === "id") id = value;
    else if (field === "data") data.push(value);
  }

  if (data.length > 0) yield { event, data: data.join("\n"), id };
}

export function encodeSseFrame(frame: { event?: string | null; data: string }): string {
  const lines: string[] = [];
  if (frame.event) lines.push(`event: ${frame.event}`);
  // Multi-line data must be split; a raw newline would end the frame early.
  for (const line of frame.data.split("\n")) lines.push(`data: ${line}`);
  return `${lines.join("\n")}\n\n`;
}

export const SSE_DONE = "[DONE]";
