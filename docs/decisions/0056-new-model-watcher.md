# 0056: A daily check for new models that asks before risky changes

Date: 2026-12-30. Status: accepted, changed by [0058](0058-no-openrouter-list.md). Extends [0045](0045-smart-ranks-by-value.md) and [0050](0050-local-first-any-language.md).

## Problem

The catalog and the ability scores changed only when someone ran a script. In the last week of December 2026 alone, about 10 new models appeared. A guide that
suggests models must know them.

Updating by itself is also a risk. The public list holds each provider's address and the name of its key. Whoever changes that file could have our users'
keys sent to an address of their choice.

## Decision

- **Plain code collects and decides** (`server/catalog/watch/`). Normal changes go in. A new address, a new user of an existing key, large price changes and mass
  changes wait. `applyUpdate` is one pure function, so each rule has a test.
- **One builder** (`server/catalog/build.ts`) for the script and the daily check. Its output was identical before and after the move.
- **The local model has one job:** find the sentence that states a model's size. Code checks the quote. The plan also let it match unclear names. We left that out: a
  wrong match would silently attach another model's price and score, and code alone made no wrong joins in 100.
- **The running catalog is swapped as a whole.** A request that has started keeps the list it started with.
- **Collected lists stay out of Git,** in `data/catalog`. A newer catalog in the repository wins over them.
- **Predictions are only ever added to,** with their date.
- **A changed copy never counts as the original,** whatever the source says.
- **OpenRouter is a provider like any other.** Its API is documented as OpenAI-compatible.

## Consequences

- A tampered list can still add models or move small prices. It cannot redirect a key, empty the catalog or change large prices for a connected provider
  without a yes.
- The trained weights stay as they were. If Epoch moves its whole scale, its new scores are refused until the weights are trained again.
- Workers keep the catalog they were built with.
