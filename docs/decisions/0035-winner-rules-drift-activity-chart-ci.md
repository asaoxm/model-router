# 0035: Routing rules from winners, drift re-runs, examples from Activity, quality vs cost, prompt check in CI

Phase 5 of [optimizer-roadmap.md](../optimizer-roadmap.md). It applies the
rule in [local-only features](#local-only-features): a feature that needs a
long-lived process or local data may run on the local gateway only. On the
Worker such a route answers `503 not_configured` and says so, and a tunnel can
expose the local gateway when it is needed from elsewhere.

## Routing rules from benchmark winners

- `GET /admin/api/bench/runs/:id/winner?candidate=model:<id>` says whether a
  model may route a task type: the run is finished and the model is **clearly
  better than every other candidate**, with exact McNemar per pair on shared
  tasks, Holm-corrected across the pairs, and a higher score in every pair.
  Routers and one-candidate runs never qualify. The reason comes from a
  template.
- `POST /admin/api/routing/winner-rules {runId, candidateKey, taskType}` is
  the user's approval, made only from the **Route … to …** button on the run
  page. The server checks the evidence again and refuses otherwise.
  `GET` lists the rules and `DELETE /:id` removes one.
- The rules are kept in `routing_winner_rules` (migration `0005`, SQLite, D1
  and memory). `applyWinnerRules` puts the newest rule per task type in front
  of the loaded policy's rules. The loaded policy is kept as
  `routing.basePolicy`, so a change rebuilds from it and never stacks. Rules
  apply at startup, after the policy file loads, and after every change. The
  task types are the classifier's: code, math, reasoning, knowledge,
  summarization and general.
- This works on Workers too: it uses only the bench store.

## Drift re-runs (local only)

- A schedule re-runs a finished benchmark every 6 hours to 30 days, each with
  its own hard cap (`budgetUsd`), with the same config otherwise.
  `drift_schedules` and `drift_runs` are in migration `0006`.
- Re-runs are **probes**: they need `PROBE_ENABLED=true` and
  `PROBE_DAILY_BUDGET_USD`. The caps of re-runs started in the last 24 hours
  never exceed the daily budget, so the daily budget is a hard bound. A due
  re-run that does not fit waits. Unless `PROBE_INCLUDE_PAID=true`, every
  candidate must be a model with a known price of zero. A router or an
  unpriced model counts as paid.
- `createDriftRunner` ticks every 5 minutes on the local gateway, starts the
  due schedules oldest first, steps each run to the end and finalizes it.
  After a restart it resumes a re-run that was left active. A schedule does
  not start again while its last re-run is unfinished. If a schedule's source
  run was deleted, it waits a full interval.
- `GET /admin/api/bench/drift` returns the state, each schedule, and the
  newest finished re-run compared with the finished run before it. Each
  model is compared with itself on shared tasks, Holm across models, with a
  template summary ("Clearly worse than the run before: …").
- On the Worker, `GET` reports `available: false` with the reason, and
  `POST`/`DELETE` answer 503: a Worker has no long-lived process to tick.

## Examples from Activity

- The request log now keeps content when **both** of these are on:
  `LOG_PROMPTS=true` (operator) and the console's **store prompts** setting,
  with the request log on. It keeps the last user message (text parts only)
  and, for a reply that was not streamed, the reply text, each clipped to
  8,000 characters. Streams stay pass-through, so their replies are never
  kept. Before this change, content was never stored, whatever the settings
  said.
- **Improve prompt › Add from Activity** reads requests from the last 7 days
  only after the user opens it. It lists the successful ones that have both a
  prompt and a reply. The chosen ones become examples, and the reply becomes
  the expected answer, which the user is told to check. With none, it says
  how to turn logging on.

## Quality vs cost

The existing scatter on a benchmark run now:

- draws each score's likely range, from its bootstrap interval;
- outlines the models no other model beats on both score and cost
  (`paretoFront`), joined by a dashed line;
- lists them as "Worth considering".

The cost axis is still per 1,000 completed tasks.

## Prompt check in CI

- `prompt-checks/*.json` (`promptCheckSpecSchema`): a prompt, examples, a
  pass rule, a model, a hard cap, and `minPassRate`. An optional `baseline`
  holds the version this one replaces.
- `pnpm prompt:check` posts each check to a running gateway's
  `/admin/api/prompts/test` (`GATEWAY_URL`, with `ADMIN_TOKEN` as a bearer)
  and exits 1 when a check fails. A check fails when examples did not run,
  when the pass rate is below the floor, or when the prompt is clearly worse
  than its baseline.
- Without a baseline, the second version a test needs is the prompt again,
  marked as seen on every example, so it makes no calls.
- The repository's CI has no model, so the check is not in the default
  workflow. It runs where a gateway is reachable, for example a self-hosted
  runner next to the local gateway, or through a tunnel.

## Local-only features

The user chose this (2026-12): not every feature must run on Cloudflare.
Scheduled drift re-runs are the first local-only route, and the larger
prompt-test limits (0032) were already local only.

## Checked

Unit tests cover the winner eligibility and rule order, the API (approval,
refusal, removal, base policy kept), drift planning and the report, the
runner with the real engine (due, driven to completion, interval, daily
budget), and the drift API (Worker 503, probes off, free only, report,
delete). They also cover storage round trips on SQLite and memory, request
content, the Pareto front, "Add from Activity" in the console, and prompt
check evaluation.

Live, local, at $0:

- `pnpm prompt:check` passed on `ollama/qwen3.5-2b`: 6/6, clearly better
  than the baseline.
- The winner and drift routes worked on the dev gateway.
