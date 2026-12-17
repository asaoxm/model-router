/**
 * Demo mode. Testing only.
 *
 * The credentials exist only in the environment at runtime. The login page
 * fetches them from an endpoint that returns 404 unless demo mode is fully
 * configured, so nothing is compiled into a bundle and a production build
 * cannot accidentally ship a working password.
 */

export interface DemoEnvironment {
  [key: string]: string | undefined;
}

export interface DemoCredentials {
  email: string;
  password: string;
}

export type DemoStatus =
  | { enabled: false; reason: "off" | "incomplete" }
  | { enabled: true; credentials: DemoCredentials; warning: string };

export function readDemoStatus(env: DemoEnvironment): DemoStatus {
  if (env.DEMO_MODE !== "true") return { enabled: false, reason: "off" };
  const email = env.DEMO_EMAIL?.trim() ?? "";
  const password = env.DEMO_PASSWORD ?? "";
  if (!email || !password) return { enabled: false, reason: "incomplete" };
  return {
    enabled: true,
    credentials: { email, password },
    warning:
      "DEMO_MODE is ON: a fixed demo account can sign in. Never leave this enabled in production.",
  };
}

/**
 * Refuse to start rather than serve a demo account in production. The override
 * exists for throwaway preview deployments and must be explicit.
 */
export function assertDemoStartupSafe(env: DemoEnvironment): DemoStatus {
  const status = readDemoStatus(env);
  if (!status.enabled) return status;
  if ((env.ENVIRONMENT ?? "").toLowerCase() === "production" && env.ALLOW_DEMO_IN_PROD !== "true") {
    throw new Error(
      "Refusing to start: DEMO_MODE=true in production. Set ALLOW_DEMO_IN_PROD=true only for a disposable deployment.",
    );
  }
  return status;
}

/** 404 body for the credentials endpoint when demo mode is off. */
export const DEMO_UNAVAILABLE = {
  error: {
    message: "Demo mode is not enabled.",
    type: "invalid_request_error",
    code: "not_found",
  },
} as const;
