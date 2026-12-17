# 0016 — Pairwise judge run mode and the claims view

Date: 2026-11-27
Status: accepted

## Context

`docs/benchmark-implementation-plan.md` left two items open: a head-to-head run
type that grades two answers with an AI grader, and the "Do the claims hold?"
view over `catalog/research/models.jsonl`. The pairwise helpers
(`buildPairwiseMessages`, `pairwiseOutcome`) and the single-answer judge existed.
The console also still drove runs through `/step` even when a queue consumer
owned them.

## Decisions

1. **Pairwise is a run mode, judged at finalization** (`server/bench/pairwise.ts`,
   `server/bench/engine/engine.ts`).
   - `RunConfig.mode` is `score` (default) or `pairwise`. A pairwise run must
     have exactly two candidates and a judge; both are refused at the schema
     boundary otherwise.
   - At `finalize`, each task both candidates completed is sent to the grader
     twice — answers in both presentation orders — and the verdicts are
     averaged (`createPairwiseJudge`). A split decision is a tie, so position
     bias cannot pick the winner.
   - The verdict is cached in `summary.pairwise` (wins, losses, ties, errors,
     exact McNemar p) and the grader's cost is added to the run's spend. Reads
     never call a model.
   - Judging is chunked and resumable: each finalize call grades at most 20
     tasks, stores every verdict in `bench_judgments`, and leaves the run
     finalizing when more work remains. The queue sends the next message, the
     local driver drains the chunks, and the console keeps calling `/finalize`.
     See decision 0017.

2. **No overclaiming.** The console shows "Clear difference" only when the
   exact p-value is under 0.05; otherwise it says there is no clear difference.
   Wording is template text, never model output.

3. **Wizard support.** The candidates step has a "Grade answers head to head"
   switch, enabled only with exactly two candidates, plus the grader model id.
   The grader uses the correctness rubric at temperature 0 and cannot also be a
   candidate unless self-grading is allowed.

4. **Claims view** (`server/gateway/claims-api.ts`, `src/features/benchmarks/claims-view.tsx`).
   - `GET /admin/api/bench/claims?category=` reads the research index, maps its
     evidence codes (A=3..D=0) and joins completed local benchmark runs by model
     id to an average score.
   - The route returns evidence counts, how many claims are supported by
     measured evidence, and a template note. On a runtime without the research
     index it returns 503 instead of an empty table. The Worker loads the index
     from the copy bundled at build time (decision 0017), so the view works
     when deployed as well as locally.
   - The page at `/dashboard/benchmarks/claims`, linked from the benchmarks
     list, shows Model, Claimed, Evidence, Measured here and Runs, and states
     that C/D are labelled priors. It never claims A-level evidence the artifact
     does not have.

5. **Queue-driven progress** (`server/gateway/bench-api.ts`, run page).
   - `GET /runs/:id` now reports `driver: "queue" | "client"`.
   - When the driver is the queue, the run page polls only: it skips both the
     1.2 s `/step` loop and its own finalize call, and shows a "Queue-driven"
     badge. The consumer is the single driver, so items and finalization cannot
     race.

## Consequences

- Pairwise verdicts are a per-task judgment, not a per-repeat one; only the
  first repeat is judged.
- A failed grader on one task is counted (`errors`) and excluded rather than
  scored as a tie.
- Pairwise judging is charged against the budget that is left after the run
  stops; once that is used up the remaining tasks are counted as `skipped` and
  shown as not judged, instead of spending past the hard cap.
- The claims view is honest about coverage: most models have prior-only
  evidence, and the page says so.

## Verification

- `server/bench/pairwise.test.ts`: pairing/tally/error handling, config refusal,
  budget stop, and a full run through `finalize` (spend 4 items x 10 + 2
  verdicts x 7 = 54).
- `server/bench/engine/estimate.test.ts`: a head-to-head estimate prices both
  grader calls per task; a non-judge score run prices none.
- `server/bench/judge.test.ts`: both orders are asked, position bias averages
  to a tie, consistent winners survive the swap.
- `server/gateway/claims-api.test.ts`: evidence labels, local-score join,
  unknown category, missing index.
- Playwright: `/dashboard/benchmarks/claims` captured at 390/720/1280 light and
  dark, zero serious axe violations; run page screenshot shows the head-to-head
  card.
- `npm run typecheck`, `npm run lint`, `npm test` (427), `npm run build` pass.
