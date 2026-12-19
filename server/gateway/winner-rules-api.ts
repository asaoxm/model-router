import { Hono } from "hono";
import { winnerRuleInputSchema } from "../../src/lib/api/schemas";
import type { BenchStore } from "../bench/core/storage";
import { applyWinnerRules, winnerEligibility, type WinnerRule } from "../bench/winner-rules";
import type { Clock } from "../core/clock";
import { GatewayError } from "../core/errors";
import type { RoutingDeps } from "./catalog-api";

type Store = Pick<BenchStore, "getRun" | "listRunItems" | "listTasks" | "saveWinnerRule" | "listWinnerRules" | "deleteWinnerRule">;

/** Puts the saved winner rules in front of the loaded policy. Safe to call again after every change. */
export async function refreshWinnerRules(store: Pick<BenchStore, "listWinnerRules">, routing: RoutingDeps): Promise<void> {
  routing.basePolicy ??= routing.policy;
  routing.policy = applyWinnerRules(routing.basePolicy, await store.listWinnerRules());
}

const TASK_WORDS = {
  code: "coding", math: "math", reasoning: "reasoning", knowledge: "knowledge questions", summarization: "summarization", general: "general requests",
} as const;

export function createWinnerRulesApi(deps: { store: Store; routing: RoutingDeps; clock: Clock }): Hono {
  const app = new Hono();

  const eligibility = async (runId: string, candidateKey: string) => {
    const run = await deps.store.getRun(runId);
    if (!run) throw GatewayError.notFound("No benchmark run with that id.");
    if (run.status !== "completed") throw GatewayError.badRequest("Only a finished benchmark run can choose a routing model.", "runId");
    const keys = run.config.candidates.map((candidate) => (candidate.kind === "model" ? `model:${candidate.modelId}` : `router:${candidate.routerId}`));
    if (!keys.includes(candidateKey)) throw GatewayError.badRequest("That model is not a candidate in this run.", "candidateKey");
    return {
      run,
      result: winnerEligibility({
        items: await deps.store.listRunItems(run.id), tasks: await deps.store.listTasks(run.suiteId),
        candidateKeys: keys, winnerKey: candidateKey, seed: run.config.sampleSeed,
      }),
    };
  };

  app.get("/admin/api/bench/runs/:id/winner", async (c) => {
    const candidate = c.req.query("candidate");
    if (!candidate) throw GatewayError.badRequest("Name the candidate.", "candidate");
    return c.json((await eligibility(c.req.param("id"), candidate)).result);
  });

  app.get("/admin/api/routing/winner-rules", async (c) => c.json({ rules: await deps.store.listWinnerRules() }));

  // The user's approval: the request is made only from an explicit "Route … to …" action, and is checked again here.
  app.post("/admin/api/routing/winner-rules", async (c) => {
    const parsed = winnerRuleInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw GatewayError.badRequest(issue?.message ?? "Invalid request.", issue?.path.join("."));
    }
    const { run, result } = await eligibility(parsed.data.runId, parsed.data.candidateKey);
    if (!result.eligible) throw GatewayError.badRequest(result.reason, "candidateKey");
    const modelId = parsed.data.candidateKey.replace(/^model:/, "");
    const rule: WinnerRule = {
      id: crypto.randomUUID(), createdAt: deps.clock.now(), runId: run.id, taskType: parsed.data.taskType, modelId,
      evidence: `Clearly better than ${result.comparisons.map((entry) => entry.other).join(", ")} on ${result.comparisons[0]?.tasks ?? 0} tasks in benchmark ${run.id}.`,
    };
    await deps.store.saveWinnerRule(rule);
    await refreshWinnerRules(deps.store, deps.routing);
    return c.json({ rule, summary: `Requests the router classifies as ${TASK_WORDS[rule.taskType]} now go to ${modelId} first.` }, 201);
  });

  app.delete("/admin/api/routing/winner-rules/:id", async (c) => {
    if (!(await deps.store.deleteWinnerRule(c.req.param("id")))) throw GatewayError.notFound("No routing rule with that id.");
    await refreshWinnerRules(deps.store, deps.routing);
    return c.json({ ok: true });
  });

  return app;
}
