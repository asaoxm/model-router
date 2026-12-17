/**
 * Legacy alias for `npm run route`.
 *
 * It keeps the old behavior (full plan JSON) by turning on `--json`, while the
 * new flags (`--assume-available`, `--json`) work through the same CLI.
 */
if (!process.argv.includes("--json")) process.argv.push("--json");
await import("./route");

export {};
