# 0050: Local-first, and any language that suits the job

Date: 2026-12-29. Status: accepted, by the owner.

## Decision

- ModelRouter runs on the owner's own machines. When it must be reachable online, a Cloudflare Tunnel points to the local gateway.
- TypeScript was required only so that everything could run on Cloudflare Workers. That is no longer needed for new work, so each part may use
  the language and libraries that fit it best: for example Python for training, data and model work, and Rust for hot paths that measure as slow.
- Existing code stays as it is until a change is worth it for its own reasons.

## Consequences

- A tunnel makes the local gateway public, so sign-in and key checks must be on before one is opened.
- The machine must be awake and online for the tunnel to work.
- The existing Workers build and its tests stay for now. Removing them is a separate decision.
