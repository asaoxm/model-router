# 0027: Accent-insensitive normalized matching (scorer version 2)

## Context

On a live task set built from a prompt test (2026-12-17), a local model answered
"BRASILIA" for the expected "Brasília". The answer is correct, but it failed.
Normalized matching already ignored case, punctuation and leading articles, but
it treated accents as signal.

## Decision

- `normalizeText` (used by `exact` and case-insensitive `contains`) decomposes
  text, drops only the Combining Diacritical Marks block U+0300–U+036F, and then
  recomposes it. This covers é, í, ñ, ü and similar marks.
- Marks in other scripts are kept, because they change meaning. Examples are
  Devanagari vowel signs (कि is not क) and Japanese voicing marks (が is not か).
  Korean syllables survive the decompose-and-recompose round trip.
- Case-sensitive `contains`, `regex`, `numeric`, `choice` and `json-schema` do not
  change.
- `SCORER_VERSION` is now `"2"`, and each new run records it as
  `manifest.scorerVersion`. Older runs have no value and show version 1 on the
  Setup tab. Stored scores are not rewritten, so compare runs only when their
  scorer versions match.

## Trade-off

Vietnamese tone marks fall in the same block, so words that differ only by tone
now match. Tasks that need that distinction should use `regex` or case-sensitive
`contains`.
