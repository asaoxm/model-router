# Agent-run training set, and what the issue text can tell

Date: 2026-12-24. Step 2 of the plan to fine-tune a local model for routing. It follows the
[hard-coding test set](hard-coding-test-set.md), which found that only 240 issues could be learned from and that the useful
thing to learn is *which model fits this issue*.

No paid model was called. All results were already published.

## What was gathered

3,029 training tasks and 811 held-out ones, with 42,233 task and model pairs and 66,529 attempts.

| Source | Tasks | Held out | Projects | Models | Solved |
|---|---:|---:|---:|---:|---:|
| SWE-Router (bugs planted in real projects) | 2,144 | 445 | 119 | 8 | 36% |
| SWE-bench Pro, runs by JetBrains Research | 700 | 216 | 11 | 4 | 53% |
| SWE-bench Verified, mini-SWE-agent | 468 | 93 | 11 | 39 setups | 60% |
| SWE-bench Multilingual, mini-SWE-agent | 288 | 57 | 39 | 14 | 67% |
| Nebius sets, the `dev` issues we already had | 240 | 0 | 151 | 11 to 22 | 40 to 61% |

Each task has its issue text, and for each model: solved or not per attempt, and cost. No transcript or model-written text
is stored, so training on it does not mean training on another model's answers.

- **Kept apart from the test set.** No project of the hard-coding `test` issues is included, forks and mirrors counted. A
  test in the repository checks this.
- **`holdout`** is about one project in five, chosen by a hash of its name. It has not been looked at. Use it once.
- **Checked against the publisher.** Each SWE-bench run was compared with the score stated for it. Two had broken
  labels and were dropped: Claude 3.7 Sonnet (10% against 52.8% stated) and one Gemini 3 Pro run (0% against 69.6%). Seven
  more have no per-issue results. One SWE-Router file is a copy of another. 1,770 tasks with fewer than four models were left out.

## Does the issue text tell which model fits?

This had to be known before spending days on fine-tuning. `agent-runs-check.py` turns each issue into an embedding
(Qwen3-Embedding 0.6B, local) and fits, on the training tasks only: each model's average, then how hard the text looks, then which
models it seems to suit. Whole projects are hidden from each fit.

Share of the error *between models* that the text removes. Zero means the text says nothing about fit:

| Source | Tasks | New projects | Projects seen before | Planted signal |
|---|---:|---:|---:|---:|
| SWE-Router | 1,623 | −0.2% | 0.0% | 6.0% |
| SWE-bench Pro | 484 | −0.1% | 0.0% | 5.0% |
| SWE-Router, tasks every model tried | 441 | 1.3% | 2.0% | 2.8% |
| SWE-bench Verified | 331 | 0.0% | 0.1% | −0.1% |
| SWE-bench Multilingual | 207 | −0.2% | 0.2% | 1.1% |
| Nebius, three sets | 58 to 117 | −0.2 to −0.3% | −0.3 to 0.5% | −0.2 to 0.5% |

The last column is a control: a made-up preference of 15 points for or against each model, tied to the text. In the two largest
sets the method finds it, so it would have seen a real one of that size. The five smaller sets are too small to judge.

**In money, nothing was gained.** With a solved issue worth $5, choosing by text scored between −1.2 and 0.0 points against
choosing by model averages, on every set. The best model for each issue, known only afterwards, would gain 11 to 24 points, but
that figure includes luck.

## What it means

1. **There is now enough data to train on, but issue text alone looks like the wrong input.** A larger model reads more than an
   embedding does, so this does not prove that fine-tuning would fail. It does make success unlikely.
2. **This agrees with others.** The [SWE-Router paper](https://arxiv.org/abs/2607.00053) argues that the same issue text can hide a
   one-line fix or a change across many files. Its authors let a cheap model work for a few steps, then decide.
3. **So test that next:** can the first few steps of a cheap model's run tell whether it will succeed? The transcripts are
   published, so this also needs no paid calls. If it works, it is what the local model should be fine-tuned to read.

## Limits

- The large SWE-Router set has planted bugs with machine-written issue texts, not real issues.
- SWE-bench Verified is old and public. Newer models may have seen the answers.
- Most models here are from 2025 and early 2026. Opus 5.6 has no published per-issue results.
- Costs come from each publisher and are comparable within a source, not across sources. For GPT-5 nano on SWE-Router there are none.
- One attempt per model on most tasks, so part of every difference between models is chance.
- Only one encoder and one simple predictor were tried.

## Sources and licences

| Source | Licence | Revision |
|---|---|---|
| [SWE-Router](https://huggingface.co/SWE-Router) task and run sets | none stated | tasks `28097ea` |
| [SWE-TaskFlow runs on SWE-bench Pro](https://huggingface.co/datasets/JetBrains-Research/SWE-TaskFlow-SWE-Bench-Pro-Trajectories) | for research; none granted beyond that | `a5ec6ad` |
| [SWE-bench experiments](https://github.com/SWE-bench/experiments) | none stated | `40f164d` |
| Issue texts: [Verified](https://huggingface.co/datasets/princeton-nlp/SWE-bench_Verified), [Pro](https://huggingface.co/datasets/ScaleAI/SWE-bench_Pro) | none stated | `c104f84`, `2d52cb3` |
| Issue texts: [Multilingual](https://huggingface.co/datasets/SWE-bench/SWE-bench_Multilingual) | MIT | `846e647` |
| Nebius | CC BY 4.0 | see the [test set](hard-coding-test-set.md) |

**Do not publish the built data set**, which is git-ignored: most sources state no licence. Before publishing a model trained on it, ask the
SWE-Router authors. SWE-TaskFlow asks that its model outputs not be used to build models that compete with OpenAI or Google; only
solved, cost and token counts are used here.

Also found, not used: [Multi-SWE-bench runs](https://huggingface.co/datasets/ByteDance-Seed/Multi-SWE-bench_trajs) (CC0, older models) and
[Terminal-Bench Science runs](https://huggingface.co/datasets/yangjunxiao2021/terminal-bench-science-trajectories) (70 tasks, 17 setups).

## Rebuild

```bash
npx tsx training/towers/agent-runs-fetch.ts /mnt/d/router-data/agent-runs
npx tsx training/towers/agent-runs-data.ts /mnt/d/router-data/agent-runs
python3 training/towers/agent-runs-check.py embed
python3 training/towers/agent-runs-check.py check
```

The fetch reads only the result columns, 21 MB in all. The built `dataset.json` has SHA-256 `14e5e1d1…0ca8`.
