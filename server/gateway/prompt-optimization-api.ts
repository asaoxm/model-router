import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { promptOptimizationInputSchema, type PromptOptimizationInput, type SmartRoutingResult } from "../../src/lib/api/schemas";
import { GatewayError } from "../core/errors";
import { baselineRewrite, type PromptOptimizer } from "../router/prompt-optimize";

export function createPromptOptimizationApi(deps: {
  optimize?: PromptOptimizer;
  recommend: (input: PromptOptimizationInput) => Promise<SmartRoutingResult>;
}): Hono {
  const app = new Hono();
  app.post("/admin/api/routing/optimize", bodyLimit({
    maxSize: 128 * 1024,
    onError: () => { throw GatewayError.payloadTooLarge("The prompt preview request is too large."); },
  }), async (c) => {
    if (c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
      throw GatewayError.badRequest("Send the prompt preview as JSON.");
    }
    const result = promptOptimizationInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!result.success) {
      const issue = result.error.issues[0];
      throw GatewayError.badRequest(issue?.message ?? "Invalid prompt preview.", issue?.path.join("."));
    }
    const input = result.data;
    const original = await deps.recommend(input);
    const rewrite = deps.optimize
      ? await deps.optimize(input, c.req.raw.signal)
      : baselineRewrite(input, "This server uses basic edits. The Qwen optimizer runs in local mode.");
    const optimized = rewrite.optimizedPrompt === input.prompt
      ? original
      : await deps.recommend({
        ...input,
        prompt: rewrite.optimizedPrompt,
        structuredOutput: original.assessment.structuredOutput,
      });
    c.header("Cache-Control", "no-store");
    return c.json({ ...rewrite, original, optimized });
  });
  return app;
}
