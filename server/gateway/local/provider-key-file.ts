import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import type { ProviderKeyStore } from "../provider-keys";

const fileSchema = z.record(z.string(), z.string().min(1));

/** Keeps keys as plain text, like a `.env` file, readable only by the account that runs the gateway. */
export function openProviderKeyFile(path: string): ProviderKeyStore {
  let keys = new Map<string, string>();
  if (existsSync(path)) {
    let raw: unknown = null;
    try { raw = JSON.parse(readFileSync(path, "utf8")); } catch { /* reported below, without the content */ }
    const parsed = fileSchema.safeParse(raw);
    // Never start from an empty set here: the next save would overwrite keys that could be repaired.
    if (!parsed.success) throw new Error(`${path} is not a valid provider key file. Repair or move it.`);
    keys = new Map(Object.entries(parsed.data));
  }
  return {
    get: (providerId) => keys.get(providerId) ?? null,
    async save(providerId, key) {
      const next = new Map(keys).set(providerId, key);
      mkdirSync(dirname(path), { recursive: true });
      const part = `${path}.part`;
      writeFileSync(part, `${JSON.stringify(Object.fromEntries(next), null, 2)}\n`, { mode: 0o600 });
      chmodSync(part, 0o600);
      renameSync(part, path);
      keys = next;
    },
  };
}
