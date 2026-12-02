// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { issueRefreshToken, rotateRefreshToken } from "./refresh";
import { openSqliteAuthStore } from "./local/sqlite";

const stores: Array<{ directory: string; close(): void }> = [];

function tempStore() {
  const directory = mkdtempSync(path.join(tmpdir(), "mr-auth-"));
  const store = openSqliteAuthStore(path.join(directory, "auth.db"));
  stores.push({ directory, close: store.close });
  return store;
}

afterEach(() => {
  for (const { directory, close } of stores.splice(0)) {
    close();
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("SQL auth store", () => {
  it("migrates idempotently and manages accounts", async () => {
    const store = tempStore();
    await store.migrate();
    await store.migrate();

    const first = await store.upsertUser({ email: "Admin@Example.com ", passwordHash: "hash-1", role: "admin", now: 1_000 });
    expect(first.created).toBe(true);
    expect(first.user.email).toBe("admin@example.com");
    expect((await store.findUserByEmail("admin@example.com"))?.passwordHash).toBe("hash-1");

    const again = await store.upsertUser({ email: "admin@example.com", passwordHash: "hash-2", role: "member", now: 2_000 });
    expect(again.created).toBe(false);
    expect(again.user).toMatchObject({ role: "member", passwordHash: "hash-2" });
    expect(await store.countUsers()).toBe(1);

    await store.updatePasswordHash(first.user.id, "hash-3", 3_000);
    expect((await store.getUser(first.user.id))?.passwordHash).toBe("hash-3");
    expect(await store.getUser("usr_missing")).toBeNull();
  });

  it("stores refresh hashes and revokes a replayed family", async () => {
    const store = tempStore();
    await store.migrate();
    const { user } = await store.upsertUser({ email: "a@b.c", passwordHash: "hash", role: "admin", now: 1_000 });

    const issued = await issueRefreshToken(store, { userId: user.id, now: 5_000 });
    expect(await store.findByHash("does-not-exist")).toBeNull();
    expect((await store.findByHash(issued.record.tokenHash))?.userId).toBe(user.id);

    const rotated = await rotateRefreshToken(store, issued.token, 6_000);
    expect(rotated.record.familyId).toBe(issued.record.familyId);
    expect(rotated.record.rotatedFrom).toBe(issued.record.id);

    await expect(rotateRefreshToken(store, issued.token, 7_000)).rejects.toMatchObject({ code: "refresh_reuse" });
    await expect(rotateRefreshToken(store, rotated.token, 8_000)).rejects.toMatchObject({ code: "refresh_reuse" });
  });
});
