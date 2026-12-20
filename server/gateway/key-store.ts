/**
 * Durable access keys (decision 0041). The bench SQL store keeps them, so they
 * survive restarts on SQLite and D1. Only a SHA-256 hash of the secret is
 * stored; the secret is shown once at creation.
 */
import type { AccessKey } from "../../src/lib/api/schemas";
import { MemoryRequestLog, type RequestLogStore } from "./request-log";

export interface KeyStore {
  insertAccessKey(key: AccessKey, hash: string): Promise<void>;
  /** Keys that are not revoked, oldest first. */
  listAccessKeys(): Promise<AccessKey[]>;
  revokeAccessKey(id: string, at: number): Promise<boolean>;
  /** A key that is not revoked, or null. */
  findAccessKeyByHash(hash: string): Promise<AccessKey | null>;
  touchAccessKey(id: string, at: number): Promise<void>;
}

/** Everything the admin store keeps durably: request history and access keys. */
export type AdminData = RequestLogStore & KeyStore;

/** In-memory keys for tests and stores without SQL. */
export class MemoryKeyStore implements KeyStore {
  private readonly keys: Array<{ key: AccessKey; hash: string }> = [];

  async insertAccessKey(key: AccessKey, hash: string): Promise<void> {
    this.keys.push({ key: structuredClone(key), hash });
  }

  async listAccessKeys(): Promise<AccessKey[]> {
    return this.keys.filter((entry) => !entry.key.revokedAt).map((entry) => structuredClone(entry.key));
  }

  async revokeAccessKey(id: string, at: number): Promise<boolean> {
    const entry = this.keys.find((candidate) => candidate.key.id === id);
    if (!entry || entry.key.revokedAt) return false;
    entry.key.revokedAt = at;
    return true;
  }

  async findAccessKeyByHash(hash: string): Promise<AccessKey | null> {
    const entry = this.keys.find((candidate) => candidate.hash === hash);
    return entry && !entry.key.revokedAt ? structuredClone(entry.key) : null;
  }

  async touchAccessKey(id: string, at: number): Promise<void> {
    const entry = this.keys.find((candidate) => candidate.key.id === id);
    if (entry) entry.key.lastUsedAt = at;
  }
}

/** In-memory admin data: request history plus keys. */
export class MemoryAdminData extends MemoryRequestLog implements KeyStore {
  private readonly keyStore = new MemoryKeyStore();
  insertAccessKey(key: AccessKey, hash: string) { return this.keyStore.insertAccessKey(key, hash); }
  listAccessKeys() { return this.keyStore.listAccessKeys(); }
  revokeAccessKey(id: string, at: number) { return this.keyStore.revokeAccessKey(id, at); }
  findAccessKeyByHash(hash: string) { return this.keyStore.findAccessKeyByHash(hash); }
  touchAccessKey(id: string, at: number) { return this.keyStore.touchAccessKey(id, at); }
}
