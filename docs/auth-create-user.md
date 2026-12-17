# Creating a Local Admin Account (`auth:create-user`)

`scripts/auth-create-user.ts` creates or updates an admin user in the **local SQLite** auth database (`data/auth.db`). It is not used on Cloudflare Workers (where demo sign-in uses `DEMO_MODE` + `DEMO_EMAIL` + `DEMO_PASSWORD` in Cloudflare D1).

## Why the command can fail

1. **`PASSWORD_PEPPER` is required:** The script exits immediately if `PASSWORD_PEPPER` is unset in your shell or `.env.local`. It must match the server's `PASSWORD_PEPPER`.
2. **Node >= 22.5 is required (`node:sqlite`):** In environments where `/usr/bin/node` defaults to Node 18 (such as WSL Ubuntu without `nvm` loaded), `openSqliteAuthStore` fails because `node:sqlite` is missing. Activate Node 22 or 24 first.
3. **Passwords cannot be passed as CLI flags:** Passing `--password` on the command line is intentionally rejected so secrets do not end up in shell history; use `--password-stdin` or `AUTH_PASSWORD`.
4. **Local SQLite only:** Users created here live in local `data/auth.db` (or `--db <path>`), not in a deployed Cloudflare D1 database.

## Working local command

Ensure Node 22/24 is active and `.env.local` defines `JWT_SECRET` and `PASSWORD_PEPPER`:

```bash
# Load Node 24 if needed (WSL/Linux)
export PATH="$HOME/.nvm/versions/node/v24.23.0/bin:$PATH"

# Pass PASSWORD_PEPPER from .env.local and provide the password via stdin
printf '%s\n' 'your-strong-password' | node --env-file=.env.local --import tsx scripts/auth-create-user.ts \
  --email you@example.com \
  --role admin \
  --password-stdin
```

Or with npm / pnpm once `PASSWORD_PEPPER` is exported in your environment:

```bash
printf '%s\n' 'your-strong-password' | npm run auth:create-user -- --email you@example.com --password-stdin
```
