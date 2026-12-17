# 0028: Task sets graded by an AI grader, in normal benchmark runs

## Context

Prompt tests can be checked by an AI grader (check `judge`) for free-text
answers that no rule can score. Such a test could not be saved as a task set:
the benchmark wizard only asked for a grader in head-to-head mode, and a normal
run without a grader fails every judge-scored task after paying for the answer.
The engine and estimate already supported judge-scored tasks in score mode.

## Decision

- Saving a graded prompt test keeps the check: every task gets
  `scorer: { kind: "judge", rubricId }` with the rubric the test used.
- `POST /admin/api/bench/runs` (and its dry run) refuses a task set with a
  judge-scored task unless the run names a grader:
  "This task set is graded by an AI grader. Choose a grader model."
  (field `judge.model`). This holds in every mode.
- The wizard loads the chosen task set's tasks. When any task is judge-scored it
  shows the grader field outside head-to-head mode too, and Continue stays off
  until a grader is named that is not a candidate. The grader uses each task's
  own rubric; the run-level rubric is still `correctness`.
- Grader calls are made with local thinking off, so a local grader returns a
  verdict instead of spending its token limit on thinking.

## Unchanged

- The grader may not be a candidate unless the run allows it.
- Grader cost is in the estimate and counts toward the hard spending limit.
- Scores from a grader are on the 1–5 scale mapped to 0–1, and a task passes at
  4 or more, as before.
