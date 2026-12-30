# 0057: Ask about open rules in programming drafts, and let agents look things up

Date: 2026-12-30. Status: accepted. Extends [0049](0049-ask-for-missing-facts.md) and [0052](0052-ask-for-promised-details.md).

## Problem

[Study 1](../ask-or-reword.md) showed that one good question raises right answers on incomplete programming drafts from 12% to 49%. The app asked on 3 of 97. At the same time it asked
needless questions on ordinary coding requests, such as "What is the auth module?".

## Decision

- **A third check, only for a small piece of code.** The model must copy the vague words from the draft. Code checks that they are there and leave something open. A question without such words is dropped.
- **It always uses the stock 4B model.** Our trained model asked about half of the complete drafts.
- **No question about material for a described agent job**, because the agent can open the project. Calculations are left out of this rule.
- **It was kept although one target was missed**: 2 needless questions in 24 ordinary requests, where at most 5% was planned. The old version also asked 2 of 24. See
  [the results](../asking-about-code.md).

## Consequences

- Programming drafts take 2 to 3 seconds, and about 29 seconds the first time, while the second model loads.
- Maths and everyday requests take the same path as before.
