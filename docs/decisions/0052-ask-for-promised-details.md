# 0052: The optimizer asks for a detail that a draft promises but does not give

Date: 2026-12-30. Status: accepted. Extends [0049](0049-ask-for-missing-facts.md) and [0051](0051-trained-prompt-editor-default.md).

## Problem

"Write a text to my team telling them the new time for Friday's standup" got no question, although the time is missing. Outside calculations, our trained model
asked for 12 of 32 such details ([test](../everyday-gaps.md)).

## Decision

- **A second set of instructions for the first check.** It also asks for a fact that only the user knows, and names that fact before it judges the draft.
- **Only for drafts that lean on the user** (`leansOnUser`): something is to be written, or the user speaks of their own things, and the draft is not about a
  program, a calculation or a look-up. Other drafts keep the old check.
- **Only with our trained model.** Stock editors got worse with it.
- **Preferences are still never asked for:** tone, length, audience and format.

## Result

In a final check on unseen requests, it asked for 31 of 32 missing details instead of 14, and needlessly on 2 of 64 drafts instead of 0.

## Costs

- A few more needless questions on programming and tool drafts: 6 of 142 instead of 1.
- No extra model call: the new check replaces the old one. Its instructions are longer.
- The word rule knows English only.
