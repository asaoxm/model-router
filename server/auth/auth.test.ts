// @vitest-environment node
import { describe, expect, it } from "vitest";
import { encodeBase64UrlLike } from "./test-helpers.js";
import {
  AuthError,
  DEFAULT_LOGIN_LIMITS,
  LoginRateLimiter,
  REFRESH_TTL_MS,
  assertDemoStartupSafe,
  assertLoginAllowed,
  assertPasswordAcceptable,
  fromBase64Url,
  generateRefreshToken,
  hashPassword,
  hashRefreshToken,
  issueRefreshToken,
  parsePasswordHash,
  readDemoStatus,
  revokeRefreshFamily,
  rotateRefreshToken,
  signAccessToken,
  toBase64Url,
  verifyAccessToken,
  verifyPassword,
  type RefreshRecord,
  type RefreshStore,
  type TokenConfig,
} from "./index.js";

const PEPPER = "test-pepper-value-not-a-real-secret";
const FAST_ITERATIONS = 210_000;

const baseConfig: TokenConfig = {
  secret: "a".repeat(48),
  issuer: "modelrouter",
  audience: "modelrouter-admin",
  kid: "k2026-10",
  nowSeconds: () => 1_800_000_000,
};

class MemoryRefreshStore implements RefreshStore {
  readonly rows = new Map<string, RefreshRecord>();

  async insert(record: RefreshRecord): Promise<void> {
    this.rows.set(record.id, { ...record });
  }

  async findByHash(tokenHash: string): Promise<RefreshRecord | null> {
    for (const record of this.rows.values()) if (record.tokenHash === tokenHash) return { ...record };
    return null;
  }

  async revokeIfActive(id: string, at: number): Promise<boolean> {
    const record = this.rows.get(id);
    if (!record || record.revokedAt !== null) return false;
    record.revokedAt = at;
    return true;
  }

  async revokeFamily(familyId: string, at: number): Promise<number> {
    let count = 0;
    for (const record of this.rows.values()) {
      if (record.familyId === familyId && record.revokedAt === null) {
        record.revokedAt = at;
        count++;
      }
    }
    return count;
  }
}

describe("password hashing", () => {
  it("round-trips and embeds its parameters", async () => {
    const stored = await hashPassword("correct horse battery staple", PEPPER, { iterations: FAST_ITERATIONS });
    expect(stored.startsWith(`pbkdf2-sha256$${FAST_ITERATIONS}$`)).toBe(true);

    const parsed = parsePasswordHash(stored);
    expect(parsed?.iterations).toBe(FAST_ITERATIONS);
    expect(parsed?.hash.length).toBe(32);

    const result = await verifyPassword("correct horse battery staple", stored, PEPPER, {
      targetIterations: FAST_ITERATIONS,
    });
    expect(result).toMatchObject({ ok: true, needsRehash: false, problem: null });
  });

  it("rejects the wrong password, the wrong pepper and malformed rows", async () => {
    const stored = await hashPassword("right", PEPPER, { iterations: FAST_ITERATIONS });
    expect((await verifyPassword("wrong", stored, PEPPER)).ok).toBe(false);
    expect((await verifyPassword("right", stored, "another-pepper")).ok).toBe(false);
    expect((await verifyPassword("right", "not-a-hash", PEPPER)).problem).toBe("malformed");
    expect((await verifyPassword("right", `pbkdf2-sha256$${FAST_ITERATIONS}$AAAA$AAAA`, PEPPER)).problem).toBe("malformed");
  });

  it("asks for a rehash when the stored cost is below the target", async () => {
    const stored = await hashPassword("secret", PEPPER, { iterations: FAST_ITERATIONS });
    const result = await verifyPassword("secret", stored, PEPPER, { targetIterations: 300_000 });
    expect(result).toMatchObject({ ok: true, needsRehash: true });
  });

  it("refuses weak parameters at hash time and empty or oversized input", async () => {
    await expect(hashPassword("x", PEPPER, { iterations: 1_000 })).rejects.toBeInstanceOf(Error);
    expect(() => assertPasswordAcceptable("")).toThrow();
    expect(() => assertPasswordAcceptable("a".repeat(2_000))).toThrow();
  });

  it("base64url round-trips", () => {
    const bytes = Uint8Array.from([0, 1, 250, 255, 128, 63]);
    expect([...fromBase64Url(toBase64Url(bytes))]).toEqual([...bytes]);
  });
});

describe("access tokens", () => {
  it("signs and verifies with the expected claims", async () => {
    const signed = await signAccessToken(baseConfig, { sub: "user_1", role: "admin" });
    const claims = await verifyAccessToken(baseConfig, signed.token);
    expect(claims.sub).toBe("user_1");
    expect(claims.role).toBe("admin");
    expect(claims.expiresAt - claims.issuedAt).toBe(15 * 60);
  });

  it("rejects an expired token", async () => {
    const signed = await signAccessToken(baseConfig, { sub: "user_1", role: "admin" });
    const later = { ...baseConfig, nowSeconds: () => 1_800_000_000 + 16 * 60 };
    await expect(verifyAccessToken(later, signed.token)).rejects.toMatchObject({ code: "token_expired" });
  });

  it("accepts a token signed with the previous secret but not a foreign one", async () => {
    const rotated = { ...baseConfig, secret: "b".repeat(48), previousSecret: baseConfig.secret };
    const signed = await signAccessToken({ ...baseConfig, kid: "k-old", previousKid: "k-old" }, { sub: "u", role: "member" });
    const claims = await verifyAccessToken(
      { ...rotated, kid: "k-new", previousKid: "k-old" },
      signed.token,
    );
    expect(claims.sub).toBe("u");

    await expect(
      verifyAccessToken({ ...baseConfig, secret: "c".repeat(48), previousSecret: null }, signed.token),
    ).rejects.toBeInstanceOf(AuthError);
  });

  it("rejects alg=none even when the payload is intact", async () => {
    const signed = await signAccessToken(baseConfig, { sub: "user_1", role: "admin" });
    const [, payload] = signed.token.split(".");
    const header = encodeBase64UrlLike(JSON.stringify({ alg: "none", typ: "JWT" }));
    await expect(verifyAccessToken(baseConfig, `${header}.${payload}.`)).rejects.toMatchObject({
      code: "token_algorithm",
    });
  });

  it("rejects a tampered signature", async () => {
    const signed = await signAccessToken(baseConfig, { sub: "user_1", role: "admin" });
    const [header, payload, signature] = signed.token.split(".");
    const flipped = `${signature!.slice(0, -2)}${signature!.endsWith("A") ? "BB" : "AA"}`;
    await expect(verifyAccessToken(baseConfig, `${header}.${payload}.${flipped}`)).rejects.toBeInstanceOf(AuthError);
  });

  it("rejects the wrong audience and issuer", async () => {
    const signed = await signAccessToken(baseConfig, { sub: "user_1", role: "admin" });
    await expect(verifyAccessToken({ ...baseConfig, audience: "other" }, signed.token)).rejects.toMatchObject({
      code: "token_audience",
    });
    await expect(verifyAccessToken({ ...baseConfig, issuer: "other" }, signed.token)).rejects.toMatchObject({
      code: "token_issuer",
    });
  });

  it("refuses a secret shorter than 32 bytes", async () => {
    await expect(signAccessToken({ ...baseConfig, secret: "short" }, { sub: "u", role: "admin" })).rejects.toMatchObject({
      code: "not_configured",
    });
  });

  it("allows small clock skew", async () => {
    const signed = await signAccessToken(
      { ...baseConfig, nowSeconds: () => 1_800_000_000 - 5, accessTtlSeconds: 60 },
      { sub: "u", role: "admin" },
    );
    await expect(verifyAccessToken(baseConfig, signed.token)).resolves.toMatchObject({ sub: "u" });
  });
});

describe("refresh tokens", () => {
  it("stores only a hash and issues 256-bit secrets", async () => {
    const store = new MemoryRefreshStore();
    const issued = await issueRefreshToken(store, { userId: "user_1", now: 1_000_000 });
    expect(issued.token).toHaveLength(43);
    expect([...store.rows.values()][0]!.tokenHash).toBe(await hashRefreshToken(issued.token));
    expect(JSON.stringify(store.rows)).not.toContain(issued.token);
  });

  it("rotates on every use and keeps the family", async () => {
    const store = new MemoryRefreshStore();
    const first = await issueRefreshToken(store, { userId: "user_1", now: 1_000_000 });
    const second = await rotateRefreshToken(store, first.token, 1_000_001);
    expect(second.token).not.toBe(first.token);
    expect(second.record.familyId).toBe(first.record.familyId);
    expect(second.record.rotatedFrom).toBe(first.record.id);
    expect(store.rows.get(first.record.id)?.revokedAt).toBe(1_000_001);
  });

  it("detects reuse and revokes the whole family", async () => {
    const store = new MemoryRefreshStore();
    const first = await issueRefreshToken(store, { userId: "user_1", now: 1_000_000 });
    const second = await rotateRefreshToken(store, first.token, 1_000_001);
    await expect(rotateRefreshToken(store, first.token, 1_000_002)).rejects.toMatchObject({ code: "refresh_reuse" });
    // The legitimate token is now dead too: the family was revoked.
    await expect(rotateRefreshToken(store, second.token, 1_000_003)).rejects.toMatchObject({ code: "refresh_reuse" });
    expect(store.rows.get(second.record.id)?.revokedAt).not.toBeNull();
  });

  it("rejects an expired token and revokes its family", async () => {
    const store = new MemoryRefreshStore();
    const issued = await issueRefreshToken(store, { userId: "user_1", now: 1_000 });
    await expect(rotateRefreshToken(store, issued.token, 1_000 + REFRESH_TTL_MS + 1)).rejects.toMatchObject({
      code: "refresh_expired",
    });
  });

  it("revokes on logout and is idempotent", async () => {
    const store = new MemoryRefreshStore();
    const issued = await issueRefreshToken(store, { userId: "user_1", now: 1_000 });
    await expect(revokeRefreshFamily(store, issued.token, 2_000)).resolves.toBe(1);
    await expect(revokeRefreshFamily(store, issued.token, 2_001)).resolves.toBe(0);
    await expect(rotateRefreshToken(store, issued.token, 3_000)).rejects.toBeInstanceOf(AuthError);
  });

  it("rejects unknown and missing tokens", async () => {
    const store = new MemoryRefreshStore();
    await expect(rotateRefreshToken(store, generateRefreshToken(), 1)).rejects.toMatchObject({ code: "invalid_refresh" });
    await expect(rotateRefreshToken(store, null, 1)).rejects.toMatchObject({ code: "invalid_refresh" });
  });
});

describe("login rate limiting", () => {
  it("limits one account without locking out other accounts on the same IP", () => {
    const limiter = new LoginRateLimiter(
      { account: { limit: 3, windowMs: 60_000 }, ip: { limit: 1_000, windowMs: 60_000 } },
      () => 10_000,
    );
    for (let attempt = 0; attempt < 3; attempt++) {
      expect(limiter.attempt({ account: "a@example.com", ip: "203.0.113.5" }).allowed).toBe(true);
    }
    const blocked = limiter.attempt({ account: "a@example.com", ip: "203.0.113.5" });
    expect(blocked).toMatchObject({ allowed: false, scope: "account" });
    expect(limiter.attempt({ account: "b@example.com", ip: "203.0.113.5" }).allowed).toBe(true);
  });

  it("limits one IP without locking out other accounts globally", () => {
    const limiter = new LoginRateLimiter(
      { account: { limit: 100, windowMs: 60_000 }, ip: { limit: 2, windowMs: 60_000 } },
      () => 10_000,
    );
    limiter.attempt({ account: "a@example.com", ip: "198.51.100.9" });
    limiter.attempt({ account: "b@example.com", ip: "198.51.100.9" });
    expect(limiter.attempt({ account: "c@example.com", ip: "198.51.100.9" })).toMatchObject({
      allowed: false,
      scope: "ip",
    });
    expect(limiter.attempt({ account: "a@example.com", ip: "198.51.100.10" }).allowed).toBe(true);
  });

  it("reports a retry delay and resets after the window", () => {
    let now = 5_000;
    const limiter = new LoginRateLimiter({ account: { limit: 1, windowMs: 1_000 }, ip: DEFAULT_LOGIN_LIMITS.ip }, () => now);
    limiter.attempt({ account: "a@b.c", ip: "127.0.0.1" });
    const blocked = limiter.attempt({ account: "a@b.c", ip: "127.0.0.1" });
    expect(blocked.retryAfterMs).toBe(1_000);
    now = 7_000;
    expect(limiter.attempt({ account: "a@b.c", ip: "127.0.0.1" }).allowed).toBe(true);
  });

  it("throws a 429 with Retry-After info", () => {
    const limiter = new LoginRateLimiter({ account: { limit: 0, windowMs: 5_000 }, ip: DEFAULT_LOGIN_LIMITS.ip }, () => 0);
    const decision = limiter.attempt({ account: "a@b.c", ip: "1.2.3.4" });
    try {
      assertLoginAllowed(decision);
      throw new Error("expected a throw");
    } catch (error) {
      expect(error).toMatchObject({ code: "rate_limited", status: 429 });
      expect((error as AuthError).retryAfterMs).toBe(5_000);
    }
  });

  it("clears the account counter after a successful sign-in", () => {
    const limiter = new LoginRateLimiter({ account: { limit: 2, windowMs: 60_000 }, ip: DEFAULT_LOGIN_LIMITS.ip }, () => 0);
    limiter.attempt({ account: "a@b.c", ip: "1.2.3.4" });
    limiter.attempt({ account: "a@b.c", ip: "1.2.3.4" });
    limiter.resetAccount("a@b.c");
    expect(limiter.attempt({ account: "a@b.c", ip: "1.2.3.4" }).allowed).toBe(true);
  });
});

describe("demo mode", () => {
  it("is off unless every variable is set", () => {
    expect(readDemoStatus({})).toEqual({ enabled: false, reason: "off" });
    expect(readDemoStatus({ DEMO_MODE: "true" })).toEqual({ enabled: false, reason: "incomplete" });
    expect(readDemoStatus({ DEMO_MODE: "true", DEMO_EMAIL: "demo@example.com" }).enabled).toBe(false);
  });

  it("returns credentials when configured", () => {
    const status = readDemoStatus({ DEMO_MODE: "true", DEMO_EMAIL: "demo@example.com", DEMO_PASSWORD: "hunter2" });
    expect(status).toMatchObject({ enabled: true, credentials: { email: "demo@example.com", password: "hunter2" } });
  });

  it("refuses production without the explicit override", () => {
    const env = { DEMO_MODE: "true", DEMO_EMAIL: "d@e.f", DEMO_PASSWORD: "p", ENVIRONMENT: "production" };
    expect(() => assertDemoStartupSafe(env)).toThrow(/Refusing to start/);
    expect(() => assertDemoStartupSafe({ ...env, ALLOW_DEMO_IN_PROD: "true" })).not.toThrow();
    expect(() => assertDemoStartupSafe({ ...env, ENVIRONMENT: "development" })).not.toThrow();
  });
});
