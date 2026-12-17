import { describe, expect, it } from "vitest";
import {
  MODEL_FEATURE_NAMES, REQUEST_FEATURE_NAMES, TOWER_FEATURE_VERSION,
  profileTowerModel, profileTowerRequest, type TowerEndpointMetadata, type TowerModelMetadata,
} from "./features";

describe("RouterLM tower feature contract", () => {
  it("keeps both ends of multilingual text within Unicode budgets and exposes omission separately", () => {
    const budgets = { headCodePoints: 2, tailCodePoints: 2 };
    const long = profileTowerRequest({ messages: [{ role: "user", content: "Ā😀middle🔥文" }] }, budgets);
    expect(long.version).toBe(TOWER_FEATURE_VERSION);
    expect([long.headText, long.tailText]).toEqual(["Ā😀", "🔥文"]);
    expect(long.features).toHaveLength(REQUEST_FEATURE_NAMES.length);
    expect(long.features[REQUEST_FEATURE_NAMES.indexOf("textTruncated")]).toBe(1);

    const short = profileTowerRequest({ messages: [{ role: "user", content: "Ā😀文" }] }, budgets);
    expect([short.headText, short.tailText]).toEqual(["Ā😀", "文"]);
    expect(short.features[REQUEST_FEATURE_NAMES.indexOf("textTruncated")]).toBe(0);
    expect(() => profileTowerRequest({ messages: [] }, { headCodePoints: 0, tailCodePoints: 0 })).toThrow(RangeError);
    expect(() => profileTowerRequest({ messages: [] }, { headCodePoints: Infinity, tailCodePoints: 1 })).toThrow(RangeError);
  });

  it("reads declared multimodal, tool, and response format metadata without adding attachment content to the text windows", () => {
    const profile = profileTowerRequest({
      messages: [{
        role: "user",
        content: [
          { type: "input_text", text: "Describe the attachments." },
          { type: "input_file", file_data: "data:image/png;base64,payload" },
          { type: "file", file: { filename: "sample.pdf", file_data: "pdf payload" } },
          { type: "input_audio", input_audio: { data: "audio payload" } },
          { type: "video_url", video_url: { url: "https://example.com/video.mp4" } },
          { type: { toString: null } },
          null,
        ],
      }],
      tools: [{ type: "function" }],
      response_format: { type: "json_schema", json_schema: { schema: { type: "object" } } },
      max_tokens: 1,
      max_completion_tokens: 1_000_000,
    });
    const value = (feature: (typeof REQUEST_FEATURE_NAMES)[number]) => profile.features[REQUEST_FEATURE_NAMES.indexOf(feature)];
    for (const flag of ["hasImage", "hasPdf", "hasAudio", "hasVideo", "hasTools", "jsonSchema", "hasOutputLimit", "outputTokensLog"] as const) {
      expect(value(flag)).toBe(1);
    }
    expect(value("jsonObject")).toBe(0);
    expect(value("structuredTextRequest")).toBe(0);
    expect(profile.headText + profile.tailText).toBe("Describe the attachments.");
    expect(profile.features.every((entry) => Number.isFinite(entry) && entry >= 0 && entry <= 1)).toBe(true);
  });

  it("separates plain-text formatting intent and media mentions from declared request metadata", () => {
    const profile = profileTowerRequest({
      messages: [{ role: "user", content: "Look at ![example](https://example.com/a.jpg) and return valid JSON." }],
    });
    expect(profile.features[REQUEST_FEATURE_NAMES.indexOf("structuredTextRequest")]).toBe(1);
    for (const flag of ["hasImage", "jsonObject", "jsonSchema", "hasOutputLimit"] as const) {
      expect(profile.features[REQUEST_FEATURE_NAMES.indexOf(flag)]).toBe(0);
    }
  });

  it("keeps catalog feature vectors stable across price, latency, tier, and identity changes", () => {
    const model = {
      id: "vendor/current",
      sizeClass: "medium",
      contextLength: 0,
      modalities: { input: ["text", "image"], output: ["text"] },
    } satisfies TowerModelMetadata & { id: string; sizeClass: string };
    const offer = {
      providerId: "provider/a",
      status: "active",
      contextLength: 32_768,
      maxCompletionTokens: 4_096,
      supportedParameters: ["tools", "response_format"],
      pricing: { promptPico: 1_000 },
      latencyMs: 100,
    } satisfies TowerEndpointMetadata & { providerId: string; pricing: { promptPico: number }; latencyMs: number };
    const deprecated = { status: "deprecated", contextLength: 1_000_000, supportedParameters: ["reasoning"] } as const;
    const changedModel = { ...model, id: "vendor/replacement", sizeClass: "frontier" };
    const changedOffer = { ...offer, providerId: "provider/b", pricing: { promptPico: 1_000_000 }, latencyMs: 1_000 };
    const result = profileTowerModel(model, [offer, deprecated]);
    expect(profileTowerModel(changedModel, [deprecated, changedOffer])).toEqual(result);
    expect(result).toHaveLength(MODEL_FEATURE_NAMES.length);
    expect(result[MODEL_FEATURE_NAMES.indexOf("inputImage")]).toBe(1);
    expect(result[MODEL_FEATURE_NAMES.indexOf("contextKnown")]).toBe(1);
    expect(result[MODEL_FEATURE_NAMES.indexOf("outputLimitKnown")]).toBe(1);
    expect(result[MODEL_FEATURE_NAMES.indexOf("tools")]).toBe(1);
    expect(result[MODEL_FEATURE_NAMES.indexOf("reasoning")]).toBe(0);
    expect(profileTowerModel(model, [deprecated])[MODEL_FEATURE_NAMES.indexOf("contextKnown")]).toBe(0);

    const knownClosed = profileTowerModel({ ...model, openWeights: false });
    expect(result[MODEL_FEATURE_NAMES.indexOf("openWeightsKnown")]).toBe(0);
    expect(knownClosed[MODEL_FEATURE_NAMES.indexOf("openWeightsKnown")]).toBe(1);
    expect(knownClosed[MODEL_FEATURE_NAMES.indexOf("openWeights")]).toBe(0);
  });
});
