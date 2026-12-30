/**
 * Account storage for the admin console.
 *
 * The port is the whole contract: a user lookup, a password rehash, and the
 * refresh-token operations from `./refresh`. Memory backs tests and throwaway
 * runs; SQLite backs a real local install. Nothing here is specific to a
 * runtime, so the same service works on Workers once a D1 executor exists.
 */
import type { RefreshRecord, RefreshStore } from "./refresh";
import { generateId } from "./refresh";
import type { Role } from "./tokens";

export interface AdminUser {
  id: string;
  email: string;
  passwordHash: string;
  role: Role;
  createdAt: number;
  updatedAt: number;
  disabledAt: number | null;
}

/** What the API may return. The hash never leaves storage. */
export interface PublicUser {
  id: string;
  email: string;
  role: Role;
}

export interface AuthStore extends RefreshStore {
  findUserByEmail(email: string): Promise<AdminUser | null>;
  getUser(id: string): Promise<AdminUser | null>;
  /** Create the account, or replace its password and role when it exists. */
  upsertUser(input: { email: string; passwordHash: string; role: Role; now: number }): Promise<{ user: AdminUser; created: boolean }>;
  updatePasswordHash(id: string, passwordHash: string, at: number): Promise<void>;
  /** The account can no longer sign in. */
  disableUser(id: string, at: number): Promise<void>;
  countUsers(): Promise<number>;
}

export function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function publicUser(user: AdminUser): PublicUser {
  return { id: user.id, email: user.email, role: user.role };
}

export class MemoryAuthStore implements AuthStore {
  private readonly users = new Map<string, AdminUser>();
  private readonly refreshTokens = new Map<string, RefreshRecord>();

  async findUserByEmail(email: string): Promise<AdminUser | null> {
    const user = this.users.get(normaliseEmail(email));
    return user ? { ...user } : null;
  }

  async getUser(id: string): Promise<AdminUser | null> {
    for (const user of this.users.values()) if (user.id === id) return { ...user };
    return null;
  }

  async upsertUser(input: { email: string; passwordHash: string; role: Role; now: number }): Promise<{ user: AdminUser; created: boolean }> {
    const email = normaliseEmail(input.email);
    const existing = this.users.get(email);
    if (existing) {
      existing.passwordHash = input.passwordHash;
      existing.role = input.role;
      existing.disabledAt = null;
      existing.updatedAt = input.now;
      return { user: { ...existing }, created: false };
    }
    const user: AdminUser = {
      id: generateId("usr"),
      email,
      passwordHash: input.passwordHash,
      role: input.role,
      createdAt: input.now,
      updatedAt: input.now,
      disabledAt: null,
    };
    this.users.set(email, user);
    return { user: { ...user }, created: true };
  }

  async updatePasswordHash(id: string, passwordHash: string, at: number): Promise<void> {
    for (const user of this.users.values()) {
      if (user.id !== id) continue;
      user.passwordHash = passwordHash;
      user.updatedAt = at;
      return;
    }
  }

  async disableUser(id: string, at: number): Promise<void> {
    for (const user of this.users.values()) if (user.id === id) user.disabledAt = at;
  }

  async countUsers(): Promise<number> {
    return this.users.size;
  }

  async insert(record: RefreshRecord): Promise<void> {
    this.refreshTokens.set(record.id, { ...record });
  }

  async findByHash(tokenHash: string): Promise<RefreshRecord | null> {
    for (const record of this.refreshTokens.values()) {
      if (record.tokenHash === tokenHash) return { ...record };
    }
    return null;
  }

  async revokeIfActive(id: string, at: number): Promise<boolean> {
    const record = this.refreshTokens.get(id);
    if (!record || record.revokedAt !== null) return false;
    record.revokedAt = at;
    return true;
  }

  async revokeFamily(familyId: string, at: number): Promise<number> {
    let count = 0;
    for (const record of this.refreshTokens.values()) {
      if (record.familyId !== familyId || record.revokedAt !== null) continue;
      record.revokedAt = at;
      count += 1;
    }
    return count;
  }
}
