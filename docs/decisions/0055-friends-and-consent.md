# 0055: Friends' accounts, and saving tasks only with consent

Date: 2026-12-30. Status: accepted. Extends [0054](0054-guide-on-home.md) and [0041](0041-access-key-rules.md).

## Problem

Friends will use the guide over the internet. The `member` role existed, but nothing checked it: a member could change settings, save provider keys and read
the logs. Sign-in through a tunnel was refused, because the page's address differs from the gateway's own. The study needs real tasks, and the rules say
that prompts are never logged.

## Decision

- **Members get a short list** (`server/gateway/caller.ts`): status, the two guide previews, and their own saved tasks. Every other admin route is refused, so
  a new route is closed to them until someone lists it. A test calls every route the app has.
- **The owner keeps every page**, on the computer and from outside.
- **The shared demo account** shows its password on the sign-in page, so anyone can use it. On a local gateway it opens only the guide when it comes from
  outside; on the computer itself, and on Workers, nothing changes. It never saves tasks: one person's yes would count for everyone, and people
  would see each other's text.
- **One public address**, `PUBLIC_ORIGIN`. Only its pages may sign in, and its cookie is always `Secure`.
- **A removed account stops working at once.** A member may ask for 30 previews a minute.
- **The local model takes one draft at a time.** Up to six people wait in line; anyone after them gets a basic edit.
- **An exception to "never log prompts", only after a yes.** The task goes into a database of its own (`GUIDE_DB_PATH`). The check for consent is part
  of the statement that writes, so a mistake elsewhere cannot skip it. Changing the consent text asks everyone again.
- **Deleting overwrites the text** (`secure_delete`, and no write-ahead log).
- **No route shows one person's tasks to another**, not even to the owner. The owner uses `npm run guide:data` on the computer.
- **Friends don't see local models or Playground.** Those run on the owner's computer and keys.

## Limits

- The owner of the computer can read the saved tasks. The consent text says so.
- Cloudflare handles the web traffic and could read it on the way.
- An admin account that is disabled can go on for up to 15 minutes, until its sign-in token runs out. A member cannot.
- Members cannot change their own password yet.
- On Cloudflare Workers nothing is saved, because there is no such database there.
