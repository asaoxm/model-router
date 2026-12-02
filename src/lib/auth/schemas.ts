import { z } from "zod";

/**
 * Wire contract for the auth endpoints (`/admin/api/auth/*`).
 *
 * These live beside the token store rather than in `src/lib/api/schemas.ts`
 * because the console UI is frozen for this milestone; only the auth plumbing
 * is allowed to move.
 */

export const authUserSchema = z.object({
  id: z.string(),
  email: z.string(),
  role: z.enum(["admin", "member"]),
});
export type AuthUser = z.infer<typeof authUserSchema>;

/** A successful login/refresh. The refresh token itself is a cookie only. */
export const adminSessionSchema = z.object({
  authenticated: z.literal(true),
  tokenType: z.literal("Bearer"),
  accessToken: z.string().min(1),
  expiresIn: z.number(),
  expiresAt: z.number(),
  refreshExpiresAt: z.number(),
  user: authUserSchema,
});
export type AdminSession = z.infer<typeof adminSessionSchema>;

/** 404 body when demo mode is off; the login page treats it as "no demo". */
export const demoCredentialsSchema = z.object({
  enabled: z.literal(true),
  credentials: z.object({ email: z.string(), password: z.string() }),
  warning: z.string(),
});
export type DemoCredentials = z.infer<typeof demoCredentialsSchema>;
