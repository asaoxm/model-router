import { describe, expect, it } from "vitest";
import { keepsContent, lastUserText, replyText } from "./request-content";

describe("request log content", () => {
  it("keeps the last user message, text parts only, clipped", () => {
    expect(lastUserText([{ role: "user", content: "first" }, { role: "assistant", content: "x" }, { role: "user", content: "last" }])).toBe("last");
    expect(lastUserText([{ role: "user", content: [{ type: "text", text: "a" }, { type: "image_url", image_url: { url: "data:" } }, { type: "text", text: "b" }] }])).toBe("a\nb");
    expect(lastUserText([{ role: "system", content: "only system" }])).toBeNull();
    expect(lastUserText([{ role: "user", content: "x".repeat(9_000) }])?.length).toBe(8_001);
  });

  it("reads the reply text of a non-streamed completion", () => {
    expect(replyText({ choices: [{ message: { content: "Paris" } }] })).toBe("Paris");
    expect(replyText({ choices: [{ message: { content: null, tool_calls: [] } }] })).toBeNull();
    expect(replyText(null)).toBeNull();
  });

  it("needs LOG_PROMPTS, the store-prompts setting and the request log", () => {
    expect(keepsContent(true, { storePrompts: true, keepRequestLog: true })).toBe(true);
    expect(keepsContent(false, { storePrompts: true, keepRequestLog: true })).toBe(false);
    expect(keepsContent(true, { storePrompts: false, keepRequestLog: true })).toBe(false);
    expect(keepsContent(true, { storePrompts: true, keepRequestLog: false })).toBe(false);
  });
});
