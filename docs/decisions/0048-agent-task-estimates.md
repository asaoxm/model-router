# 0048: Smart prices a coding agent's whole task

Date: 2026-12-24. Status: accepted. Extends [0045](0045-smart-ranks-by-value.md).

## Problem

A coding agent sends one request per step and rereads its work each time. Smart priced the first message as one
question and one answer: under $0.02, where the task really cost up to $1.17. It also expected 85% of the
[hard-coding test set](../hard-coding-test-set.md) to be solved, where 46 to 62% was.

## Decision

- **Recognise agents by their tools.** A request is agent work when its tools run commands or change files
  (`server/router/agent-work.ts`). When tools are only declared, as in the routing preview, a coding task with tools
  counts. The issue text alone is a poor signal: the existing coding rule missed 85 of 240 development issues.
- **Price one typical task.** 230,000 fresh input tokens, 3,480,000 cached and 27,000 output, for every model. Cached
  input is charged in full where a provider lists no cache price.
- **Chance from ability alone**, with a line fitted on agent results. The prompt text is not used, because no reading of
  it predicted success better than model averages.
- **A finished task is worth more than a reply:** `cheapest` $1, `balanced` $5, `quality` $20, against $0.01, $0.10
  and $1. These three values were already used to score the test set. They are a judgement, not a measurement.
- **The estimate ignores conversation length**, so it does not switch models halfway through a task.

The portable API gains `RouteRequest.agentWork`. Requests without agent tools are ranked as before.

## Fit

`training/towers/agent-fit.ts` uses only the 240 `dev` issues. Error with whole groups hidden, in log units:

| Estimate | Maker hidden | Set hidden |
|---|---:|---:|
| Input tokens, same for all | 1.09 | 1.26 |
| Input tokens, by ability | 1.11 | 1.31 |
| Solved, same for all | 0.84 | 0.86 |
| Solved, by ability | 0.52 | 0.52 |

Ability predicts success. Neither ability nor maker predicts token use, so tokens are the same for all models, and a
single cost estimate can still be wrong by about seven times either way.

## Result

Scored once on the 183 `test` issues, after the numbers were fixed. Net is in points against the best single model,
known only afterwards; ranges are 95% intervals over repositories.

| Set | Setting | Before | After |
|---|---|---:|---:|
| python | `cheapest` | 0.0 | 0.0 |
| | `balanced` | −6.7 (−14.5 to 0.4) | −14.8 (−23.3 to −6.1) |
| | `quality` | −8.2 (−15.1 to −1.5) | −2.5 (−9.8 to 5.2) |
| multilingual | `cheapest` | 0.0 | 0.0 |
| | `balanced` | −5.5 (−13.8 to 3.0) | −5.5 (−13.8 to 3.0) |
| | `quality` | −18.0 (−28.1 to −7.6) | −18.0 (−28.1 to −7.6) |
| longtail | `cheapest` | −56.1 (−68.5 to −40.0) | −37.0 (−47.8 to −28.9) |
| | `balanced` | −12.4 (−18.5 to −7.1) | −11.2 (−17.2 to −6.1) |
| | `quality` | −3.4 (−8.2 to 1.5) | 0.0 |

- **Better in four rows, the same in four, worse in one.** On python, `balanced` moved to MiniMax M3, which used about
  twice the typical input. On `dev` the same row had improved by 2.2 points.
- **Expected costs are closer, not exact.** Of the six model and set pairs chosen, four cost within twice the estimate or half of
  it. GPT-5.6 Luna on multilingual was expected to cost $0.15 and cost $0.02, and DeepSeek V4.1
  Flash on longtail was expected to cost $0.12 and cost $0.86.
- The `test` issues were included in the earlier overall figures, so they are held out from fitting, not unseen.

With only Anthropic connected, `quality` now puts Claude Opus 5.6 first for agent work ($2.2 a task, 85% expected) where
it put Haiku 5.5 first. `cheapest` and `balanced` still choose Haiku 5.5. No per-issue results exist for either model here.

## Limits

- Every agent task counts as typical, so a one-line fix is overpriced and `quality` may choose a stronger model than needed.
- Cache-write charges and long-context rates are left out.
- A pasted issue without tools is still priced as one reply, because that is what the gateway would send.
- Better estimates need each model's own token use, which the gateway could learn from its request log.
