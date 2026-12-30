# 0054: One guide on Home, from a rough idea to a ready prompt

Date: 2026-12-30. Status: accepted. Builds on [0053](0053-three-picks-and-honest-prices.md) and [0052](0052-ask-for-promised-details.md).

## Problem

The parts existed on three screens. The optimizer could ask a question, but there was nowhere to answer it, and nothing recorded whether a suggestion worked.

## Decision

- **One box on Home** (`src/features/guide/`). The picks come from `POST /admin/api/routing/recommend` and show first. The prompt comes from
  `/admin/api/routing/optimize` a few seconds later.
- **One question at most.** The answer is added below the draft and sent again with `asked: true`, which skips both checks. Skipping sends the draft unchanged.
- **The agent layout is plain code** (`server/prompts/agent-prompt.ts`): the user's sentences, sorted into goal and limits, plus fixed working rules. A place
  and a check are left out when the user gives none. Nothing is guessed.
- **One layout for all agents.** The plan had separate ones for Claude Code, Codex and Cursor. Their text would be identical, so a choice would mean nothing.
- **Outcomes stay in the browser** until friends have accounts and can agree to saving them.
- **The prompt editor no longer sees** which apps the user has. That says nothing about the draft.

## Also fixed

- "Connect your app" showed an empty address on a real gateway. It now shows the address of the page.
- Its code box can be scrolled with the keyboard.

## Result and limits

See [the guide](../guide.md).
