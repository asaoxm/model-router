# Prompt and model guide roadmap

Goal: help a user pick the right model and prompt for *their* tasks, and say
honestly how strong the evidence is. Our own evaluations show why this matters.
No router has beaten the best fixed model on public panels, but the oracle gap
is 17–22 points. The prompt rewrite changed no outcomes on prompts that were
already clear ([public development results](routerlm-public-development.md)).
So the product leans on measurement against the user's own work.

Each phase ships on its own, passes `pnpm verify`, and keeps routing a pure
function of (request, catalog snapshot, config, preference snapshot, seed).

| Phase | What ships | Where |
| --- | --- | --- |
| 0 | **Compare top 3** in Playground: the shortlist runs side by side with the provider pinned, and the user marks the best answer | `src/features/playground` |
| 1 | **Winner labels on the server.** A pick is stored durably: a prompt hash, the task class, the candidates and the winner. Prompt text is kept only when `LOG_PROMPTS=true` | `server/labels`, bench SQL migration `0003_labels`, `/admin/api/labels` |
| 2 | **Your picks shape recommendations.** A per-task preference index feeds Smart static ranking with a bounded, Wilson-lower-bound term once a model has at least 3 comparisons for that task | `server/router/smart.ts`, `RouteContext.preferences` |
| 3 | **Evidence labels everywhere.** Each recommendation says "Your picks", "Measured" or "Estimated", in Routing, the optimizer sheet and the Compare columns | `smartRoutingSchema.evidence`, `EvidenceBadge` |
| 4 | **Vague-prompt optimizer evaluation.** An authored set of underspecified drafts checks whether the editor asks a question when it should, and never invents facts. It runs offline against the basic editor and live against local Qwen | `fixtures/vague-prompts.jsonl`, `server/router/prompt-eval.ts`, `pnpm eval:optimizer` |
| 5 | **Test prompt variants on examples.** The user gives 1–10 examples with a pass check and up to 4 prompt variants. Each variant runs on one pinned model under a required USD limit. Results show pass rates with Wilson intervals; "clearly better" needs exact McNemar p < 0.05 | `/admin/api/prompts/test`, Playground side sheet |
| 6 | **Cascade measurement.** Replay a finished benchmark run: a cheap model answers first and escalates when its answer fails the task's format check. Report accuracy and cost against each fixed model. It reuses stored outputs, so it costs nothing | `server/bench/stats/cascade.ts`, `/admin/api/bench/runs/:id/cascade` |

Out of scope for now: training a learned router on labels (the release gate in
[0010](decisions/0010-router-prior-gate.md) still needs comparable outcomes at
scale), and cross-user label sharing.

## Status (2026-12-16)

All six phases are built and covered by tests. Notes on what each one does:

- **Phase 5.** A spend hold per call uses a proven prompt-token bound, not the
  full context window. The bound is UTF-8 bytes plus 64, and byte-level
  tokenizers never emit more tokens than bytes. Without it, a model with a 1M-token
  window would need a $10 limit for a 20-call test. Benchmarks use the same
  bound since 2026-12-17 ([0029](decisions/0029-benchmark-spend-hold-bound.md)). Empty answers cut off by the token limit are counted as failures
  and are explained in the summary. A thinking model can spend its whole budget
  before it answers. See [0025](decisions/0025-prompt-tests-and-cascade.md).
- **Phase 6.** The cheap answer is kept only when it passes a check that never
  looks at the answer key: it must be complete, non-empty, and in the task's
  format (a number, a single choice letter, or JSON that matches the schema).
  Free-text tasks can only escalate on errors, empty answers or cutoffs. When the
  cascade escalates, it pays for both calls. The card appears on a finished run
  with at least two models; routers are left out. The cheapest model, by cost
  per finished item, answers first. The model that passed the most of the rest
  is the fallback. `?cheap=&strong=` can override the pair.
