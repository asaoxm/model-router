# 0004 — Console sign-in: JWT access tokens, rotating refresh cookie

Date: 2026-11-01. Status: accepted (wave 2 of `docs/auth-homepage-plan.md`).

## Context

The console's only auth was a single `ADMIN_TOKEN` compared with `!==`, stored in
an `mr_admin` cookie. It has no accounts, no expiry, no rotation, and no way to
revoke a session.

## Decisions

1. **Two tokens, one cookie.** A 15-minute HS256 JWT (`jose`, Web Crypto) is
   returned in JSON and sent back as `Authorization: Bearer`. The refresh token
   is opaque, stored only as a SHA-256 hash, rotates on every use, and is the
   only cookie. Reusing a rotated token revokes the whole family.
2. **Cookie name follows the transport.** `__Host-mr_rt` on HTTPS (Secure,
   `Path=/`, no Domain); `mr_rt` on plain HTTP so localhost works. Browsers
   reject `__Host-` cookies over HTTP, which is why the old `secure: true`
   cookie broke local sign-in.
3. **CSRF by origin, not by token echo.** A state-changing request with an
   `Origin` header that does not match the host is refused; a cookie-based
   write with no `Origin` must carry `x-mr-csrf: 1`. Bearer-only CLI clients
   are unaffected.
4. **Storage is a port.** `AuthStore` has a memory implementation for tests and
   a SQL implementation driven by a tiny `SqlExecutor`, so the same queries run
   on `node:sqlite` locally and on D1 later. Local installs default to
   `data/auth.db`; Workers stay in memory until a D1 binding exists. Users are
   created with `npm run auth:create-user` (password on stdin only).
5. **ADMIN_TOKEN stays as a fallback.** If `JWT_SECRET` or `PASSWORD_PEPPER` is
   missing, the old token path is the only guard, exactly as before. With JWT
   configured, a legacy token is still accepted so an existing deployment can
   migrate user by user. Remove it once every operator has an account.
6. **Password hashes carry their cost.** `pbkdf2-sha256$<iterations>$<salt>$<hash>`
   with a pepper, 600k iterations by default; a login rehashes behind the scenes
   when the target moves up.
7. **Demo mode is environment-only.** `/auth/demo-credentials` returns 404
   unless `DEMO_MODE=true` with an email and password, and startup refuses demo
   mode under `ENVIRONMENT=production` without `ALLOW_DEMO_IN_PROD=true`.

## Migration placement

The auth tables (`admin_users`, `refresh_tokens`) live in
`server/auth/migrations.ts` and are appended to the shared migration registry in
`server/bench/core/migrations.ts` as `0003_auth`. Both are SQLite-compatible and
idempotent.

## Consequences

- A stolen access token is useless after 15 minutes; a stolen refresh token is
  single-use and revokes its family when replayed.
- Rate limiting is per-process. Workers isolates each keep their own counters, so
  a durable limiter is still an open item.
- The console still needs wave 3 (`src/lib/auth`) to hold the access token in
  memory, refresh on 401, and send `x-mr-csrf` on session changes.
