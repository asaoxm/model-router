import { ANTHROPIC_VERSION } from "../adapters/anthropic";
import { authHeaders, joinUrl } from "../adapters/types";
import { WORKERS_AI_PROVIDER } from "../catalog/workers-ai";
import type { Provider } from "../catalog/schema";
import type { Clock } from "../core/clock";
import type { FetchLike } from "../router/executor";
import type { ProviderTest } from "../../src/lib/api/schemas";

const TIMEOUT_MS = 10_000;

/** `keyRefused` is true only when the provider itself turned the key down. */
export type ProviderProbe = ProviderTest & { keyRefused: boolean };

/** Listing models costs nothing on any provider. Workers AI lists them outside its OpenAI-style path. */
export function listUrl(provider: Provider): string {
  return provider.id === WORKERS_AI_PROVIDER
    ? `${provider.baseUrl.replace(/\/v1\/?$/, "")}/models/search?per_page=1`
    : joinUrl(provider.baseUrl, "models");
}

/** The model ids a provider lists for this key, or null. Costs nothing, and the key goes nowhere else. */
export async function listProviderModels(provider: Provider, apiKey: string | null, fetchImpl: FetchLike = fetch): Promise<string[] | null> {
  if (provider.id === WORKERS_AI_PROVIDER || provider.baseUrl.includes("${") || (provider.auth.scheme !== "none" && !apiKey)) return null;
  const response = await fetchImpl(listUrl(provider), {
    headers: { accept: "application/json", ...(provider.kind === "anthropic" ? { "anthropic-version": ANTHROPIC_VERSION } : {}), ...authHeaders(provider, apiKey) },
    redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) { await response.body?.cancel().catch(() => undefined); return null; }
  const text = await response.text();
  if (text.length > 5_000_000) return null;
  const { data } = JSON.parse(text) as { data?: unknown };
  // Google lists `models/…`.
  return Array.isArray(data) ? data.flatMap((entry: { id?: unknown }) => typeof entry?.id === "string" && entry.id.length <= 200 ? [entry.id.replace(/^models\//, "")] : []) : null;
}

/**
 * Settings → Providers → Test connection. Asks for the provider's model list, which spends no
 * tokens. The URL comes from the catalog only, and neither the key nor the reply is repeated.
 */
export async function probeProvider(input: {
  provider: Provider;
  apiKey: string | null;
  clock: Clock;
  fetchImpl?: FetchLike;
}): Promise<ProviderProbe> {
  const { provider, apiKey, clock, fetchImpl = fetch } = input;
  const { name } = provider;
  const needsKey = provider.auth.scheme !== "none";
  if (needsKey && !apiKey) return { keyRefused: false, ok: false, latencyMs: 0, message: "No key is set. Add one to test this provider." };
  if (provider.baseUrl.includes("${")) return { keyRefused: false, ok: false, latencyMs: 0, message: `${name} needs an account address that is not set up here.` };

  const ask = async (key: string | null): Promise<number> => {
    const response = await fetchImpl(listUrl(provider), {
      headers: {
        accept: "application/json",
        ...(provider.kind === "anthropic" ? { "anthropic-version": ANTHROPIC_VERSION } : {}),
        ...authHeaders(provider, key),
      },
      // A redirect could carry the key to another host.
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await response.body?.cancel().catch(() => undefined);
    return response.status;
  };

  const started = clock.now();
  let status: number;
  try {
    status = await ask(apiKey);
  } catch (error) {
    const timedOut = (error as Error).name === "TimeoutError";
    return { keyRefused: false, ok: false, latencyMs: clock.now() - started, message: timedOut ? `${name} did not answer in time.` : `Could not reach ${name}.` };
  }
  const result = (ok: boolean, message: string, keyRefused = false): ProviderProbe => ({ ok, latencyMs, message, keyRefused });
  const latencyMs = clock.now() - started;

  if (status >= 200 && status < 300) {
    if (!needsKey) return result(true, `${name} answered.`);
    // Some providers list models for anyone, so an answer alone does not show the key is good.
    const open = await ask(null).then((code) => code >= 200 && code < 300, () => false);
    return open
      ? result(true, `${name} answered, but its model list is public, so the key itself was not checked.`)
      : result(true, `${name} accepted the key.`);
  }
  if (status === 401 || status === 403) return result(false, `${name} rejected the key (HTTP ${status}).`, true);
  if (status === 400) return result(false, `${name} refused the request (HTTP 400). The key may be wrong.`, true);
  if (status === 429) return result(false, `${name} is limiting requests right now (HTTP 429).`);
  if (status === 404 || status === 405) return result(false, `${name} answered, but has no free way to check the key (HTTP ${status}).`);
  return result(false, `${name} returned HTTP ${status}.`);
}
