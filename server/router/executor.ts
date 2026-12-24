import { GatewayError } from "../core/errors";
import { encodeSseFrame, SSE_DONE, SseScanner, sseFrames, type SseFrame } from "../core/sse";
import type { Clock } from "../core/clock";
import type { CatalogIndex } from "../catalog/index";
import { pickAdapter, type Adapter, type AdapterContext } from "../adapters";
import { FORWARDED_HEADERS } from "../adapters/types";
import { geminiMediaAdapter } from "../adapters/gemini-media";
import type { RouteAttempt, RoutingPlan } from "./plan";
import { updateEndpointStat, type EndpointStatsStore } from "./stats";

/**
 * The only effectful router stage. It turns a plan into real upstream calls,
 * applies the retry table, and hands the first successful response back to the
 * gateway. Streaming may fail over only before the first real `data:` payload.
 */

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ExecuteDeps {
  fetch: FetchLike;
  clock: Clock;
  catalog: CatalogIndex;
  keyFor(providerId: string): string | null;
  stats?: EndpointStatsStore;
  attemptTimeoutMs?: number;
  totalDeadlineMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Called immediately before a potentially billable, non-streaming attempt. */
  reserveAttempt?: (attempt: RouteAttempt) => Promise<(usage: TokenUsage) => Promise<void>>;
}

export interface ExecuteInput {
  plan: RoutingPlan;
  /** Validated caller body. The adapter replaces `model` with the upstream id. */
  body: Record<string, unknown>;
  stream: boolean;
  /** Lower-cased inbound headers; only the allowlist is forwarded. */
  headers?: Record<string, string>;
}

export interface AttemptEvent {
  providerId: string;
  modelId: string;
  endpointId: string;
  outcome: "success" | "error" | "timeout" | "skipped";
  at: number;
  latencyMs: number;
  status: number | null;
  reason: string | null;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  estimated?: boolean;
}

export type ExecuteOutcome =
  | {
      kind: "json";
      body: Record<string, unknown>;
      served: RouteAttempt;
      attempts: AttemptEvent[];
      usage: TokenUsage;
    }
  | {
      kind: "stream";
      stream: ReadableStream<Uint8Array>;
      served: RouteAttempt;
      attempts: AttemptEvent[];
      usage: TokenUsage;
    };

const DEFAULT_ATTEMPT_TIMEOUT_MS = 30_000;
const DEFAULT_TOTAL_DEADLINE_MS = 90_000;

type StatusAction = "retry" | "provider_skip" | "client_error";

export function classifyStatus(status: number): StatusAction {
  if (status === 401 || status === 402 || status === 403) return "provider_skip";
  if (status === 404 || status === 408 || status === 429 || status >= 500) return "retry";
  if (status >= 400 && status < 500) return "client_error";
  return "retry";
}

export async function executePlan(input: ExecuteInput, deps: ExecuteDeps): Promise<ExecuteOutcome> {
  const attempts: AttemptEvent[] = [];
  const skippedProviders = new Set<string>();
  const started = deps.clock.now();
  const totalDeadlineMs = deps.totalDeadlineMs ?? DEFAULT_TOTAL_DEADLINE_MS;
  const attemptTimeoutMs = deps.attemptTimeoutMs ?? DEFAULT_ATTEMPT_TIMEOUT_MS;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const forwarded = forwardedHeaders(input.headers ?? {});

  for (const [index, attempt] of input.plan.attempts.entries()) {
    const provider = deps.catalog.getProvider(attempt.providerId);
    if (!provider || skippedProviders.has(provider.id)) {
      attempts.push(event(attempt, "skipped", deps.clock.now(), null, null, "provider_unavailable"));
      continue;
    }

    const elapsed = deps.clock.now() - started;
    const remaining = totalDeadlineMs - elapsed;
    if (remaining <= 0) {
      throw new GatewayError("timeout", "The routing deadline was exceeded before an upstream answered.", 504);
    }

    const adapter = attempt.nativeGeminiMedia ? geminiMediaAdapter : pickAdapter(provider);
    const apiKey = provider.auth.scheme === "none" ? null : deps.keyFor(provider.id);
    if (provider.auth.scheme !== "none" && !apiKey) {
      attempts.push(event(attempt, "skipped", deps.clock.now(), null, null, "missing_credentials"));
      continue;
    }

    const responseId = `gen-${attempt.endpointId.replace(/[^a-z0-9]+/gi, "-")}-${deps.clock.now().toString(36)}`;
    const context: AdapterContext = { model: attempt.modelId, responseId, created: Math.floor(deps.clock.now() / 1_000) };
    const request = adapter.buildRequest({
      provider,
      upstreamModelId: attempt.upstreamModelId,
      body: input.body,
      apiKey,
      stream: input.stream,
      forwarded,
    });

    // The per-attempt limit exists to leave time for a fallback. An unstreamed answer arrives all at once,
    // so the last attempt may use what is left of the deadline to finish it.
    const last = index === input.plan.attempts.length - 1;
    const limitMs = last && !input.stream && deps.attemptTimeoutMs === undefined ? remaining : Math.min(attemptTimeoutMs, remaining);
    const settleAttempt = await deps.reserveAttempt?.(attempt);
    const attemptStarted = deps.clock.now();
    let response: Response;
    try {
      response = await fetchWithTimeout(deps.fetch, request.url, {
        method: "POST",
        headers: request.headers,
        body: request.body,
      }, limitMs);
    } catch (error) {
      const timeout = isTimeout(error);
      attempts.push(
        event(attempt, timeout ? "timeout" : "error", deps.clock.now(), null, null, timeout ? "attempt_timeout" : "network_error"),
      );
      recordStat(deps, attempt, { ttfbMs: deps.clock.now() - attemptStarted, tokensPerSec: 0, error: true }, deps.clock.now());
      continue;
    }

    const ttfbMs = deps.clock.now() - attemptStarted;

    if (!response.ok) {
      const detail = await safeText(response);
      const action = classifyStatus(response.status);
      attempts.push(
        event(attempt, "error", deps.clock.now(), response.status, null, `upstream_${response.status}`),
      );
      recordStat(deps, attempt, { ttfbMs, tokensPerSec: 0, error: true }, deps.clock.now());

      if (action === "provider_skip") {
        skippedProviders.add(provider.id);
        continue;
      }
      if (action === "retry") {
        const retryAfter = retryAfterMs(response.headers.get("retry-after"));
        if (response.status === 429 && retryAfter > 0 && retryAfter < remaining) await sleep(retryAfter);
        continue;
      }
      throw mapClientError(response.status, detail);
    }

    if (input.stream) {
      const streamed = await openStream(response, attempt, adapter, context, deps, ttfbMs, Math.min(attemptTimeoutMs, remaining));
      if (!streamed) {
        attempts.push(event(attempt, "error", deps.clock.now(), response.status, null, "no_payload"));
        recordStat(deps, attempt, { ttfbMs, tokensPerSec: 0, error: true }, deps.clock.now());
        continue;
      }
      attempts.push(event(attempt, "success", deps.clock.now(), response.status, ttfbMs, null));
      recordStat(deps, attempt, { ttfbMs, tokensPerSec: 0, error: false }, deps.clock.now());
      return {
        kind: "stream",
        stream: streamed,
        served: attempt,
        attempts,
        // Completion usage arrives in a final SSE chunk, after the response is
        // already being forwarded. We record the prompt-side estimate and never
        // claim an exact completion count we did not measure.
        usage: { promptTokens: estimatePrompt(input.body), completionTokens: 0 },
      };
    }

    const json = (await response.json().catch(() => null)) as unknown;
    if (json && typeof json === "object" && "error" in (json as Record<string, unknown>)) {
      attempts.push(event(attempt, "error", deps.clock.now(), response.status, null, "upstream_error_body"));
      recordStat(deps, attempt, { ttfbMs, tokensPerSec: 0, error: true }, deps.clock.now());
      continue;
    }
    const translated = adapter.translateResponse(json, context);
    const usage = usageFrom(translated, input.body);
    await settleAttempt?.(usage);
    attempts.push(event(attempt, "success", deps.clock.now(), response.status, ttfbMs, null));
    recordStat(
      deps,
      attempt,
      {
        ttfbMs,
        tokensPerSec: usage.completionTokens / Math.max(0.001, (deps.clock.now() - attemptStarted) / 1_000),
        error: false,
      },
      deps.clock.now(),
    );
    return { kind: "json", body: translated, served: attempt, attempts, usage };
  }

  const summary = attempts
    .map((entry) => `${entry.providerId}:${entry.endpointId} ${entry.status ?? entry.reason ?? "failed"}`)
    .join(", ");
  // The attempts ride on the error so the gateway can log the failure (decision 0038).
  throw Object.assign(
    new GatewayError(
      "upstream_error",
      attempts.length === 0
        ? "No endpoint in the routing plan had credentials available."
        : `Every upstream attempt failed (${summary}).`,
      502,
    ),
    { attempts },
  );
}

function forwardedHeaders(headers: Record<string, string>): Record<string, string> {
  const output: Record<string, string> = {};
  for (const name of FORWARDED_HEADERS) {
    const value = headers[name];
    if (value) output[name] = value;
  }
  return output;
}

async function fetchWithTimeout(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
}

function retryAfterMs(value: string | null): number {
  if (!value) return 0;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, Math.min(5_000, seconds * 1_000));
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, Math.min(5_000, date - Date.now())) : 0;
}

async function safeText(response: Response): Promise<string> {
  try {
    return (await response.text()).slice(0, 500);
  } catch {
    return "";
  }
}

function mapClientError(status: number, detail: string): GatewayError {
  if (status === 413) {
    return new GatewayError("context_length_exceeded", detail || "The request is too large for the selected endpoint.", 400);
  }
  return new GatewayError("invalid_request_error", detail || `Upstream rejected the request with ${status}.`, 400);
}

function usageFrom(body: Record<string, unknown>, requestBody: Record<string, unknown>): TokenUsage {
  const usage = body.usage && typeof body.usage === "object" ? (body.usage as Record<string, unknown>) : {};
  const prompt = number(usage.prompt_tokens);
  const completion = number(usage.completion_tokens);
  if (Number.isSafeInteger(usage.prompt_tokens) && Number.isSafeInteger(usage.completion_tokens)) {
    return { promptTokens: prompt, completionTokens: completion };
  }
  // Providers that omit usage still get a labelled estimate rather than a fake
  // exact count. The caller can see what was measured because execution logs
  // the raw upstream response separately.
  return { promptTokens: estimatePrompt(requestBody), completionTokens: estimateCompletion(body), estimated: true };
}

function estimatePrompt(body: Record<string, unknown>): number {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const text = messages
    .map((message) => {
      const record = message && typeof message === "object" ? (message as Record<string, unknown>) : {};
      return typeof record.content === "string" ? record.content : "";
    })
    .join("\n");
  return Math.max(0, Math.ceil(text.length / 4));
}

function estimateCompletion(body: Record<string, unknown>): number {
  const choices = Array.isArray(body.choices) ? body.choices : [];
  let chars = 0;
  for (const choice of choices) {
    const message = choice && typeof choice === "object" ? (choice as Record<string, unknown>).message : null;
    const content = message && typeof message === "object" ? (message as Record<string, unknown>).content : null;
    if (typeof content === "string") chars += content.length;
  }
  return Math.max(0, Math.ceil(chars / 4));
}

function number(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

function event(
  attempt: RouteAttempt,
  outcome: AttemptEvent["outcome"],
  at: number,
  status: number | null,
  latencyMs: number | null,
  reason: string | null,
): AttemptEvent {
  return {
    providerId: attempt.providerId,
    modelId: attempt.modelId,
    endpointId: attempt.endpointId,
    outcome,
    at,
    latencyMs: latencyMs ?? 0,
    status,
    reason,
  };
}

function recordStat(deps: ExecuteDeps, attempt: RouteAttempt, sample: { ttfbMs: number; tokensPerSec: number; error: boolean }, now: number): void {
  if (!deps.stats) return;
  void deps.stats
    .get(attempt.endpointId)
    .then((previous) => deps.stats!.set(updateEndpointStat(previous, attempt.endpointId, sample, now)))
    .catch(() => {});
}

async function openStream(
  response: Response,
  attempt: RouteAttempt,
  adapter: Adapter,
  context: AdapterContext,
  deps: ExecuteDeps,
  ttfbMs: number,
  readTimeoutMs: number,
): Promise<ReadableStream<Uint8Array> | null> {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const buffered: Uint8Array[] = [];
  const scanner = new SseScanner();
  let committed = false;

  try {
    while (!committed) {
      const { done, value } = await readWithTimeout(reader, readTimeoutMs);
      if (done) break;
      buffered.push(value);
      if (scanner.push(value)) committed = true;
    }
  } catch {
    await reader.cancel().catch(() => {});
    return null;
  }

  if (!committed) {
    await reader.cancel().catch(() => {});
    return null;
  }

  const translator = adapter.createStreamTranslator?.(context);
  const encoder = new TextEncoder();

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (text: string) => {
        if (text) controller.enqueue(encoder.encode(text));
      };
      const parser = translator ? new IncrementalSse() : null;
      try {
        if (translator && parser) {
          for (const chunk of buffered) for (const frame of parser.push(chunk)) for (const text of translator.push(frame)) emit(text);
        } else {
          for (const chunk of buffered) controller.enqueue(chunk);
        }

        while (true) {
          const { done, value } = await readWithTimeout(reader, readTimeoutMs);
          if (done) break;
          if (translator && parser) {
            for (const frame of parser.push(value)) for (const text of translator.push(frame)) emit(text);
          } else {
            controller.enqueue(value);
          }
        }

        if (translator && parser) {
          for (const frame of parser.finish()) for (const text of translator.push(frame)) emit(text);
          for (const text of translator.finish()) emit(text);
        }
        controller.close();
        recordStat(
          deps,
          attempt,
          {
            ttfbMs,
            tokensPerSec: 0,
            error: false,
          },
          deps.clock.now(),
        );
      } catch {
        // The status line is already sent, so the failure becomes an in-stream
        // error chunk rather than a retry.
        await reader.cancel().catch(() => {});
        emit(errorChunk(context, "The upstream stream ended unexpectedly."));
        emit(encodeSseFrame({ data: SSE_DONE }));
        controller.close();
        recordStat(deps, attempt, { ttfbMs, tokensPerSec: 0, error: true }, deps.clock.now());
      }
    },
    cancel() {
      void reader.cancel();
    },
  });
}

async function readWithTimeout<T>(
  reader: ReadableStreamDefaultReader<T>,
  timeoutMs: number,
): Promise<ReadableStreamReadResult<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("stream_timeout")), Math.max(1, timeoutMs));
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function errorChunk(context: AdapterContext, message: string): string {
  return encodeSseFrame({
    data: JSON.stringify({
      id: context.responseId,
      object: "chat.completion.chunk",
      created: context.created,
      model: context.model,
      choices: [{ index: 0, delta: {}, finish_reason: "error" }],
      error: { message, type: "upstream_error" },
    }),
  });
}

/** Incremental SSE frame parser used only when an adapter translates. */
class IncrementalSse {
  private pending = "";
  private decoder = new TextDecoder();

  push(chunk: Uint8Array): SseFrame[] {
    this.pending += this.decoder.decode(chunk, { stream: true });
    return this.drain(false);
  }

  finish(): SseFrame[] {
    this.pending += this.decoder.decode();
    return this.drain(true);
  }

  private drain(flush: boolean): SseFrame[] {
    const frames: SseFrame[] = [];
    let boundary = this.findBoundary();
    while (boundary !== -1) {
      const block = this.pending.slice(0, boundary);
      this.pending = this.pending.slice(boundary + (this.pending.startsWith("\r\n\r\n", boundary) ? 4 : 2));
      frames.push(...sseFrames(`${block}\n\n`));
      boundary = this.findBoundary();
    }
    if (flush && this.pending.trim()) {
      frames.push(...sseFrames(`${this.pending}\n\n`));
      this.pending = "";
    }
    return frames;
  }

  private findBoundary(): number {
    const lf = this.pending.indexOf("\n\n");
    const crlf = this.pending.indexOf("\r\n\r\n");
    if (lf === -1) return crlf;
    if (crlf === -1) return lf;
    return Math.min(lf, crlf);
  }
}
