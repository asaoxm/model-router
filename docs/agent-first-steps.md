# Do an agent's first steps show whether it will succeed?

Date: 2026-12-24. Step 3 of the plan to fine-tune a local model for routing. The
[training set](agent-runs-training-set.md) showed that issue text does not tell which model fits. This tests the next idea: let a
cheap model start, read its first steps, and hand over to a stronger model if it looks lost.

**Short answer: no.** The first steps say little, and handing over because of them gained nothing reliable. Reading the finished
attempt is better but still not good enough.

No paid model was called. The transcripts are published.

## The test

11,912 published attempts by four cheap models, each trying a task up to three times, on 2,183 training tasks. Two of the
models worked on real issues (SWE-bench Pro), two on bugs planted in real projects (SWE-Router).

A simple predictor reads the issue plus the steps so far: thoughts, commands, results, errors, edits, tests run and cost. It learns from some
projects and is scored on others. A handover restarts the task, so both runs are paid for. The `holdout` and hard-coding
`test` tasks were not touched.

## How well can the outcome be predicted?

AUC: 0.50 is a coin toss, 1.00 is always right.

| Cheap model | Issue only | 3 steps | 5 steps | 10 steps | Finished run | Two finished runs |
|---|---:|---:|---:|---:|---:|---:|
| DeepSeek V4 Flash | 0.53 | 0.56 | 0.58 | 0.62 | 0.68 | 0.68 |
| GPT-5 mini | 0.60 | 0.60 | 0.61 | 0.57 | 0.68 | 0.68 |
| GPT-5.6 Luna, real issues | 0.52 | 0.59 | 0.60 | 0.62 | 0.69 | 0.69 |
| GPT-5.6 Terra, real issues | 0.52 | 0.56 | 0.59 | 0.62 | 0.64 | 0.64 |

The 10-step column counts only runs still going by then. The outcome itself is not random: other attempts by the same model at the same
task tell it with AUC 0.88 to 0.95. So a task is mostly either within a model's reach or not, but neither the text nor the
first steps show which.

## Is handing over worth it?

Points against the better of the two models used alone, with a solved task worth $5. Ranges are 95% intervals over projects.

| Cheap, then strong | After 5 steps | After the finished run | A judge with AUC 0.80 | A judge with AUC 0.90 | Knowing the result |
|---|---:|---:|---:|---:|---:|
| V4 Flash, Opus 4.7 | −0.5 (−1.2 to 0.0) | −1.2 (−2.7 to −0.2) | 0.0 (−1.4 to 1.3) | 1.0 (−1.0 to 3.3) | 4.9 (0.9 to 10.2) |
| V4 Flash, GPT-5.2 | 0.2 (−1.0 to 1.4) | 0.6 (−0.4 to 1.8) | 2.4 (0.8 to 4.2) | 4.1 (2.4 to 6.0) | 7.3 (5.2 to 9.5) |
| GPT-5 mini, Opus 4.7 | −0.6 (−1.7 to 0.2) | −0.8 (−1.7 to −0.2) | 0.0 (−1.1 to 1.3) | 0.4 (−1.1 to 2.4) | 3.9 (0.4 to 8.6) |
| GPT-5 mini, GPT-5.2 | −0.9 (−1.5 to −0.3) | −1.2 (−1.8 to −0.6) | 0.7 (−0.1 to 1.3) | 1.9 (1.1 to 2.6) | 4.2 (3.4 to 5.0) |
| Luna, Gemini 3.7 Flash | −1.0 (−2.9 to 0.6) | −0.3 (−3.3 to 1.9) | 1.4 (−0.8 to 3.2) | 2.5 (0.1 to 4.5) | 5.2 (1.4 to 8.4) |
| Terra, Gemini 3.7 Flash | −0.4 (−0.8 to 0.0) | −1.4 (−2.2 to −0.4) | 0.9 (−0.9 to 2.2) | 1.1 (−1.6 to 3.3) | 2.6 (−1.2 to 5.9) |

The two judge columns are simulated: made-up scores with that accuracy. The last column is a perfect judge of the finished attempt.

With a task worth $1 or $20 the picture is the same. No early handover was clearly better than the best single model.

## What it means

1. **Do not fine-tune a model to route from the first steps.** There is too little there for the simple predictor to find.
2. **What could pay is a good judge of a finished cheap attempt.** Even a perfect one gains 3 to 7 points here. It needs an AUC of
   about 0.80 to break even or gain a little, and 0.90 to gain clearly on some pairs. The simple predictor has 0.64 to 0.69.
3. **Real tests are the best judge.** Where a project's own tests cover the task, running them and handing over on failure comes
   closest to the last column.
4. **A fine-tuned judge is a well-defined goal.** 11,912 attempts are labelled right or wrong. The first question is how close the
   untuned local model gets to 0.80. If it is no better than 0.69, training has a long way to go.
5. **A strong single model is hard to beat.** Opus 4.7 solved 67% at $0.17 a task, against 45% at $0.01 for V4 Flash. At $5 a task,
   always using Opus beat every handover rule tried.

## Limits

- One simple predictor: word weights plus a small forest. A language model could read more from the same steps. The
  [SWE-Router paper](https://arxiv.org/abs/2607.00053) reports gains from partial runs. This test did not reproduce their method.
- Steps are shortened: 500 characters of thought, 600 of command, 700 of result, and patches cut at 4,000.
- The strong models have one attempt per task on SWE-Router. Opus tried 474 of those tasks, in 19 projects.
- SWE-bench Pro has only 8 projects here, so its ranges are wide.
- Handing over restarts the task. Letting the strong model continue could be cheaper, but no such runs exist in the data.

## Data and rebuild

The shortened steps contain model-written text. They stay in `/mnt/d/router-data/agent-steps`, outside the repository, and must not be
published. Sources and licences are listed with the [training set](agent-runs-training-set.md). SWE-TaskFlow asks that its outputs not be
used to develop models that compete with OpenAI or Google. Ask before shipping a model trained on these transcripts.

```bash
for run in flash mini luna terra; do npx tsx training/towers/agent-steps-fetch.ts $run /mnt/d/router-data/agent-steps; done
python3 training/towers/agent-steps-check.py /mnt/d/router-data/agent-steps
```

The check needs scikit-learn (1.9.0 was used).
