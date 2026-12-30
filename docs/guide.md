# The guide on Home

Date: 2026-12-30. Phase 2 of the plan. The design is in [decision 0054](decisions/0054-guide-on-home.md).

The box at the top of Home turns a rough idea into a prompt and a choice of model:

1. **Write what you want to get done** and press **Get my prompt**. Leave out passwords and keys.
2. **Answer one question, or skip it.** It appears only when the draft needs something that only you know, such as the new time of a meeting.
3. **Check the prompt.** You can edit it, or go back with **Use my own words**.
4. **Copy it.** For a coding task you get the goal, the place, the limits and how to check the work, laid out for Claude Code, Codex, Cursor or a similar agent.
   **Ask for a plan first** adds the messages to send afterwards. **Open in Playground** works for any prompt.
5. **Pick a model** from the three suggestions. The switch above them changes between a chat answer and a coding agent, and also changes the layout.
6. **Later, tell it whether that worked** under **Your recent tasks**, and which model you used.

The gateway never runs or controls your agent.

## What is kept, and where

- The start of each used task, the suggestions and your answer to "Did it work?" stay in this browser. **Clear** removes them.
- The gateway saves the text only for people with an account who agreed to it. They can see, download and delete it. See [friends](friends.md).
- A prompt opened in Playground goes only to the models you then send it to.

## How it was checked

- The agent layout keeps every word of all the drafts in four test sets. This is a unit test (`server/prompts/agent-prompt.test.ts`).
- Six drafts with something missing were tried with the local prompt model. It asked the right question each time, and each answer was in the final prompt.
- `e2e/guide.spec.ts` uses the real gateway and the real local model at 390, 720 and 1280 px, light and dark, and once with the keyboard only.
  It includes an accessibility check at 390 and 1280 px.

## Limits

- The first prompt after a pause can take up to a minute, while the model loads. After that it takes about 5 to 10 seconds.
- The question can be missed or needless. See [how often](everyday-gaps.md).
- The local model works on one draft at a time. Others wait their turn, about 5 to 10 seconds each.
- On Cloudflare there is no local model, so only basic edits are shown.
- Whether the agent layout gives better results than a plain prompt has not been measured.
