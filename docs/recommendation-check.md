# Recommendation check

Date: 2026-12-30. Phase 1 of the plan to turn the router into a guide. The rules are in [decision 0053](decisions/0053-three-picks-and-honest-prices.md).

`fixtures/recommend-cases.jsonl` holds 60 hand-written tasks: 30 for development and 30 for one last check. Each says what kind of work it is, never which
model is right. The script asks for recommendations with no key connected and looks for known mistakes: a price that looks free, the same model
twice, a changed or single-purpose model, a coding task priced as one reply, or a model that cannot see an image. It calls no model.

```bash
npx tsx scripts/check-recommendations.ts dev
```

## Results

The final half was scored once, after the rules were finished. The pass mark, set beforehand, was 27 of 30 and no fake free price or duplicate.

| Check | Development | Final |
|---|---:|---:|
| Right kind of work | 30 / 30 | 29 / 30 |
| No known mistake in the suggestions | 30 / 30 | 29 / 30 |

The one miss, "Our website scores 40 on Lighthouse mobile. Get it above 90.", was taken for a chat, so it was also priced as one.

The guess was also tried on real text. Half was used while writing the rules, the other half only once:

| Real text | Used for the rules | Unseen |
|---|---:|---:|
| GitHub issues from the hard-coding `dev` split, taken as agent work | 104 / 120 | 104 / 120 |
| First messages of OpenAssistant chats, taken as agent work | 53 / 2,659 | 61 / 2,742 |

Many of those chat messages do ask for a program, so not all are errors.

**Older checks:** the outside check (`value-outside.ts`) and the hard-coding `dev` check (`agent-eval.ts`) give exactly the same numbers as before.

## What is suggested now

With no key connected: Claude Opus 5.6 as best result and GPT-6.1 Terra as best value for nearly every coding-agent task; GPT-6.1 Terra and Muse Ember 1.1 for
nearly every chat task. The picks depend on the kind of work, ability, price and what the user has, and hardly on the wording. This matches the
earlier finding that [a task's text says little about which model solves it](hard-coding-test-set.md).

## Limits

- The same person wrote the rules and both halves of the cases, so the final half is not a fully independent test.
- The guess understands English only. Anything unclear counts as chat.
- "No known mistake" does not mean the best model was picked. Only results from real use can show that.
- Which models a subscription includes is not known, so the picks go by maker only.
- Predicted chances for small local models on easy writing look too low (49% for a short email).
