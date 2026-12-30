# 0051: Our trained model is the default prompt editor

Date: 2026-12-29. Status: accepted. Versions 2 and 3 were tested on 2026-12-30 and did not beat it, so this stays. Extends [0049](0049-ask-for-missing-facts.md).

## Decision

- **Optimize prompt uses `router-prompt:4b-v1` when it is installed**, for all three steps: is the draft answerable, is a value missing, and the rewrite.
  Without it, the optimizer works as before with `qwen3.5:2b` and `qwen3.5:4b-q4_K_M`.
- **An editor that the user picks always wins.**
- **The "concise" and "structured" styles prefer `qwen3.5:2b`.** The trained model learned to keep the wording, which is the opposite of those styles.
- **Prompt tests keep `qwen3.5:2b` as their default.** For repairing a prompt from failed answers, the trained model made 3 of 6 usable fixes and the 2B
  editor 5 of 6. If the default is not installed, the first installed editor is used. Before, the request failed.
- **The model is not offered for chat or routing.** It only learned to edit prompts.
- **Models live on the D drive**, in `/mnt/d/ollama-models` (owner's request).

## Why

It keeps far more of what the user wrote and needs one model instead of two. It does not clearly raise the number of right answers. Results and limits are in
[our own prompt model](../prompt-model.md).

## Cost

- **The first edit is slow.** Reading the model from the D drive took 32 to 45 seconds; later edits take 2 to 10. The old limit of 50 seconds could cut the
  first one off, so the limit is now two minutes. Ollama unloads the model after 5 minutes without use.
- The model file is not in the repository or on a public registry, so another computer needs a copy of it. `training/ollama/router-prompt.Modelfile` has the settings.
