import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { loadCatalogIndex } from "../catalog/load";
import { fixedClock } from "../core/clock";
import { defaultPolicy } from "../router/policy";
import { createValueRouter, parseValueArtifact } from "../router/value/rank";
import { buildPreferenceIndex, MIN_PREFERENCE_COMPARISONS, type PreferenceIndex, type PreferenceLabel } from "../labels/labels";
import { createCatalogApi } from "./catalog-api";
import { createChatApi } from "./chat";
import { MemoryAdminStore } from "./admin-store";
import { modelSchema, smartRoutingSchema } from "../../src/lib/api/schemas";

const catalog = loadCatalogIndex(
  readFileSync("catalog/snapshot.json", "utf8"),
  readFileSync("catalog/research/routing-catalog.json", "utf8"),
);
const value = createValueRouter(parseValueArtifact(readFileSync("catalog/research/router-value.v1.json", "utf8")));
const clock = fixedClock(Date.parse("2026-11-28T12:00:00Z"));

function api(configuredProviders: string[] = [], preferences?: PreferenceIndex) {
  return createCatalogApi({
    clock,
    routing: { catalog, configuredProviders: new Set(configuredProviders), policy: defaultPolicy(), value, ...(preferences ? { preferences } : {}) },
  });
}

async function recommend(body: unknown, configuredProviders: string[] = [], preferences?: PreferenceIndex) {
  const response = await api(configuredProviders, preferences).request("/admin/api/routing/recommend", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  expect(response.status).toBe(200);
  return smartRoutingSchema.parse(await response.json());
}

describe("researched static routing", () => {
  it.each(["hi", "How are you?"])("returns three distinct, explained suggestions for %s with no keys", async (prompt) => {
    const result = await recommend({ prompt });
    expect(result.assessment).toMatchObject({
      complexity: "simple", research: { recommended: false }, planning: { recommended: false },
    });
    expect(result.available).toEqual([]);
    expect(result.overall).toHaveLength(3);
    expect(new Set(result.overall.map((option) => option.modelId)).size).toBe(3);
    expect(result.overall.every((option) => !option.configured && option.reasoning.length > 0)).toBe(true);
    expect(await recommend({ prompt })).toEqual(result);
  });

  it("explains each suggestion with a predicted chance and cost", async () => {
    const result = await recommend({ prompt: "Write a Python function that merges overlapping intervals." }, ["openai"]);
    expect(result.available[0]?.reasoning[0]).toMatch(/^Predicted \d+% chance of a right answer, at about \$/);
  });

  it("prices a whole task when the tools belong to a coding agent", async () => {
    const ask = (name: string) => recommend({ prompt: "The parser crashes on empty input.", tools: [{ type: "function", function: { name } }] }, ["anthropic"]);
    expect((await ask("Bash")).available[0]?.reasoning[0]).toMatch(/finishing a typical coding-agent task, at about \$.* for the whole task\.$/);
    expect((await ask("get_weather")).available[0]?.reasoning[0]).toMatch(/chance of a right answer/);
  });

  it("prices a coding task as agent work unless the user says it is a chat", async () => {
    const prompt = "In our Next.js app the login page sometimes logs users out after refresh. Find out why and fix it, then add a test.";
    const guessed = await recommend({ prompt });
    expect(guessed.work).toEqual({ kind: "agent", guessed: true });
    expect(guessed.assessment.task).toBe("Coding");
    expect(guessed.picks[0]?.option?.estimatedCostUsd).toBeGreaterThan(0.1);
    const chat = await recommend({ prompt, work: "chat" });
    expect(chat.work).toEqual({ kind: "chat", guessed: false });
    expect(chat.picks[0]?.option?.estimatedCostUsd).toBeLessThan(0.1);
  });

  it("follows what the user can use in the picks only", async () => {
    const prompt = "Write a 300 word essay about the causes of the First World War.";
    const [all, claude] = [await recommend({ prompt }), await recommend({ prompt, access: ["claude"] })];
    expect(claude.overall).toEqual(all.overall);
    expect(claude.picks.slice(0, 2).every(({ option }) => option?.modelId.startsWith("anthropic/"))).toBe(true);
  });

  it("never believes a $0 price from a provider without a key", async () => {
    for (const prompt of ["Explain photosynthesis.", "Prove that there are infinitely many primes."]) {
      for (const option of (await recommend({ prompt })).overall) expect(option.estimatedCostUsd, option.modelId).not.toBe(0);
    }
  });

  it("recognizes real multimodal parts and separates native API options from executable routes", async () => {
    const result = await recommend({
      messages: [{ role: "user", content: [
        { type: "text", text: "Analyze this video and image. Verify the latest reports, compare the evidence, then return valid JSON." },
        { type: "video_url", video_url: { url: "https://example.com/example.mp4" } },
        { type: "image_url", image_url: { url: "https://example.com/screenshot.png" } },
      ] }],
      response_format: { type: "json_schema" },
      provider: { only: ["google"] },
    }, ["google"]);
    expect(result.assessment).toMatchObject({
      task: "Video understanding", complexity: "complex", structuredOutput: true, modalities: ["text", "video", "image"],
      research: { recommended: true }, planning: { recommended: true }, decomposition: { recommended: true },
    });
    expect(result.available).toEqual([]);
    expect(result.native).toHaveLength(3);
    expect(result.native.every((option) => option.surface === "native" && option.estimatedCostUsd === null)).toBe(true);
  });

  it("includes researched models in Models and withholds unknown prices", async () => {
    const service = api();
    const nova = await service.request("/admin/api/models/" + encodeURIComponent("openai/gpt-6.2-astra"));
    const gpt = modelSchema.parse(await nova.json());
    expect(gpt.research?.facts).toMatchObject({ max_output_tokens: 128_000, status: "active" });
    expect(gpt.publishedPrice).toEqual({ input: 8, output: 40 });
    expect(catalog.getEndpoints(gpt.id).find((endpoint) => endpoint.providerId === "openai")?.supportedParameters).not.toContain("tools");
    const noPrice = catalog.listModels().find((model) => model.research && model.research.facts.input_price === undefined && catalog.getEndpoints(model.id).length === 0);
    expect(noPrice).toBeDefined();
    const obscure = await service.request("/admin/api/models/" + encodeURIComponent(noPrice!.id));
    expect(modelSchema.parse(await obscure.json()).publishedPrice?.input).toBeNull();
  });

  it("uses eligible configured endpoints and cited evidence for complex coding", async () => {
    const result = await recommend({
      prompt: "Design, implement, and test a migration of this TypeScript codebase. Plan rollback and reason through edge cases.",
      provider: { only: ["openai"] },
    }, ["openai"]);
    expect(result.assessment.task).toBe("Coding");
    expect(result.available).toHaveLength(3);
    expect(result.available[0]?.evidence).toBe("benchmark");
    expect(result.available.every((option) => option.providerId === "openai" && option.configured)).toBe(true);
  });

  it("executes the recommendation against a configured provider and blocks native-only inputs", async () => {
    const prompt = "How are you?";
    const provider = { only: ["openai"] };
    const expected = (await recommend({ prompt, provider, max_tokens: 300 }, ["openai"])).available[0]!;
    const upstream = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body)).model).toBe(catalog.getEndpoints(expected.modelId)
        .find((endpoint) => endpoint.providerId === expected.providerId)?.upstreamModelId);
      return Response.json({ choices: [{ message: { role: "assistant", content: "Hello!" }, finish_reason: "stop" }] });
    });
    const app = createChatApi({
      routing: { catalog, configuredProviders: new Set(["openai"]), policy: defaultPolicy(), value },
      clock, admin: new MemoryAdminStore(clock), keyFor: () => "fake-test-key", fetchImpl: upstream,
    });
    const request = (content: unknown) => app.request("/api/v1/chat/completions", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "router/smart", messages: [{ role: "user", content }], provider, max_tokens: 300 }),
    });
    const success = await request(prompt);
    expect(success.status).toBe(200);
    expect(success.headers.get("x-router-model")).toBe(expected.modelId);
    expect(upstream).toHaveBeenCalledTimes(1);
    const incompatible = await request([{ type: "video_url", video_url: { url: "https://example.com/video.mp4" } }]);
    expect(incompatible.status).toBe(404);
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it("executes inline video and PDF through Gemini and returns OpenAI JSON and streaming output", async () => {
    const upstream = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(String(url)).toContain("/v1beta/models/gemini-4-");
      expect(new Headers(init?.headers).get("x-goog-api-key")).toBe("fake-test-key");
      const body = JSON.parse(String(init?.body));
      expect(body.contents[0].parts).toEqual([
        { text: "Describe the document and video." },
        { inlineData: { mimeType: "video/mp4", data: "dmlk" } },
        { inlineData: { mimeType: "application/pdf", data: "cGRm" } },
      ]);
      expect(body.generationConfig).toMatchObject({ responseMimeType: "application/json", responseJsonSchema: { type: "object" } });
      const native = { candidates: [{ content: { parts: [{ text: "{}" }] }, finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 2, thoughtsTokenCount: 1 } };
      return String(url).includes("streamGenerateContent")
        ? new Response(`data: ${JSON.stringify(native)}\n\n`, { headers: { "content-type": "text/event-stream" } })
        : Response.json(native);
    });
    const app = createChatApi({
      routing: { catalog, configuredProviders: new Set(["google"]), policy: defaultPolicy(), value },
      clock, admin: new MemoryAdminStore(clock), keyFor: () => "fake-test-key", fetchImpl: upstream,
    });
    const request = (stream: boolean) => app.request("/api/v1/chat/completions", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "google/gemini-4-neon", stream, max_tokens: 200,
        response_format: { type: "json_schema", json_schema: { schema: { type: "object" } } },
        messages: [{ role: "user", content: [
          { type: "text", text: "Describe the document and video." },
          { type: "video_url", video_url: { url: "data:video/mp4;base64,dmlk" } },
          { type: "file", file: { filename: "sample.pdf", file_data: "data:application/pdf;base64,cGRm" } },
        ] }],
      }),
    });
    const json = await request(false);
    expect(json.status).toBe(200);
    expect(await json.json()).toMatchObject({
      choices: [{ message: { content: "{}" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 7, completion_tokens: 3 },
    });
    const streamed = await request(true);
    expect(streamed.status).toBe(200);
    expect(await streamed.text()).toContain("data: [DONE]");
    expect(upstream).toHaveBeenCalledTimes(2);
  });

  it("lets consistent Compare top 3 picks lift a model, deterministically and only past the minimum", async () => {
    const prompt = "Design, implement, and test a migration of this TypeScript codebase. Plan rollback and reason through edge cases.";
    const baseline = await recommend({ prompt });
    const [first, second, third] = baseline.overall.map((option) => option.modelId);
    expect(third).toBeDefined();
    const picks = (count: number): PreferenceLabel[] => Array.from({ length: count }, (_, index) => ({
      id: String(index), createdAt: index, promptHash: "h", task: baseline.assessment.task, prompt: null,
      candidates: [first!, second!, third!].map((modelId) => ({ modelId, providerId: null })),
      winnerModelId: third!,
    }));

    const few = await recommend({ prompt }, [], buildPreferenceIndex(picks(MIN_PREFERENCE_COMPARISONS - 1)));
    expect(few.overall).toEqual(baseline.overall);

    const preferences = buildPreferenceIndex(picks(8));
    const lifted = await recommend({ prompt }, [], preferences);
    expect(lifted.overall[0]).toMatchObject({ modelId: third, evidence: "user" });
    expect(lifted.overall[0]!.reasoning[0]).toMatch(/You picked this model in 8 of 8 side-by-side comparisons/);
    expect(await recommend({ prompt }, [], preferences)).toEqual(lifted);

    // Picks for another task change nothing here.
    const elsewhere = buildPreferenceIndex(picks(8).map((label) => ({ ...label, task: "Unrelated task" })));
    expect((await recommend({ prompt }, [], elsewhere)).overall).toEqual(baseline.overall);
  });
});
