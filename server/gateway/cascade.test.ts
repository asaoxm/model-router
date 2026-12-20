import { describe, expect, it } from "vitest";
import { CatalogIndex } from "../catalog/index";
import { snapshotSchema, type CatalogEndpoint, type CatalogModel, type Provider } from "../catalog/schema";
import { fixedClock } from "../core/clock";
import { defaultPolicy } from "../router/policy";
import { MemoryAdminStore } from "./admin-store";
import { createChatApi } from "./chat";

const fetchedAt = "2026-10-31T00:00:00.000Z";

const provider = (id: string): Provider => ({
  id, name: id, kind: "openai-compatible", baseUrl: `https://${id}.example/v1`,
  auth: { scheme: "bearer", envVar: `${id.toUpperCase()}_API_KEY` },
  dataPolicy: { trainsOnData: false, retention: "none", zdr: true }, quirks: {},
});
const model = (id: string, sizeClass: CatalogModel["sizeClass"]): CatalogModel => ({
  id, name: id, author: "acme", modalities: { input: ["text"], output: ["text"] }, contextLength: 128_000, sizeClass, aliases: [],
});
const endpoint = (modelId: string, providerId: string, pico: number): CatalogEndpoint => ({
  id: `${providerId}/${modelId}`, modelId, providerId, upstreamModelId: modelId, pricing: { promptPico: pico, completionPico: pico },
  contextLength: 128_000, supportedParameters: ["temperature", "response_format"], status: "active", source: { name: "fixture", fetchedAt, confidence: "high" },
});

const catalog = CatalogIndex.fromSnapshot(snapshotSchema.parse({
  version: "fixture-cascade", generatedAt: 0,
  source: { name: "fixture", url: "https://models.dev/api.json", license: "MIT", attribution: "test" },
  counts: { providers: 2, models: 2, endpoints: 2 },
  providers: [provider("small"), provider("big")],
  models: [model("acme/mini", "small"), model("acme/max", "large")],
  endpoints: [endpoint("acme/mini", "small", 1_000), endpoint("acme/max", "big", 9_000)],
}));

const answer = (content: string) => new Response(JSON.stringify({
  choices: [{ finish_reason: "stop", message: { role: "assistant", content } }], usage: { prompt_tokens: 10, completion_tokens: 10 },
}), { headers: { "content-type": "application/json" } });

function gateway(replies: Record<string, string | null>) {
  const calls: string[] = [];
  const admin = new MemoryAdminStore(fixedClock(1_000));
  const app = createChatApi({
    routing: { catalog, policy: defaultPolicy(), configuredProviders: new Set(["small", "big"]) },
    clock: fixedClock(1_000), admin, keyFor: () => "test-key",
    fetchImpl: async (url: string) => {
      const host = new URL(url).hostname.split(".")[0]!;
      calls.push(host);
      const reply = replies[host];
      return reply === null ? new Response("down", { status: 503 }) : answer(reply ?? "");
    },
  });
  const send = (content: string, extra: Record<string, unknown> = {}) => app.request("/api/v1/chat/completions", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "router/cascade", messages: [{ role: "user", content }], ...extra }),
  });
  return { send, calls, admin };
}

describe("router/cascade", () => {
  it("keeps a small model's answer that passes the check", async () => {
    const { send, calls, admin } = gateway({ small: "Paris.", big: "Paris, France." });
    const response = await send("What is the capital of France?");
    expect(response.headers.get("x-router-cascade")).toBe("passed");
    expect(response.headers.get("x-router-model")).toBe("acme/mini");
    expect(calls).toEqual(["small"]);
    const [log] = (await admin.listRequests({ cursor: null, limit: 1 })).items;
    expect(log!.trace!.signals).toContain("The answer passed the quality check.");
  });

  it("asks a large model once when the answer fails, and pays for both", async () => {
    const { send, calls, admin } = gateway({ small: "{not json", big: "{\"city\":\"Paris\"}" });
    const response = await send("What is the capital of France? Return JSON.", { response_format: { type: "json_object" } });
    expect(response.headers.get("x-router-cascade")).toBe("escalated; reason=invalid_json");
    expect(response.headers.get("x-router-model")).toBe("acme/max");
    expect(calls).toEqual(["small", "big"]);
    const [log] = (await admin.listRequests({ cursor: null, limit: 1 })).items;
    // 20 tokens at 1,000 pico plus 20 tokens at 9,000 pico.
    expect(log!.costUsd).toBeCloseTo(200_000 / 1e12, 15);
    expect(log!.attempts.map((attempt) => attempt.providerId)).toEqual(["small", "big"]);
  });

  it("returns the small answer when the large model fails", async () => {
    const { send, calls, admin } = gateway({ small: "", big: null });
    const response = await send("Say hi");
    expect(response.status).toBe(200);
    expect(response.headers.get("x-router-cascade")).toBe("escalation_failed; reason=empty");
    expect(response.headers.get("x-router-model")).toBe("acme/mini");
    // The large model's failure is logged for provider health.
    expect((await admin.listRequests({ cursor: null, limit: 5, status: "error" })).items[0]?.providerId).toBe("big");
    expect(calls).toEqual(["small", "big"]);
  });
});
