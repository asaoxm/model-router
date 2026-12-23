import type { Clock } from "../core/clock";
import { messagesTokenBound } from "./token-bound";
import { GatewayError } from "../core/errors";
import { costPico, picoPerTokenFromPerMTok } from "../core/money";
import { hashString } from "../core/rng";
import type { RoutingDeps } from "../gateway/catalog-api";
import { executePlan, type FetchLike } from "../router/executor";
import { planRoute, type RouteAttempt } from "../router/plan";
import type { CatalogIndex } from "../catalog/index";
import type { RouteRequest } from "../router/stages";
import type { Candidate } from "./core/schemas";
import type { BenchExecutor, ExecResult } from "./engine/engine";

/** Catalog ids of models served by the local Ollama provider. */
const LOCAL_MODEL_PREFIX = "ollama/";

/**
 * The benchmark engine's execution port, implemented over the same plan/execute
 * path as `POST /api/v1/chat/completions`. No HTTP self-call: a benchmark item
 * gets the real router, retry table, adapters and pricing without looping back
 * through the Worker.
 *
 * Fair comparisons pin the provider and disable model fallbacks. A model
 * candidate without a provider cannot be pinned, so it fails with a clear
 * message instead of silently comparing different serving stacks.
 */

export interface GatewayBenchExecutorDeps {
  routing: RoutingDeps;
  clock: Clock;
  keyFor(providerId: string): string | null;
  fetchImpl?: FetchLike;
  attemptTimeoutMs?: number;
  totalDeadlineMs?: number;
}

export function createGatewayBenchExecutor(deps: GatewayBenchExecutorDeps): BenchExecutor {
  return {
    reservesSpend: true,
    async execute(input): Promise<ExecResult> {
      const started = deps.clock.now();
      const catalog = deps.routing.catalog;
      if (!catalog) {
        return failed("not_configured", "The catalog is not loaded yet. Run `npm run catalog:sync`.", false, started, deps.clock.now());
      }
      if (input.pinProvider && !input.providerId) {
        return failed(
          "invalid_request_error",
          "Pinned model comparisons need a provider. Choose one when creating the benchmark.",
          false,
          started,
          deps.clock.now(),
        );
      }

      const model = modelFor(input.candidate);
      const promptBound = Math.min(input.promptTokenBound ?? Number.POSITIVE_INFINITY, messagesTokenBound(input.messages));
      const provider = input.pinProvider && input.providerId
        ? { only: [input.providerId], allow_fallbacks: false }
        : undefined;
      const request: RouteRequest = {
        model,
        messages: input.messages.map((message) => ({ role: message.role, content: message.content })),
        max_tokens: input.maxTokens,
        ...(provider ? { provider } : {}),
      };

      try {
        const plan = planRoute(request, {
          catalog,
          policy: {
            ...deps.routing.policy,
            defaults: { ...deps.routing.policy.defaults, maxAttempts: Math.min(4, deps.routing.policy.defaults.maxAttempts) },
          },
          configuredProviders: deps.routing.configuredProviders,
          ...(deps.routing.localProvidersDown ? { localProvidersDown: deps.routing.localProvidersDown } : {}),
          ...(deps.routing.research ? { research: deps.routing.research } : {}),
          ...(deps.routing.ranker ? { ranker: deps.routing.ranker } : {}),
          ...(deps.routing.value ? { value: deps.routing.value } : {}),
          seed: Number.parseInt(hashString(`${input.benchItemId}:${model}`), 16) || 1,
          now: deps.clock.now(),
        });

        const outcome = await executePlan(
          {
            plan,
            body: {
              model,
              messages: input.messages.map((message) => ({ role: message.role, content: message.content })),
              max_tokens: input.maxTokens,
              temperature: input.temperature,
              // Only local models get this: not every cloud provider accepts effort "none".
              ...(input.disableLocalThinking && model.startsWith(LOCAL_MODEL_PREFIX) ? { reasoning: { effort: "none" } } : {}),
            },
            stream: false,
          },
          {
            fetch: deps.fetchImpl ?? fetch,
            clock: deps.clock,
            catalog,
            keyFor: deps.keyFor,
            ...(input.reserveSpend ? {
              reserveAttempt: async (attempt) => {
                const provider = catalog.getProvider(attempt.providerId);
                const local = provider?.kind === "local";
                if (!local && (!attempt.contextLength || (!attempt.pricing.promptPico && !attempt.pricing.completionPico &&
                    !attempt.pricing.requestPico && !attempt.modelId.endsWith(":free")))) {
                  throw new GatewayError("not_configured", "This endpoint has no billable price or context bound.", 503);
                }
                const long = longContextPricing(catalog, attempt);
                // The messages go upstream unchanged, so their byte bound caps the prompt;
                // the window still caps it for very long prompts.
                const maximum = costPico({
                  promptTokens: Math.min(attempt.contextLength, promptBound),
                  completionTokens: input.maxTokens,
                }, long && long.threshold < attempt.contextLength ? {
                  ...attempt.pricing,
                  promptPico: Math.max(attempt.pricing.promptPico, long.pricing.promptPico),
                  completionPico: Math.max(attempt.pricing.completionPico, long.pricing.completionPico),
                } : attempt.pricing);
                const settle = await input.reserveSpend!(maximum);
                if (!settle) throw new GatewayError("budget_exhausted", "The remaining budget cannot cover this attempt.", 402);
                return async (usage) => {
                  if (!usage.estimated) await settle(costPico(usage, long && usage.promptTokens > long.threshold ? long.pricing : attempt.pricing));
                };
              },
            } : {}),
            ...(deps.attemptTimeoutMs ? { attemptTimeoutMs: deps.attemptTimeoutMs } : {}),
            ...(deps.totalDeadlineMs ? { totalDeadlineMs: deps.totalDeadlineMs } : {}),
          },
        );

        if (outcome.kind !== "json") {
          return failed("internal_error", "The benchmark executor received a streaming response.", false, started, deps.clock.now());
        }

        const choice = firstChoice(outcome.body);
        const served = outcome.served;
        const long = longContextPricing(catalog, served);
        return {
          output: messageText(choice),
          finishReason: finishReason(choice),
          servedModel: served.modelId,
          endpointId: served.endpointId,
          providerServed: served.providerId,
          ttfbMs: outcome.attempts.find((attempt) => attempt.outcome === "success")?.latencyMs ?? 0,
          totalMs: deps.clock.now() - started,
          tokensIn: outcome.usage.promptTokens,
          tokensOut: outcome.usage.completionTokens,
          costPico: costPico(outcome.usage, long && outcome.usage.promptTokens > long.threshold ? long.pricing : served.pricing),
        };
      } catch (error) {
        return errorResult(error, started, deps.clock.now());
      }
    },
  };
}

function longContextPricing(catalog: CatalogIndex, attempt: RouteAttempt) {
  const research = catalog.getModel(attempt.modelId)?.research;
  if (!research?.id.startsWith(`${attempt.providerId}/`)) return null;
  const { long_context_threshold_tokens: threshold, long_context_input_price: input, long_context_output_price: output } = research.facts;
  if (typeof threshold !== "number" || typeof input !== "number" || typeof output !== "number") return null;
  return {
    threshold,
    pricing: { ...attempt.pricing, promptPico: picoPerTokenFromPerMTok(input), completionPico: picoPerTokenFromPerMTok(output) },
  };
}

function modelFor(candidate: Candidate): string {
  return candidate.kind === "router" ? candidate.routerId : candidate.modelId;
}

function firstChoice(body: Record<string, unknown>): Record<string, unknown> {
  const choices = Array.isArray(body.choices) ? body.choices : [];
  const first = choices[0];
  return first && typeof first === "object" ? (first as Record<string, unknown>) : {};
}

function messageText(choice: Record<string, unknown>): string {
  const message = choice.message && typeof choice.message === "object" ? (choice.message as Record<string, unknown>) : {};
  if (typeof message.content === "string") return message.content;
  if (!Array.isArray(message.content)) return "";
  return message.content
    .map((part) => {
      const record = part && typeof part === "object" ? (part as Record<string, unknown>) : null;
      return record?.type === "text" && typeof record.text === "string" ? record.text : "";
    })
    .join("");
}

function finishReason(choice: Record<string, unknown>): string {
  return typeof choice.finish_reason === "string" ? choice.finish_reason : "stop";
}

function errorResult(error: unknown, started: number, now: number): ExecResult {
  const gateway = error instanceof GatewayError ? error : null;
  const message = gateway?.message ?? (error instanceof Error ? error.message : "The benchmark request failed.");
  const code = gateway?.code ?? "internal_error";
  // A benchmark item may be requeued only for failures a retry could fix. A
  // bad request or a missing key will fail the same way every time.
  const retryable = gateway ? gateway.status === 408 || gateway.status === 429 || gateway.status >= 500 : false;
  const retryAfterMs = gateway && "retryAfterMs" in gateway ? Number((gateway as GatewayError & { retryAfterMs?: unknown }).retryAfterMs) : 0;
  return failed(code, message, retryable, started, now, Number.isFinite(retryAfterMs) ? retryAfterMs : 0);
}

function failed(
  code: string,
  message: string,
  retryable: boolean,
  started: number,
  now: number,
  retryAfterMs = 0,
): ExecResult {
  return {
    output: "",
    finishReason: "error",
    servedModel: "",
    ttfbMs: now - started,
    totalMs: now - started,
    tokensIn: 0,
    tokensOut: 0,
    costPico: 0,
    error: {
      code,
      message,
      retryable,
      ...(retryAfterMs > 0 ? { retryAfterMs } : {}),
    },
  };
}
