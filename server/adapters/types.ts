import type { Provider } from "../catalog/schema";
import type { SseFrame } from "../core/sse";

/**
 * Provider adapters. Every adapter turns the caller's OpenAI-shaped body into
 * one upstream HTTP request and translates the upstream response back, so the
 * gateway only ever speaks OpenAI on its own wire.
 */

/** The only inbound headers ever forwarded upstream. */
export const FORWARDED_HEADERS = ["http-referer", "x-title"] as const;

export interface BuildRequestInput {
  provider: Provider;
  /** The provider's own model id, not our canonical id. */
  upstreamModelId: string;
  /** Validated OpenAI chat-completions body. Never mutated. */
  body: Record<string, unknown>;
  apiKey: string | null;
  stream: boolean;
  /** Allowlisted inbound headers, lower-cased keys. */
  forwarded: Record<string, string>;
}

export interface UpstreamRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
}

export interface AdapterContext {
  /** Canonical model id our caller asked for. */
  model: string;
  responseId: string;
  created: number;
}

/** Stateful SSE translation, one instance per upstream attempt. */
export interface StreamTranslator {
  /** OpenAI SSE frames (already encoded text) for one upstream frame. */
  push(frame: SseFrame): string[];
  /** Flush after the upstream stream ends. */
  finish(): string[];
}

export interface Adapter {
  /** Stable adapter id for the decision trace and logs. */
  readonly id: string;
  buildRequest(input: BuildRequestInput): UpstreamRequest;
  /** Non-streaming: upstream JSON to an OpenAI chat.completion object. */
  translateResponse(json: unknown, ctx: AdapterContext): Record<string, unknown>;
  /** Streaming: when absent the executor pipes the upstream bytes untouched. */
  createStreamTranslator?(ctx: AdapterContext): StreamTranslator;
}

export function authHeaders(provider: Provider, apiKey: string | null): Record<string, string> {
  if (provider.auth.scheme === "none" || !apiKey) return {};
  return provider.auth.scheme === "x-api-key"
    ? { "x-api-key": apiKey }
    : { authorization: `Bearer ${apiKey}` };
}

/** Join a base URL and a path without doubling or dropping the slash. */
export function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}
