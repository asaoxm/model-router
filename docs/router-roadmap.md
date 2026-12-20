# Router roadmap: smarter, measurable, simple to use

Ideas collected from an external review of the project, filtered against what
already exists. Already built, so not repeated here:

- routing baselines and the learned-ranking path;
- the per-endpoint circuit breaker;
- the zero-retention privacy filter;
- request assessment: task type and simple/moderate/complex;
- benchmarks with statistics, Pareto analysis and a cheap-first replay;
- drift re-runs, the prompt optimizer and preference labels.

## UX rules for every phase

- Each new feature is one card, one setting or one preset, with a one-sentence
  explanation. Nothing new is on by default if it can change answers or cost.
- Hard limits (privacy, spending limits, context window, provider choice) are
  never bypassed by a smarter or learned path.
- Reports use templates and claim a difference only when the statistics
  support it.

## Phases

| Phase | What | Decision | Status |
|---|---|---|---|
| A | Durable request history (SQLite and D1) and provider health | 0038 | Done |
| B | Quality-checked escalation on live requests | 0039 | Done |
| C | Routing simulator on past requests | 0040 | Done |
| D | Access keys checked and durable, with privacy and routing rules | 0041 | Done |
| E | Best of 3 with an AI grader in the Playground | 0042 | Planned |

### A. Durable request history and provider health

The request log was memory-only and lost on restart. It moves into the
shared SQL store, so it is durable on SQLite and D1 and keeps the retention
setting. Each entry also keeps the routing features of the request: task type,
estimated prompt tokens, images, tools and JSON schema. It keeps no prompt
text unless prompt logging is on. From the log, each provider gets a health
summary (success rate, median latency, recent errors) and a plain label:
Healthy, Degraded or Failing.

### B. Quality-checked escalation on live requests

`router/cascade` answers with a cheap model first, then checks the answer
without an answer key:

- it is not empty;
- it was not cut off at the token limit;
- it is valid JSON when JSON was asked for;
- it is not a refusal.

When a check fails, it asks one stronger model, once. A complex request skips
the cheap step. Streaming requests are not checked, because streams stay
pass-through. The trace says which check failed.

### C. Routing simulator

The simulator replays the stored request features under each routing preset
(Cheapest, Fastest, Balanced, current policy). It shows estimated cost,
latency and model mix for each preset, with no model calls.

### D. Per-key rules

An access key can require zero-retention providers, local models only, or a
routing preset. These are hard constraints, applied before ranking.

### E. Best of 3 with an AI grader

Compare top 3 can let an AI grader pick the best answer, as well as the user.
The grader is never one of the three, and its cost is shown.
