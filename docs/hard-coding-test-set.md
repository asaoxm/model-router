# Hard-coding test set

Date: 2026-12-24. Step 1 of the plan to fine-tune a local model that reads the task. It asks: on real,
difficult coding work, how good is the router today, and what could a better reader of the task add?

No paid model was called. All cloud results are published runs; only Qwen3.5 4B was run, locally.

## What is in it

423 real GitHub issues from 271 repositories. In each set, every model tried every issue 3 to 5 times in the same
agent scaffold, and hidden tests decided whether it was solved.

| Set | Issues | Languages | Models | Tries each | `dev` / `test` |
|---|---:|---|---:|---:|---:|
| `python` | 110 | Python | 22 | 5 | 65 / 45 |
| `multilingual` | 111 | Go, Java, Python, Rust, TypeScript | 13 | 5 | 58 / 53 |
| `longtail` | 202 | 13 less common ones, such as Swift, Scala and Elixir | 11 | 3 | 117 / 85 |

- **Split.** Whole repositories go to `dev` or `test`, by a hash of the name. Anything learned may use `dev` only.
  The fixed policies below were scored on all 423 issues, so their `test` scores are known. No model has been fitted
  to `test`, and none may be.
- **Cost** is worked out the same way for every model: tokens used × the catalog's middle list price, with cached input
  at its own rate. The published costs were missing or zero for most models. Where a try recorded no cached
  input, it gets the middle share of the other models in its set (91 to 94%).
- **Left out:** one broken run (DeepSeek V3.2, 0.7% solved), one mislabelled run, one duplicate, one model
  without a price, extra effort levels, and coding tools such as Claude Code, whose own prompts differ.
- **Newest models are missing.** The newest here are Claude Opus 5.5 and GPT-6.1 Sol. There are no per-issue results
  for Opus 5.6 yet, so this set cannot say whether it is the right choice.

## Results

"Net" is points against the best single model, which is only known afterwards: solved issues minus cost, when one
solved issue is worth $5. Ranges are 95% intervals that resample whole repositories.

| Choice | `python` | `multilingual` | `longtail` |
|---|---:|---:|---:|
| Best single model, known afterwards | GPT-5.4: 54.9% solved, $0.60 | GPT-5.6 Sol: 62.3%, $0.80 | GPT-6.1 Sol: 78.7%, $0.55 |
| Smart, `quality` | −14.7 (−21.5 to −8.2) | −3.3 (−9.0 to 2.1) | −10.6 (−14.9 to −6.5) |
| Smart, `balanced` | −6.0 (−11.2 to −0.6) | −3.3 (−9.0 to 2.1) | −13.4 (−18.6 to −8.2) |
| Smart's own chances, but with real run costs | −1.4 (−6.3 to 4.1) | −3.3 (−9.0 to 2.1) | 0.1 (0.0 to 0.2) |
| Untuned Qwen3.5 4B names the model | −7.9 (−13.7 to −2.2) | −10.4 (−17.9 to −3.5) | −10.6 (−15.3 to −6.6) |
| Always the highest published ability | −25.3 (−34.0 to −16.4) | −50.0 (−63.4 to −37.1) | −30.8 (−38.6 to −23.3) |
| Two trial runs of every model, then choose | 8.7 (3.5 to 13.6) | 7.6 (2.6 to 13.2) | 6.3 (2.2 to 10.4) |

The last row is not a usable method: it is an estimate of how much choosing per issue could add. It is scored on tries
that were not used to choose, but it does know what each issue cost.

**Costs.** Smart counts one reply to one message. An agent rereads its context at every step.

| Set, `quality` | Smart expects per issue | Really |
|---|---:|---:|
| `python` | $0.016 | $1.17 |
| `multilingual` | $0.004 | $0.02 |
| `longtail` | $0.006 | $0.78 |

**Chances.** Smart expects 85% of issues to be solved, averaged over all models. Really it is 46%, 48% and 62%. The
*order* is good: published ability agrees with the solve rate (rank correlation 0.88, 0.79 and 0.94).

**What a reader of the task could add.** Success on `dev` issues, predicted for repositories not trained on. Lower log
loss is better. Net is at $5, against the best single model.

| What is known about the issue | Log loss (three sets) | Net |
|---|---|---|
| Nothing, only each model's average | 0.672, 0.647, 0.613 | −2.9, −5.1, −4.6 |
| Its length | 0.669, 0.654, 0.588 | −3.7, −3.0, −2.9 |
| The current router's reading | 0.685, 0.649, 0.596 | −2.9, −3.9, −2.1 |
| Untuned Qwen3.5 4B's reading | 0.678, 0.658, 0.611 | −3.9, −7.7, −5.7 |
| How hard it is, from two real tries of every model | 0.349, 0.413, 0.396 | 1.1, −1.4, 0.2 |
| The same, plus how this model did in its two tries | 0.314, 0.386, 0.347 | 7.2, 4.1, 7.2 |

## What it means

1. **Fix the cost estimate first.** Done in decision [0048](decisions/0048-agent-task-estimates.md), which holds the new
   held-out results; the tables above show the router before it. It needs no training. With real run costs, Smart's loss went from 14.7 to 1.4 points on
   `python` and from 10.6 to about zero on `longtail`. `multilingual` did not change.
2. **Untuned Qwen adds nothing here.** Its reading of an issue predicted success no better than each model's average
   on two sets and barely on the third, and the models it named did worse than one fixed model on all three.
3. **Judging difficulty is not enough.** Even near-perfect knowledge of how hard an issue is gained about nothing: hard
   issues are hard for every model. The gain, 4 to 7 points, comes from knowing *which model fits this issue*.
4. **So the fine-tuning target changes.** Predict, for an issue and a model described by its facts, whether that model solves
   it and how many tokens it uses. Do not train it to rate difficulty or to say a model's name.
5. **There may be nothing to find.** The gain was measured by really trying the models. Whether the issue text alone reveals
   it is unknown. Issue length, the current router and Qwen all found little or nothing. A larger check since then agrees.
6. **`dev` is small for fine-tuning:** 240 issues. Since extended to 3,029 tasks, see [agent runs](agent-runs-training-set.md).

## Limits

- The set has 423 issues, with 11 to 22 models per set. Small differences are not visible.
- The issue text is all the reader sees. An agent also sees the repository, which may be what decides the outcome.
- Models ran at the publishers' effort settings, which differ between sets: do not compare models across sets.
- Issues are public. A model may have seen some repositories in training; the publishers chose recent issues to limit this.
- $5 per solved issue is an assumption. The script also prints $1 and $20.

## Data and licences

| Source | Licence | Revision |
|---|---|---|
| [SWE-rebench leaderboard trajectories](https://huggingface.co/datasets/nebius/SWE-rebench-leaderboard-trajectories) | CC BY 4.0 | `ed7fa38` |
| [Longtail-SWE trajectories](https://huggingface.co/datasets/nebius/Longtail-SWE-trajectories) | CC BY 4.0 | `dfd6075` |
| [Longtail-SWE tasks](https://huggingface.co/datasets/nebius/Longtail-SWE) | CC BY 4.0 | `d208adf` |

By Nebius. Issue text stays under each repository's own licence, and model outputs may fall under their providers'
terms. The built set keeps only the issue text, pass or fail, and token counts. It holds **no model-written text**, so
training on it does not mean training on Claude's or GPT's answers. It is git-ignored; do not publish the issue text
without checking the repositories' licences.

## Rebuild

```bash
npx tsx training/towers/hard-coding-data.ts /mnt/d/router-data
OLLAMA_ORIGIN=http://127.0.0.1:11435 npx tsx training/towers/hard-coding-judge.ts
npx tsx training/towers/hard-coding-eval.ts
```

The built `dataset.json` has SHA-256 `a5d0fe0a…d0cb`.
