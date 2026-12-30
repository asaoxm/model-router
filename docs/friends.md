# Let friends use the guide

Friends see one page: [the guide](guide.md). They choose whether their tasks are kept for the study. The reasons are in
[decision 0055](decisions/0055-friends-and-consent.md).

## Set up once

1. Put these in `.env.local`. Make each secret with `openssl rand -hex 32`, and keep them: a new pepper makes every password invalid.

   ```
   JWT_SECRET=
   PASSWORD_PEPPER=
   GUIDE_DB_PATH=/mnt/d/router-data/guide/guide.db
   PUBLIC_ORIGIN=https://the-address-your-friends-open
   ```

2. Make your own account, then one for each friend. The command waits for you to type the password. Give each friend a password they use nowhere else.

   ```bash
   node --env-file=.env.local --import tsx scripts/auth-create-user.ts --email friend@example.com --role member --password-stdin
   ```

   Press Enter after the password, then Ctrl+D. For yourself, use `--role admin`.

3. Build and start. Keep it on `127.0.0.1`, so only the tunnel can reach it from outside.

   ```bash
   npm run build
   ```

   ```bash
   npm run start -- --hostname 127.0.0.1
   ```

4. Point a Cloudflare Tunnel at `http://127.0.0.1:3000`. The laptop must stay on and awake.

Your own account works in full from outside too, so give it a long password you use nowhere else.

### Or one demo account for everyone

Set `DEMO_MODE=true`, `DEMO_EMAIL` and `DEMO_PASSWORD` instead of making accounts. The sign-in page then shows a button for it, so **anyone who finds the
address can use the guide**. From outside it opens only the guide, and it never saves tasks, so it cannot be used for the study.

## Look after it

| To do | Command |
|---|---|
| Remove a friend | `node --env-file=.env.local --import tsx scripts/auth-create-user.ts --email friend@example.com --disable` |
| Count saved tasks | `node --env-file=.env.local --import tsx scripts/guide-data.ts` |
| Export them for the study, without names | the same, with `--export /mnt/d/router-data/guide/tasks.jsonl` (a new file) |
| Delete one person's tasks | the same, with `--delete friend@example.com` |

The export leaves out anyone who has stopped agreeing. The text itself can still name people, so treat the file as private and never publish it.

## How it was checked

- `server/gateway/members.test.ts` calls every admin route as a member and as the demo account from outside. Only the listed ones answer.
- The production build was tried with a pretend public address. A friend who said no, and one who had not chosen, left no text in any database or log.
  The text of a friend who agreed was in one file, and gone from it after they deleted it.
- Three friends asked at the same moment. All three got an answer from the local model, after 6, 12 and 17 seconds.
- `e2e/friends.spec.ts` goes through a friend's visit in a browser at three sizes, light and dark, with an accessibility check.

A real tunnel has not been tried yet.
