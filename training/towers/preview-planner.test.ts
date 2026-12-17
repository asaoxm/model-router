import { describe, expect, it, vi } from "vitest";
import { LOCAL_PREVIEW_MODEL, planWithLocalLlm, type LocalPlannerInput } from "./preview-planner";

const assessment = {
  task: "Evaluate a multi-stage migration",
  complexity: "very-complex",
  research: { recommended: true, reason: "The compatibility facts depend on current source material." },
  planning: { recommended: true, reason: "Coordinate dependencies and rollout checkpoints." },
  decomposition: { recommended: true, reason: "Breaking the work into reviewable stages reduces rework.",
    steps: ["Verify current dependencies", "Design and validate the migration"] },
} as const;
const input: LocalPlannerInput = {
  prompt: "Compare the current compatibility guides, design a migration, and return the findings as JSON.",
  assessment: { ...assessment, modalities: ["text", "pdf"], structuredOutput: true },
  candidates: [
    { id: "catalog/first", tier: "frontier", reasoning: "Supports tools and structured output" },
    { id: "catalog/second", tier: "large" },
    { id: "catalog/third" },
    { id: "catalog/fourth" },
  ],
};
const ranking = [
  { id: "catalog/second", reason: "Strong fit for dependency analysis." },
  { id: "catalog/first", reason: "Adequate evidence for structured synthesis." },
  { id: "catalog/fourth", reason: "A remaining eligible option." },
];

function response(analysis: unknown) {
  return Response.json({ done: true, done_reason: "stop", model: LOCAL_PREVIEW_MODEL, message: { content: JSON.stringify(analysis) } });
}

describe("local learned routing planner", () => {
  it("uses bounded loopback input and accepts only a structured shortlist ranking", async () => {
    const send = vi.fn<typeof fetch>(async () => response({ assessment, ranking }));
    expect(await planWithLocalLlm(input, { fetch: send })).toEqual({
      source: "ollama", model: LOCAL_PREVIEW_MODEL, assessment, ranking,
    });
    const [target, init] = send.mock.calls[0]!;
    expect(target).toBe("http://127.0.0.1:11434/api/chat");
    expect(init?.redirect).toBe("error");
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({
      stream: false, think: false, options: { temperature: 0 },
      format: { properties: { ranking: { items: { properties: {
        id: { enum: input.candidates.map(({ id }) => id) },
      } } } } },
    });
    const message = JSON.parse(body.messages[1].content);
    expect(message).toMatchObject({
      requestExcerpt: input.prompt, taskHints: { modalities: ["text", "pdf"], structuredOutput: true },
      rankingSize: 3, eligibleModels: input.candidates,
    });
  });

  it("rejects a fabricated ID, duplicates, and incomplete reasoning output", async () => {
    const send = vi.fn<typeof fetch>()
      .mockImplementationOnce(async () => response({ assessment, ranking: [{ ...ranking[0], id: "invented/provider" }, ...ranking.slice(1)] }))
      .mockImplementationOnce(async () => response({ assessment, ranking: [...ranking.slice(0, 2), ranking[0]] }))
      .mockImplementationOnce(async () => response({ assessment, ranking: ranking.slice(0, 2) }));
    for (let index = 0; index < 3; index++) {
      expect(await planWithLocalLlm(input, { fetch: send })).toMatchObject({ source: "unavailable", reason: expect.any(String) });
    }
  });

  it("handles no eligible candidates and redacts attachment links, encoded data, and keys", async () => {
    const send = vi.fn<typeof fetch>(async () => response({ assessment, ranking: [] }));
    const prompt = [
      "Review the source documents", "https://attachments.example.com/paper.pdf?access=abc",
      "data:application/pdf;base64,c29tZSBieXRlcw==", "A".repeat(300), "sk-proj-example1234567890abcDEF",
      "ordinary text ".repeat(220), "and return two findings.",
    ].join("\n");
    expect(await planWithLocalLlm({ ...input, prompt, candidates: [] }, { fetch: send })).toMatchObject({
      source: "ollama", ranking: [],
    });
    const message = JSON.parse(JSON.parse(String(send.mock.calls[0]?.[1]?.body)).messages[1].content);
    expect(message.requestExcerpt.length).toBeLessThanOrEqual(2_400);
    expect(message.requestExcerpt).toContain("[excerpt omitted]");
    expect(message.requestExcerpt).toContain("and return two findings.");
    expect(message.requestExcerpt).not.toMatch(/attachments\.example|c29tZSBieXRlcw|sk-proj-|A{40}/);
  });

  it("reports transport failures without returning exception content", async () => {
    const send = vi.fn<typeof fetch>().mockRejectedValue(new Error("private response body"));
    expect(await planWithLocalLlm(input, { fetch: send })).toEqual({
      source: "unavailable", model: LOCAL_PREVIEW_MODEL, reason: "The loopback Ollama service is unavailable.",
    });
  });
});
