# 0029: Benchmarks hold a proven prompt bound, not the whole context window

## Context

Before each upstream attempt, the benchmark executor reserves the most that
attempt could cost, so the hard spending limit can never be crossed. For
benchmark items that maximum used the endpoint's whole context window as the
prompt size. On models with a 1M-token window this is about $0.42 per call
(GPT-4.1 mini) or $0.31 (Gemini 2.5 Flash). The wizard's default limit is 1.5×
the estimate, often a few cents, so every item on such a model stopped with
`budget_exhausted` before a call was sent.

Prompt tests already used a tighter bound (decision 0025).

## Decision

- The gateway bench executor bounds every hold by
  `min(contextLength, Σ (UTF-8 bytes + 64) over the messages)` prompt tokens,
  plus `maxTokens` completion tokens. A caller may pass a tighter
  `promptTokenBound`; a looser one never raises the hold.
- This covers benchmark items, AI graders and head-to-head graders, which all
  go through the executor. The bound lives in `server/bench/token-bound.ts`,
  shared with prompt tests.

## Why it is safe

- The executor sends the task's messages upstream unchanged: no system prompt
  or other text is added, for model and router candidates alike.
- Byte-level BPE and byte-fallback tokenizers never produce more tokens than
  the text has UTF-8 bytes; 64 tokens per message covers chat-template framing.
- The hold is still an upper bound, so the hard cap is unchanged. Settlement
  still uses the provider's reported usage. The estimate is unchanged.
- Long-context pricing still applies when the window is above its threshold.
