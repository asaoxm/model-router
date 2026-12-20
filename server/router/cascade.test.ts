import { describe, expect, it } from "vitest";
import { CASCADE_CHEAP, CASCADE_STRONG, cascadeStart, checkAnswer } from "./cascade";

const reply = (content: unknown, extra: Record<string, unknown> = {}, finish = "stop") =>
  ({ choices: [{ finish_reason: finish, message: { role: "assistant", content, ...extra } }] });

describe("cascade start", () => {
  it("skips the small model for complex or image requests, and never checks a stream", () => {
    expect(cascadeStart({ complexity: "simple", hasImages: false, stream: false })).toMatchObject({ model: CASCADE_CHEAP, check: true });
    expect(cascadeStart({ complexity: "complex", hasImages: false, stream: false })).toMatchObject({ model: CASCADE_STRONG, check: false });
    expect(cascadeStart({ complexity: "simple", hasImages: true, stream: false })).toMatchObject({ model: CASCADE_STRONG, check: false });
    expect(cascadeStart({ complexity: "moderate", hasImages: false, stream: true })).toMatchObject({ model: CASCADE_CHEAP, check: false });
  });
});

describe("answer check", () => {
  it("passes a normal answer and a tool call", () => {
    expect(checkAnswer(reply("Paris."), { wantsJson: false })).toEqual({ ok: true });
    expect(checkAnswer(reply(null, { tool_calls: [{ id: "1" }] }), { wantsJson: false })).toEqual({ ok: true });
    expect(checkAnswer(reply("```json\n{\"a\":1}\n```"), { wantsJson: true })).toEqual({ ok: true });
  });

  it("fails only mechanical problems", () => {
    expect(checkAnswer(reply("  "), { wantsJson: false })).toMatchObject({ ok: false, reason: "empty" });
    expect(checkAnswer(reply("Once upon a", {}, "length"), { wantsJson: false })).toMatchObject({ ok: false, reason: "cut_off" });
    expect(checkAnswer(reply("{a: 1"), { wantsJson: true })).toMatchObject({ ok: false, reason: "invalid_json" });
    expect(checkAnswer(reply("I'm sorry, but I can't help with that."), { wantsJson: false })).toMatchObject({ ok: false, reason: "refusal" });
    expect(checkAnswer(reply("", { refusal: "No." }), { wantsJson: false })).toMatchObject({ ok: false, reason: "refusal" });
    // A long answer that opens politely is not a refusal.
    expect(checkAnswer(reply(`Sorry, I misread. ${"Here is the full answer. ".repeat(30)}`), { wantsJson: false })).toEqual({ ok: true });
  });
});
