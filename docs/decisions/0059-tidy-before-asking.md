# 0059: An everyday question must also hold for the tidied draft

Date: 2026-12-31. Status: accepted. Extends [0052](0052-ask-for-promised-details.md).

## Problem

Found while preparing the prompt model for publishing. On everyday drafts with typos and small talk, the first check asked for things that the draft says ("Where is the leak?") or for the answer itself ("What should I
write in the email?"). Once it showed a tidied draft as if it were a question. Earlier tests used tidy everyday drafts only.

## Decision

When the trained model wants to ask about an everyday draft, the app tidies the draft first and checks that version. It asks only if the detail is still missing. If the tidied version lost a fact, the first question stands. Questions about maths and code are unchanged.

A question costs two more short model calls. A draft without a question costs nothing extra.

## Result

The 64 everyday requests with typos and small talk. Limits for the final half were set before it ran: at most 3 needless, at least 29 found.

| | Needless, before | Needless, after | Found, before | Found, after |
|---|---:|---:|---:|---:|
| Development | 8 of 32 | 2 of 32 | 32 of 32 | 31 of 32 |
| **Final, run once** | 5 of 32 | **3 of 32** | 31 of 32 | **30 of 32** |

- **The final gain is small and could be chance.** Over both halves, needless questions fell from 13 to 5 of 64 and found details from 63 to 61 of 64.
- The tidy versions of the final requests had been used once before, so that half was not completely new.
- "Found" counts any question. Read by Claude, a few of them miss the exact detail, such as "How many days until your chemistry exam?".
- The optimizer gate still passes.

```bash
OLLAMA_ORIGIN=http://127.0.0.1:11435 npx tsx training/towers/everyday-messy.ts dev out.jsonl
```
