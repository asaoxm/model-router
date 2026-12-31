# 0058: OpenRouter's own list is no longer read

Date: 2026-12-31. Status: accepted by the owner. Changes [0056](0056-new-model-watcher.md).

## Problem

[OpenRouter's terms](https://openrouter.ai/terms) (section 7, updated 31 August 2026) forbid copying information from their site with scripts. The daily check read their model list, and a raw copy was in the
repository.

## Decision

- **The daily check and the research collection no longer read their list.** The raw copy is deleted from the current files.
- **OpenRouter stays as a provider**, for people with their own key. Its models and prices come from models.dev (MIT), which listed 384 of them on 30 December.
- **Sizes of new open models** now use the page names in models.dev's Hugging Face section, because OpenRouter's list used to give them.
- **Nothing was trained or measured again.** New data is used from the next collection on.

## What it costs

- 1,345 models instead of 1,350. Gone: Claude Mythos 5, 5.1 and 5.2, GPT-5.2 Chat and GPT-6.2 Cyber, unless models.dev adds them.
- Fewer sizes can be looked up: models.dev names the page of 105 of the 200 open models that OpenRouter's list did.
- Prices for OpenRouter are those of models.dev, which can be older.

## What stays as it was

- **The research data of October 2026** (`catalog/research/models.jsonl` and the files made from it) was built with their list: 30 of its 999 models came only from there, and some prices and limits. Building it again would change the
  suggestions, so it waits for the next collection.
- **Study 2 is not affected.** It never read their list. One of the ten saved guesses for new models, Claude Mythos 5.2, came from it. The guess stays in the file, but **will not be counted**. This was decided before any of the ten had a score.
- Older commits still hold the raw copy.
