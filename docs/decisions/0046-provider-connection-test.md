# 0046: Test connection lists models

Status: accepted (2026-12-23).

**Test connection** in Settings returned a fixed "not wired yet" message. It now sends the provider
`GET /models` with the stored key. This spends no tokens, so it needs no budget.

- An answer counts as proof of the key only if the same request without the key fails. Some
  providers list models for anyone, and the message then says the key was not checked.
- Workers AI has no list under its OpenAI-style path, so its `/ai/models/search` is used.
- The address comes from the catalog, redirects are not followed, and the reply is discarded.
- It does not test whether a given model runs or whether quota is left.
