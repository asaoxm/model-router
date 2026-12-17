/**
 * Access tokens: HS256 JWTs with `jose`, which runs on Web Crypto in both
 * Workers and Node.
 *
 * The secret is at least 32 bytes, the algorithm is pinned (so `alg: none` and
 * any downgrade are rejected), and rotation is supported through a previous
 * secret plus a key id in the header.
 *
 * Access tokens live 15 minutes and are delivered in JSON only; the refresh
 * token is the thing that gets a cookie. A stolen access token therefore cannot
 * outlive a coffee break.
 */
import { SignJWT, jwtVerify, errors as joseErrors, type JWTPayload } from "jose";

export const ACCESS_TTL_SECONDS = 15 * 60;
export const CLOCK_TOLERANCE_SECONDS = 10;
export const MIN_SECRET_BYTES = 32;
export const ACCESS_ALGORITHM = "HS256";

export type Role = "admin" | "member";

export type AuthErrorCode =
  | "token_missing"
  | "token_invalid"
  | "token_expired"
  | "token_audience"
  | "token_issuer"
  | "token_algorithm"
  | "token_not_yet_valid"
  | "not_configured"
  | "invalid_refresh"
  | "refresh_expired"
  | "refresh_reuse"
  | "refresh_revoked"
  | "rate_limited"
  | "invalid_credentials"
  | "invalid_request"
  | "csrf_rejected"
  | "demo_disabled"
  | "demo_forbidden";

export class AuthError extends Error {
  constructor(
    readonly code: AuthErrorCode,
    message: string,
    readonly status = 401,
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
    this.name = "AuthError";
  }
}

export interface TokenConfig {
  /** Current signing secret. UTF-8, >= 32 bytes. */
  secret: string;
  /** Retained only to verify tokens signed before a rotation. */
  previousSecret?: string | null;
  issuer: string;
  audience: string;
  /** Key id for the current secret, recorded in the JWT header. */
  kid: string;
  /** Key id for the previous secret. Defaults to `${kid}-previous`. */
  previousKid?: string;
  accessTtlSeconds?: number;
  clockToleranceSeconds?: number;
  nowSeconds?: () => number;
}

export interface AccessClaims {
  sub: string;
  role: Role;
  jti: string;
  kid: string;
  issuedAt: number;
  expiresAt: number;
}

export interface SignedAccessToken {
  token: string;
  expiresIn: number;
  expiresAt: number;
  kid: string;
}

const encoder = new TextEncoder();

export function assertTokenConfig(config: TokenConfig): void {
  const secretBytes = encoder.encode(config.secret);
  if (secretBytes.length < MIN_SECRET_BYTES) {
    throw new AuthError(
      "not_configured",
      `JWT_SECRET must be at least ${MIN_SECRET_BYTES} bytes; got ${secretBytes.length}.`,
      503,
    );
  }
  if (config.previousSecret && encoder.encode(config.previousSecret).length < MIN_SECRET_BYTES) {
    throw new AuthError("not_configured", `JWT_SECRET_PREVIOUS must be at least ${MIN_SECRET_BYTES} bytes.`, 503);
  }
  if (!config.issuer || !config.audience) {
    throw new AuthError("not_configured", "Token issuer and audience are required.", 503);
  }
  if (!config.kid) throw new AuthError("not_configured", "A key id (kid) is required.", 503);
}

function secretFor(config: TokenConfig): Uint8Array {
  return encoder.encode(config.secret);
}

function previousSecretFor(config: TokenConfig): Uint8Array | null {
  return config.previousSecret ? encoder.encode(config.previousSecret) : null;
}

function nowOf(config: TokenConfig): number {
  return config.nowSeconds ? config.nowSeconds() : Math.floor(Date.now() / 1_000);
}

export function newJti(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function signAccessToken(
  config: TokenConfig,
  input: { sub: string; role: Role; jti?: string },
): Promise<SignedAccessToken> {
  assertTokenConfig(config);
  if (!input.sub) throw new AuthError("invalid_credentials", "A subject is required.", 400);
  const ttl = config.accessTtlSeconds ?? ACCESS_TTL_SECONDS;
  const issuedAt = nowOf(config);
  const jti = input.jti ?? newJti();

  const token = await new SignJWT({ role: input.role })
    .setProtectedHeader({ alg: ACCESS_ALGORITHM, typ: "JWT", kid: config.kid })
    .setIssuer(config.issuer)
    .setAudience(config.audience)
    .setSubject(input.sub)
    .setJti(jti)
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + ttl)
    .sign(secretFor(config));

  return { token, expiresIn: ttl, expiresAt: (issuedAt + ttl) * 1_000, kid: config.kid };
}

export async function verifyAccessToken(
  config: TokenConfig,
  token: string | null | undefined,
): Promise<AccessClaims> {
  assertTokenConfig(config);
  if (!token) throw new AuthError("token_missing", "Sign in to continue.");

  const previous = previousSecretFor(config);
  const previousKid = config.previousKid ?? `${config.kid}-previous`;
  const candidates: { key: Uint8Array; kid: string }[] = [{ key: secretFor(config), kid: config.kid }];
  if (previous) candidates.push({ key: previous, kid: previousKid });

  let lastError: unknown = null;
  for (const candidate of candidates) {
    try {
      const headerKid = readKid(token);
      // A token signed with the other key is simply not our problem; skip it
      // without leaking which key was tried.
      if (headerKid && headerKid !== candidate.kid) continue;
      const { payload } = await jwtVerify(token, candidate.key, {
        algorithms: [ACCESS_ALGORITHM],
        issuer: config.issuer,
        audience: config.audience,
        clockTolerance: config.clockToleranceSeconds ?? CLOCK_TOLERANCE_SECONDS,
        currentDate: new Date(nowOf(config) * 1_000),
        requiredClaims: ["sub", "exp", "iat", "iss", "aud"],
      });
      return toClaims(payload, candidate.kid);
    } catch (error) {
      lastError = error;
    }
  }

  throw mapVerifyError(lastError);
}

function readKid(token: string): string | null {
  const [header] = token.split(".");
  if (!header) return null;
  try {
    const decoded = atob(header.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(header.length / 4) * 4, "="));
    const parsed = JSON.parse(decoded) as { kid?: unknown; alg?: unknown };
    if (typeof parsed.alg === "string" && parsed.alg.toUpperCase() === "NONE") {
      throw new AuthError("token_algorithm", "Unsigned tokens are not accepted.", 401);
    }
    return typeof parsed.kid === "string" ? parsed.kid : null;
  } catch (error) {
    if (error instanceof AuthError) throw error;
    return null;
  }
}

function toClaims(payload: JWTPayload, kid: string): AccessClaims {
  const role = payload.role === "admin" || payload.role === "member" ? payload.role : null;
  if (!payload.sub || !role || !payload.jti || typeof payload.iat !== "number" || typeof payload.exp !== "number") {
    throw new AuthError("token_invalid", "The access token is missing required claims.", 401);
  }
  return {
    sub: payload.sub,
    role,
    jti: payload.jti,
    kid,
    issuedAt: payload.iat,
    expiresAt: payload.exp,
  };
}

function mapVerifyError(error: unknown): AuthError {
  if (error instanceof AuthError) return error;
  const code = (error as { code?: string } | null)?.code;
  switch (code) {
    case "ERR_JWT_EXPIRED":
      return new AuthError("token_expired", "Your session expired. Sign in again.", 401);
    case "ERR_JWT_CLAIM_VALIDATION_FAILED": {
      const claim = (error as { claim?: string }).claim;
      if (claim === "iss") return new AuthError("token_issuer", "The token was issued by someone else.", 401);
      if (claim === "aud") return new AuthError("token_audience", "The token is for another audience.", 401);
      return new AuthError("token_invalid", "The access token is not valid.", 401);
    }
    case "ERR_JOSE_ALG_NOT_ALLOWED":
    case "ERR_JWS_SIGNATURE_VERIFICATION_FAILED":
      return new AuthError("token_algorithm", "The access token was signed with an unexpected algorithm.", 401);
    case "ERR_JWT_NBF":
      return new AuthError("token_not_yet_valid", "The access token is not valid yet.", 401);
    default:
      if (error instanceof joseErrors.JWSSignatureVerificationFailed) {
        return new AuthError("token_invalid", "The access token signature is not valid.", 401);
      }
      return new AuthError("token_invalid", "The access token is not valid.", 401);
  }
}

/** Read the expiry of a token without verifying it. Logging only; never trust it. */
export function peekExpiry(token: string): number | null {
  const [, payload] = token.split(".");
  if (!payload) return null;
  try {
    const decoded = JSON.parse(
      atob(payload.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(payload.length / 4) * 4, "=")),
    ) as { exp?: unknown };
    return typeof decoded.exp === "number" ? decoded.exp * 1_000 : null;
  } catch {
    return null;
  }
}
