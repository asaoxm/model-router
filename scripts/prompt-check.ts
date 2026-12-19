/**
 * Prompt regression check for CI: runs every saved prompt check against a
 * running gateway and fails (exit 1) when one is below its floor, or clearly
 * worse than its baseline.
 *
 *   pnpm prompt:check                                  # every prompt-checks/*.json
 *   pnpm prompt:check -- prompt-checks/capitals.json   # one file
 *
 * GATEWAY_URL defaults to http://127.0.0.1:8787; ADMIN_TOKEN is sent as a
 * bearer when set. Each check spends at most its own budgetUsd.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { promptTestResultSchema } from "../src/lib/api/schemas";
import { evaluatePromptCheck, promptCheckSpecSchema, promptCheckTest } from "../server/prompts/prompt-check";

const DIR = "prompt-checks";

async function files(): Promise<string[]> {
  const named = process.argv.slice(2).filter((arg) => arg.endsWith(".json"));
  if (named.length) return named;
  const entries = await readdir(DIR).catch(() => []);
  return entries.filter((entry) => entry.endsWith(".json")).sort().map((entry) => join(DIR, entry));
}

async function main() {
  const gateway = new URL(process.env.GATEWAY_URL ?? "http://127.0.0.1:8787");
  const token = process.env.ADMIN_TOKEN;
  const paths = await files();
  if (!paths.length) throw new Error(`No prompt checks found. Add JSON files to ${DIR}/ or name one.`);
  let failed = 0;
  for (const path of paths) {
    const spec = promptCheckSpecSchema.parse(JSON.parse(await readFile(path, "utf8")));
    const response = await fetch(new URL("/admin/api/prompts/test", gateway), {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(promptCheckTest(spec)),
    });
    if (!response.ok) {
      failed++;
      const body = await response.json().catch(() => null) as { error?: { message?: string } } | null;
      console.log(`FAIL ${spec.name}: the gateway answered ${response.status}${body?.error?.message ? `: ${body.error.message}` : ""}.`);
      continue;
    }
    const outcome = evaluatePromptCheck(spec, promptTestResultSchema.parse(await response.json()));
    if (!outcome.passed) failed++;
    console.log(outcome.line);
  }
  console.log(`\n${paths.length - failed} of ${paths.length} prompt checks passed.`);
  if (failed) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error((error as Error).message);
  process.exitCode = 1;
});
