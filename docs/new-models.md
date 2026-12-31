# New models, found by themselves

Date: 2026-12-30. Phase 3 of the research plan. Decisions: [0056](decisions/0056-new-model-watcher.md) and [0058](decisions/0058-no-openrouter-list.md).

Once a day, while the local gateway is on, it reads two public lists, adds what is new and shows it under **Models → New models**. **Check now** does the
same at once (so does **Settings → About → Refresh catalog**). It takes about 4 seconds, calls no paid model, and needs no restart.

| Source | Used for | Licence |
| --- | --- | --- |
| [models.dev](https://models.dev) | Models, providers, prices, limits, release dates | MIT |
| [Epoch Capabilities Index](https://epoch.ai/benchmarks) | Published ability scores | CC BY 4.0 |
| Hugging Face | The size of a new open model, only when its name does not give it and models.dev lists its page | Model page |
| Providers you have a key for | New ids that have no price yet, shown as "listed by your providers" | — |

The addresses are fixed in the code (`server/catalog/watch/sources.ts`). A redirect counts as a failure. Prompts and keys are never sent to the first three;
a provider's own list is asked with that provider's key, at its usual address.

## What goes in by itself, and what waits

| Change | What happens |
| --- | --- |
| New, removed or slightly changed models and prices | Used at once |
| A provider's address, key name or way of signing in changes | **Waits for your answer.** Your key would go to the new address |
| A new provider asks for a key that you or another provider already use | **Waits for your answer** |
| A price more than 3 times higher or lower, at the maker or at a provider you have a key for | **Waits for your answer**; the old price stays |
| The same at any other provider | Used after two days, if the price stays |
| More than 5% of offers or 10% of models gone, or more than 25% new | **The whole list waits.** Nothing changes |
| An address that is not public HTTPS, or an impossible price | Left out |
| A source that is down or unreadable | Nothing changes; tried again an hour later |

An answer covers exactly the change that was shown. A later, different change asks again. **Go back to the previous list** restores the list from before and
turns the daily check off, so that it lasts. The limits come from a real week (24 to 30 December): 2% of offers new, 1% gone, 18 prices over the limit,
no address changed.

## A new model's score

If Epoch has published a score, that is used. If not, the score is **estimated** from price, size, reasoning and release date, marked down by one standard
error, and never above the middle of last year's scored models. The page says "Estimated score". It is a first guess, not a test result.

Each new model's score is written down with its date in `data/catalog/predictions.jsonl`, before anyone knows how good it is. When Epoch later publishes a
score, that is added. Study 2 compares the two. The first ten rows are kept in `fixtures/day-one-predictions-2026-12-30.jsonl`, so they cannot be
changed later without a trace. Looking back over 139 models, the plain estimate missed by 3.8 points on average; see [Study 2](scoring-new-models.md).

**Size of an open model.** Hugging Face counts the parameters in the files. If they are compressed or missing, the local model looks for the sentence on the
official page. Code then checks that the page holds that exact sentence with that exact amount. The local model gets no tools and sets nothing else.

## How it was tested

`npx tsx scripts/check-new-models.ts <folder>` hides every model released in the last 30 days, runs the check on saved lists and counts.

These results are from 30 December, when OpenRouter's own list was still read. Without it, the same command found 160 of 160 on 31 December; its 30 days end one day later.

| Check (lists of 30 December 2026) | Result |
| --- | --- |
| Hidden model ids that are in the catalog again | 168 of 168 |
| Announced as new models | 50 models, which cover 59 of the ids. Left out: 87 changed copies, 12 moving names (`…-latest`), 5 special-purpose models, 3 new ids of a known model, 1 second name of an announced model and 1 model from 2024 |
| Joins of one offer to one model, 100 drawn at random and read by Claude, not by a person | 100 right. Three looked wrong, but the provider or maker itself says that the name now means the newer model |
| Hostile and broken lists (`server/catalog/watch/watch.test.ts`) | No key can go to a new address, and nothing changes for error pages, empty lists or written orders |
| Local model reading sizes on 16 pages | 8 sizes given, all right; 8 times "not stated" |
| 30 practice tasks on the new list (`check-recommendations.ts dev`) | 30 of 30 without a known mistake |

## Two older mistakes this found

- **48 changed copies were filed as the original model.** For example, an "uncensored" GLM-5.3 was listed as an offer of GLM-5.3, so a request for the original
  could have reached the copy. They now have entries of their own. None was removed.
- **OpenRouter was missing as a provider**, because its SDK was unknown to the sync. It is now there, with the offers that models.dev
  lists.

Both are fixed in new lists. The catalog in the repository, which the Workers site uses, is still that of 24 December until the next `npm run catalog:sync`.

## Limits

- The laptop must be on. After a long break the whole list may ask for your answer once.
- A new model from a maker that lies about its price gets a wrong estimate. Only a published score corrects that.
- Names are joined as models.dev joins them. We checked 100 joins, not all.
- Hugging Face's own count can be too high: 1 of 12 was (56.8 billion for a 35-billion model). The size moves an estimate only a little when a price is known.
- "Now suggested for …" compares five usual tasks, not yours.
- The check for unknown ids at your own providers was tested with made-up lists only, because no provider key is saved on this computer.

## Settings

`CATALOG_WATCH=off` turns it off. `CATALOG_WATCH_DIR` moves its folder (default `data/catalog`, about 1 MB). It is also off with `LOCAL_DISCOVERY=off`, with a
`CATALOG_PATH` of your own, and on Workers. To start again from the catalog in the repository, stop the gateway and delete that folder, but keep
`predictions.jsonl` if you want Study 2.
