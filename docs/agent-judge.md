# Can the local model judge a finished coding attempt?

Date: 2026-12-24. The [first-steps test](agent-first-steps.md) found one way switching models could pay: a cheap model finishes, a judge checks
the result, and only bad results go to a stronger model. The judge needs an AUC of about 0.80 to break even or gain a little.

**Short answer: not as it is.** Untuned Qwen3.5 4B reaches 0.55 to 0.58. A coin toss is 0.50, and the simple predictor gets 0.66 to 0.69 on the
same attempts.

## The test

Qwen3.5 4B (4-bit) ran on the laptop, with no paid calls. It read the issue, the last three steps and the submitted change, then said whether all
hidden tests would pass. The score is the probability it gives to "Yes" against "No". Attempts come from the training split only, at most one per
task for each of the four cheap models.

| How it was asked | Attempts | Qwen AUC | Simple predictor, same attempts | Both together |
|---|---:|---:|---:|---:|
| One word | 800 | 0.58 (0.53 to 0.63) | 0.67 (0.63 to 0.71) | 0.67 (0.62 to 0.70) |
| List the problems first | 400 | 0.58 (0.51 to 0.64) | 0.66 (0.60 to 0.71) | 0.64 (0.58 to 0.69) |
| Reason first (up to 2,500 tokens) | 196 | 0.55 (0.47 to 0.62) | 0.69 (0.61 to 0.76) | 0.62 (0.55 to 0.70) |

Ranges are 95% intervals over projects. AUC is measured inside each cheap model and then averaged.

- **Its yes or no was right 50% to 58% of the time.** Always saying "wrong" would have been right on 54% to 62%.
- **It adds nothing to the simple predictor.** Together they were no better than the predictor alone.
- **Thinking longer did not help.** On the same 196 attempts, one word scored 0.57 and reasoning 0.53, all four cheap models mixed.
- **Cut-off changes are not the cause.** On changes shown whole, the scores were 0.54 to 0.56.

## Control

100 changes were also shown with the issue of another task. Qwen gave those an 8% chance on average, against 54% with their own issue (AUC 0.97).
So it does read the issue and the change. It can tell a change that has nothing to do with the issue, but not a correct fix from a plausible wrong one.

## What it means

1. Do not use the untuned local model to decide when to hand over.
2. The simple predictor learned from about 12,000 labelled attempts and still stops at 0.69. A fine-tuned 4B judge would have to gain more than 0.20 to
   be useful. That was not tested, and nothing here suggests it is likely.
3. A project's own tests remain the best judge. Handing over when they fail needs no model.
4. The local model is better spent on improving prompts.

## Limits

- One small model and one prompt for each way of asking. Larger models may judge much better.
- The judge sees the change, not the rest of the repository, and it cannot run anything.
- Four of the 200 reasoning attempts ran out of room and are left out.
- Changes were cut at 12,000 characters and issues at 6,000.

## Rebuild

The answers stay with the transcripts in `/mnt/d/router-data/agent-steps`, outside the repository. The reasoning run takes over an hour.

```bash
for mode in "direct 200" "review 100" "think 50" "mismatch 25"; do OLLAMA_ORIGIN=http://127.0.0.1:11435 npx tsx training/towers/agent-judge.ts $mode; done
python3 training/towers/agent-judge-check.py /mnt/d/router-data/agent-steps
```
