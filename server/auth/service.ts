/**
 * The auth service: everything that must be true before a token exists.
 *
 * It is deliberately not a Hono handler. Routes parse HTTP, this decides
 * whether a password matches, when a refresh token may rotate, and what claims
 * an access token carries. That split is what makes the same rules testable on
 * Node and reachable from a CLI later.
 */
import {
  DEFAULT_ITERATIONS,
  MIN_ACCEPTED_ITERATIONS,
  derivePasswordHash,
  hashPassword,
  randomBytes,
  SALT_BYTES,
  verifyPassword,
} from "./password";
import { DEFAULT_LOGIN_LIMITS, LoginRateLimiter, assertLoginAllowed } from "./rate-limit";
import { REFRESH_TTL_MS, issueRefreshToken, revokeRefreshFamily, rotateRefreshToken, type IssuedRefresh } from "./refresh";
import { normaliseEmail, publicUser, type AuthStore, type PublicUser } from "./store";
import {
  AuthError,
  signAccessToken,
  verifyAccessToken,
  type AccessClaims,
  type SignedAccessToken,
  type TokenConfig,
} from "./tokens";

export interface AuthServiceOptions {
  store: AuthStore;
  tokens: TokenConfig;
  /** Mixed into every password hash. Never stored, never logged. */
  pepper: string;
  iterations?: number;
  minIterations?: number;
  limiter?: LoginRateLimiter;
  refreshTtlMs?: number;
  now?: () => number;
}

export interface AuthSession {
  access: SignedAccessToken;
  refresh: IssuedRefresh;
  user: PublicUser;
}

export class AuthService {
  private readonly store: AuthStore;
  private readonly tokens: TokenConfig;
  private readonly pepper: string;
  private readonly iterations: number;
  private readonly minIterations: number;
  private readonly limiter: LoginRateLimiter;
  private readonly refreshTtlMs: number;
  private readonly now: () => number;

  constructor(options: AuthServiceOptions) {
    if (!options.pepper) {
      throw new Error("PASSWORD_PEPPER is required before sign-in can be enabled.");
    }
    this.store = options.store;
    this.tokens = options.tokens;
    this.pepper = options.pepper;
    this.iterations = options.iterations ?? DEFAULT_ITERATIONS;
    this.minIterations = options.minIterations ?? MIN_ACCEPTED_ITERATIONS;
    this.now = options.now ?? (() => Date.now());
    this.limiter = options.limiter ?? new LoginRateLimiter(DEFAULT_LOGIN_LIMITS, this.now);
    this.refreshTtlMs = options.refreshTtlMs ?? REFRESH_TTL_MS;
  }

  async login(input: { email: string; password: string; ip: string }): Promise<AuthSession> {
    const now = this.now();
    const email = normaliseEmail(input.email);

    // Count before hashing so a flood cannot buy CPU with bogus attempts.
    assertLoginAllowed(this.limiter.attempt({ account: email, ip: input.ip }));

    const user = await this.store.findUserByEmail(email);
    if (!user) {
      // Spend the same time as a real verification, so an unknown address is
      // not distinguishable from a wrong password.
      await derivePasswordHash(input.password, randomBytes(SALT_BYTES), this.pepper, this.iterations);
      throw invalidCredentials();
    }
    if (user.disabledAt !== null) throw invalidCredentials();

    const verdict = await verifyPassword(input.password, user.passwordHash, this.pepper, {
      targetIterations: this.iterations,
      minIterations: this.minIterations,
    });
    if (!verdict.ok) throw invalidCredentials();

    // Behind-the-scenes upgrade when the cost target moves up.
    if (verdict.needsRehash) {
      const rehashed = await hashPassword(input.password, this.pepper, {
        iterations: this.iterations,
        minIterations: this.minIterations,
      });
      await this.store.updatePasswordHash(user.id, rehashed, now);
    }

    this.limiter.resetAccount(email);
    return this.issue(publicUser(user), now);
  }

  async refresh(token: string | null | undefined): Promise<AuthSession> {
    const now = this.now();
    const rotated = await rotateRefreshToken(this.store, token, now, { ttlMs: this.refreshTtlMs });
    const user = await this.store.getUser(rotated.record.userId);
    if (!user || user.disabledAt !== null) {
      await this.store.revokeFamily(rotated.record.familyId, now);
      throw new AuthError("invalid_credentials", "This account can no longer sign in.", 401);
    }
    const access = await signAccessToken(this.tokens, { sub: user.id, role: user.role });
    return { access, refresh: rotated, user: publicUser(user) };
  }

  async logout(token: string | null | undefined): Promise<number> {
    return revokeRefreshFamily(this.store, token, this.now());
  }

  /** Verify an access token. Throws `AuthError` with a specific code. */
  async authenticate(token: string | null | undefined): Promise<AccessClaims> {
    return verifyAccessToken(this.tokens, token);
  }

  /** The account behind a verified token, for `/auth/me`. */
  async profile(userId: string): Promise<PublicUser> {
    const user = await this.store.getUser(userId);
    if (!user || user.disabledAt !== null) {
      throw new AuthError("token_invalid", "This account can no longer sign in.", 401);
    }
    return publicUser(user);
  }

  private async issue(user: PublicUser, now: number): Promise<AuthSession> {
    const access = await signAccessToken(this.tokens, { sub: user.id, role: user.role });
    const refresh = await issueRefreshToken(this.store, { userId: user.id, now, ttlMs: this.refreshTtlMs });
    return { access, refresh, user };
  }
}

function invalidCredentials(): AuthError {
  return new AuthError("invalid_credentials", "That email and password do not match.", 401);
}
