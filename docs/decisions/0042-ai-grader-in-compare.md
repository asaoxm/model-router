# 0042: AI grader in Compare top 3

Status: accepted (2026-12-20). Phase E of [the router roadmap](../router-roadmap.md).

## Context

Compare top 3 asks the user to pick the best answer. Picks are good labels,
but many users would like a second opinion first. Benchmarks already have an
AI grader (0028). The Playground had none.

## Decision

`POST /admin/api/playground/grade {prompt, answers[2..4]}` returns
`{winnerId | null, rationale, graderModel, costUsd, budgetUsd}`.

- **The grader is never a candidate.** It is the first model a
  `router/large` plan, and then a `router/smart` plan, would use that is none
  of the compared models. When no such model is ready, the API answers 409
  with a sentence saying so.
- **Position bias is controlled.** The grader sees the answers twice, in
  opposite orders, at temperature 0. It names a winner only when both orders
  agree. Otherwise the result is "No clear best", with a template reason.
- **Money.** Each grading has a hard cap of $0.02, enforced through the same
  spend reservation as prompt tests. The reported cost is the sum of both
  calls. Answers are cut to 6,000 characters each before grading.
- **Prompt content.** The prompt and answers are sent only to the grader. The
  gateway does not log them, as for any Playground call.
- **Labels.** The grader only suggests. A preference label is saved only when
  the user picks, including when they choose "Use this pick". So routing
  learns from the user's choices, never from the grader's alone.

## UX

When Compare shows two or more finished answers, a text button "Ask an AI
grader" appears under the turn. The result is one sentence, for example "AI
grader suggests max: It is complete. · graded by big/judge · $0.0000",
followed by a "Use this pick" text button. There is no setting.
