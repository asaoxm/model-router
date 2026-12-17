# 0024 — Preference labels from Compare top 3

**Context.** Playground's Compare top 3 lets a user mark the best of 2–3
answers. Those picks are the only outcome data measured on the user's own tasks.

**Decision.**

- Labels live in the bench database (`0003_labels` migration), which is already
  durable on SQLite and D1. `BenchStore` gains `saveLabel`, `deleteLabel` and
  `listLabels`, so memory, SQL and the runtime's lazy facade implement them.
  This is a shared-interface change.
- A label stores its id (the Playground turn id, so a re-pick replaces it), the
  time, a SHA-256 of the prompt, the task class from `assessRequest`, the
  candidates `{modelId, providerId}` and the winner. Prompt text is stored only
  when `LOG_PROMPTS=true`. Answers are never stored.
- `RouteContext.preferences` is a snapshot: `task → modelId → {wins, comparisons}`.
  The runtime rebuilds it after each label write. Routing stays pure and deterministic
  for a given snapshot.
- Smart ranking adds `PREFERENCE_WEIGHT × (wilsonLower − chance rate)`, where the chance rate averages 1/2 or 1/3 over that model's comparisons, once a model has at
  least 3 comparisons for the task. The lower bound keeps a few lucky picks from
  dominating, and the weight (16) stays below the size-fit and cost terms' range.
  A model whose preference term is in effect reports `evidence: "user"`.

**Consequences.** Labels are per gateway install, not per user account. Deleting
the bench database removes them. The weight is a judgment call. It is not fitted
to data, and the UI says so.
