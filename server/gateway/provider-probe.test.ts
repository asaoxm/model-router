import { describe, expect, it, vi } from "vitest";
import type { Provider } from "../catalog/schema";
import { fixedClock } from "../core/clock";
import { providerTestSchema } from "../../src/lib/api/schemas";
import type { FetchLike } from "../router/executor";
import { probeProvider } from "./provider-probe";

const KEY = "test-secret-value";
const groq = {
  id: "groq", name: "Groq", kind: "openai-compatible", baseUrl: "https://api.groq.com/openai/v1",
  auth: { scheme: "bearer", envVar: "GROQ_API_KEY" }, dataPolicy: { trainsOnData: null, retention: "unknown" }, quirks: {},
} as Provider;

function probe(provider: Provider, reply: (headers: Headers) => number | Error, apiKey: string | null = KEY) {
  const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const status = reply(new Headers(init?.headers));
    if (status instanceof Error) throw status;
    return new Response(status === 204 ? null : `echo ${KEY}`, { status });
  });
  return { fetchImpl, result: probeProvider({ provider, apiKey, clock: fixedClock(0), fetchImpl: fetchImpl as FetchLike }) };
}

describe("provider connection test", () => {
  it("lists models with the key and confirms that the key matters", async () => {
    const { fetchImpl, result } = probe(groq, (headers) => headers.get("authorization") === `Bearer ${KEY}` ? 200 : 401);
    expect(providerTestSchema.parse(await result)).toMatchObject({ ok: true, message: "Groq accepted the key." });
    expect(String(fetchImpl.mock.calls[0]![0])).toBe("https://api.groq.com/openai/v1/models");
    expect(fetchImpl.mock.calls[0]![1]).toMatchObject({ redirect: "manual" });
    expect(fetchImpl.mock.calls.every(([, init]) => !init?.method && !init?.body)).toBe(true);
  });

  it("does not claim a key works when the list is public", async () => {
    expect((await probe(groq, () => 200).result).message).toContain("the key itself was not checked");
  });

  it.each([[401, "rejected the key"], [400, "may be wrong"], [429, "limiting requests"], [405, "no free way"], [302, "HTTP 302"], [503, "HTTP 503"]])("reports HTTP %i", async (status, text) => {
    const result = await probe(groq, () => status).result;
    expect(result.ok).toBe(false);
    expect(result.message).toContain(text);
    expect(result.message).not.toContain(KEY);
  });

  it("reports an unreachable or slow provider", async () => {
    expect((await probe(groq, () => new TypeError("fetch failed")).result).message).toBe("Could not reach Groq.");
    expect((await probe(groq, () => Object.assign(new Error("late"), { name: "TimeoutError" })).result).message).toBe("Groq did not answer in time.");
  });

  it("calls nobody without a key or a full address", async () => {
    const missing = probe(groq, () => 200, null);
    expect(await missing.result).toMatchObject({ ok: false, message: "No key is set. Add one to test this provider." });
    expect(missing.fetchImpl).not.toHaveBeenCalled();
    const partial = probe({ ...groq, baseUrl: "https://${HOST}/v1" }, () => 200);
    expect((await partial.result).ok).toBe(false);
    expect(partial.fetchImpl).not.toHaveBeenCalled();
  });

  it("uses each provider's own headers and address", async () => {
    const claude = probe({ ...groq, name: "Anthropic", kind: "anthropic", baseUrl: "https://api.anthropic.com/v1", auth: { scheme: "x-api-key", envVar: "A" } },
      (headers) => headers.get("x-api-key") === KEY && headers.get("anthropic-version") ? 200 : 401);
    expect((await claude.result).message).toBe("Anthropic accepted the key.");
    const workers = probe({ ...groq, id: "cloudflare-workers-ai", baseUrl: "https://api.cloudflare.com/client/v4/accounts/a/ai/v1" }, (headers) => headers.has("authorization") ? 200 : 401);
    expect((await workers.result).ok).toBe(true);
    expect(String(workers.fetchImpl.mock.calls[0]![0])).toBe("https://api.cloudflare.com/client/v4/accounts/a/ai/models/search?per_page=1");
    const local = probe({ ...groq, name: "Ollama", kind: "local", baseUrl: "http://127.0.0.1:11434/v1", auth: { scheme: "none" } } as Provider, () => 200, null);
    expect(await local.result).toMatchObject({ ok: true, message: "Ollama answered." });
    expect(local.fetchImpl).toHaveBeenCalledTimes(1);
  });
});
