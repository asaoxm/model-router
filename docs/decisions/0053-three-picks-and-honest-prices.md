# 0053: Three picks, honest prices and the kind of work

Date: 2026-12-30. Status: accepted. Extends [0045](0045-smart-ranks-by-value.md) and [0048](0048-agent-task-estimates.md).

## Problem

Five typical prompts were run through the recommender with no keys connected. It made four kinds of mistake:

- A 400,000-line refactor was priced as one chat reply, about $0.001, because agent pricing needed declared tools.
- `privatemode-ai`, a local proxy to a paid cloud service, was trusted as a free local runtime. GLM-5.3 came first at $0.
- The cheapest reseller stood for every model. GPT-6.1 Terra looked ten times cheaper than its maker sells it.
- Resold ids, changed copies and obscure models filled the top 3.

## Decision

- **Kind of work.** `server/router/work.ts` guesses from the text whether a task needs a chat answer or a coding agent. It is used only for
  previews, is shown as a guess, and one tap changes it (`work` in `POST /admin/api/routing/recommend`). Real gateway requests are still judged by
  their tools. Agent work needs a model that can call tools.
- **Prices.** A $0 price counts only from a connected provider. Otherwise the model's middle paid price is used. With no paid price at all the cost is
  "unknown" and the model ranks last.
- **One usual offer per model** when no key is connected: the maker's own price, else the middle one. Connected providers are never replaced.
- **One entry per model.** Dates, resales and speed settings are the same model (`server/router/model-identity.ts`). Changed copies, such as
  "uncensored" or "cybersecurity", rank after general models.
- **Obscure models.** A model without a published score is suggested only when three providers offer it, or its maker has another scored model.
- **Three picks** (`server/router/picks.ts`): best result (`quality` setting), best value (`balanced`) and free on this computer.
- **What the user can use** limits the picks, not the full ranking. It is kept in the browser. If a model outside the list has a chance at least 5 points
  higher, one line says so.

No model is favoured by name. Claude Opus 5.6 is now the best result for coding agents because it ties GPT-6.3 Astra on published ability and costs less at
the makers' own prices. Astra led before only through a reseller's quarter price.

## Also fixed

Ollama takes about two seconds to list models kept on a slow disk. The gateway stopped waiting after 0.8 s (and 0.3 s in a second check), so all
local models vanished. It now waits up to 8 s, and only when Ollama is running.

## Result

See [recommendation check](../recommendation-check.md).
