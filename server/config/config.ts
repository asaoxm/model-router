import { z } from "zod";
import { DEFAULT_ENERGY_TABLE } from "../bench/stats/energy";

/**
 * One config precedence everywhere: environment, then file (or KV config:*),
 * then defaults. Validated by Zod at load; a bad value fails loudly instead of
 * silently falling back.
 */

export const configSchema = z.object({
  runtime: z.enum(["local", "worker"]).default("local"),
  auth: z.object({
    adminToken: z.string().min(8).nullable().default(null),
    /** Workers must refuse /admin/* when neither Access nor a token is configured. */
    behindAccess: z.boolean().default(false),
    /** HS256 signing secret, at least 32 UTF-8 bytes. Null keeps the legacy token path only. */
    jwtSecret: z.string().nullable().default(null),
    /** Retained only to verify tokens signed before a rotation. */
    jwtSecretPrevious: z.string().nullable().default(null),
    jwtIssuer: z.string().min(1).default("modelrouter"),
    jwtAudience: z.string().min(1).default("modelrouter-admin"),
    jwtKid: z.string().min(1).default("k1"),
    /** PBKDF2 pepper; losing it invalidates every stored hash by design. */
    passwordPepper: z.string().nullable().default(null),
    passwordIterations: z.number().int().min(100_000).max(4_000_000).default(600_000),
    accessTtlSeconds: z.number().int().min(60).max(3_600).default(900),
    refreshTtlDays: z.number().int().min(1).max(30).default(7),
    /** The one address people reach this gateway by from outside, such as a tunnel. Only its pages may sign in. */
    publicOrigin: z.string().refine((value) => URL.canParse(value) && new URL(value).protocol === "https:" && new URL(value).origin === value, "Use an https address without a path.").nullable().default(null),
  })
    .default({
      adminToken: null,
      behindAccess: false,
      jwtSecret: null,
      jwtSecretPrevious: null,
      jwtIssuer: "modelrouter",
      jwtAudience: "modelrouter-admin",
      jwtKid: "k1",
      passwordPepper: null,
      passwordIterations: 600_000,
      accessTtlSeconds: 900,
      refreshTtlDays: 7,
      publicOrigin: null,
    }),
  logging: z
    .object({
      prompts: z.boolean().default(false),
      retentionDays: z.number().int().min(1).max(365).nullable().default(30),
    })
    .default({ prompts: false, retentionDays: 30 }),
  limits: z
    .object({
      requestsPerMinute: z.number().int().min(1).max(100_000).nullable().default(null),
      monthlyCapUsd: z.number().positive().nullable().default(null),
    })
    .default({ requestsPerMinute: null, monthlyCapUsd: null }),
  probes: z
    .object({
      enabled: z.boolean().default(false),
      dailyBudgetUsd: z.number().min(0).default(0),
      includePaid: z.boolean().default(false),
    })
    .default({ enabled: false, dailyBudgetUsd: 0, includePaid: false }),
  bench: z
    .object({
      stepItems: z.number().int().min(1).max(500).default(20),
      outputLimitBytes: z.number().int().min(1_024).max(1_000_000).default(32_768),
      codeExecEnabled: z.boolean().default(false),
      hfToken: z.string().nullable().default(null),
      /** Versioned estimate table: Wh per 1k tokens by model size class. */
      energy: z
        .object({
          tableVersion: z.string().min(1).default(DEFAULT_ENERGY_TABLE.version),
          whPer1kTokens: z.record(z.string(), z.number().nonnegative()).default({}),
        })
        .default({ tableVersion: DEFAULT_ENERGY_TABLE.version, whPer1kTokens: {} }),
    })
    .default({
      stepItems: 20,
      outputLimitBytes: 32_768,
      codeExecEnabled: false,
      hfToken: null,
      energy: { tableVersion: DEFAULT_ENERGY_TABLE.version, whPer1kTokens: {} },
    }),
}).superRefine((cfg, ctx) => {
  if (cfg.runtime === "local" && cfg.auth.passwordIterations < 210_000) {
    ctx.addIssue({
      code: "custom",
      path: ["auth", "passwordIterations"],
      message: "Local runtime requires at least 210,000 PBKDF2 iterations.",
    });
  }
});

export type Config = z.infer<typeof configSchema>;

export const CONFIG_DEFAULTS: Config = configSchema.parse({});

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] };

export function loadConfig(input: { env?: Record<string, string | undefined>; file?: unknown } = {}): Config {
  const fileConfig = input.file as DeepPartial<Config> | undefined;
  const envConfig = envToConfig(input.env ?? {});
  const merged = deepMerge(deepMerge(CONFIG_DEFAULTS, fileConfig), envConfig);
  if (
    merged.runtime === "worker" &&
    envConfig.auth?.passwordIterations === undefined &&
    fileConfig?.auth?.passwordIterations === undefined
  ) {
    merged.auth = { ...merged.auth, passwordIterations: 100_000 };
  }
  const parsed = configSchema.safeParse(merged);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`Invalid configuration at ${issue?.path.join(".") || "root"}: ${issue?.message ?? "unknown error"}`);
  }
  return parsed.data;
}

/** Environment wins over the file and over defaults. */
export function envToConfig(env: Record<string, string | undefined>): DeepPartial<Config> {
  const result: DeepPartial<Config> = {};
  const runtime = pick(env, "MODELROUTER_RUNTIME");
  if (runtime) result.runtime = runtime === "worker" ? "worker" : "local";

  const adminToken = pick(env, "ADMIN_TOKEN");
  const behindAccess = pick(env, "ADMIN_BEHIND_ACCESS");
  const jwtSecret = pick(env, "JWT_SECRET");
  const jwtSecretPrevious = pick(env, "JWT_SECRET_PREVIOUS");
  const jwtIssuer = pick(env, "JWT_ISSUER");
  const jwtAudience = pick(env, "JWT_AUDIENCE");
  const jwtKid = pick(env, "JWT_KID");
  const passwordPepper = pick(env, "PASSWORD_PEPPER");
  const passwordIterations = pick(env, "PASSWORD_ITERATIONS");
  const accessTtlSeconds = pick(env, "ACCESS_TOKEN_TTL_SECONDS");
  const refreshTtlDays = pick(env, "REFRESH_TOKEN_TTL_DAYS");
  const publicOrigin = pick(env, "PUBLIC_ORIGIN");
  const authEnv = {
    adminToken,
    behindAccess,
    jwtSecret,
    jwtSecretPrevious,
    jwtIssuer,
    jwtAudience,
    jwtKid,
    passwordPepper,
    passwordIterations,
    accessTtlSeconds,
    refreshTtlDays,
    publicOrigin,
  };
  if (Object.values(authEnv).some((value) => value !== undefined)) {
    result.auth = {
      ...(adminToken ? { adminToken } : {}),
      ...(publicOrigin ? { publicOrigin } : {}),
      ...(behindAccess !== undefined ? { behindAccess: parseBoolean("ADMIN_BEHIND_ACCESS", behindAccess) } : {}),
      ...(jwtSecret ? { jwtSecret } : {}),
      ...(jwtSecretPrevious ? { jwtSecretPrevious } : {}),
      ...(jwtIssuer ? { jwtIssuer } : {}),
      ...(jwtAudience ? { jwtAudience } : {}),
      ...(jwtKid ? { jwtKid } : {}),
      ...(passwordPepper ? { passwordPepper } : {}),
      ...(passwordIterations ? { passwordIterations: parseNumber("PASSWORD_ITERATIONS", passwordIterations) } : {}),
      ...(accessTtlSeconds ? { accessTtlSeconds: parseNumber("ACCESS_TOKEN_TTL_SECONDS", accessTtlSeconds) } : {}),
      ...(refreshTtlDays ? { refreshTtlDays: parseNumber("REFRESH_TOKEN_TTL_DAYS", refreshTtlDays) } : {}),
    };
  }

  const prompts = pick(env, "LOG_PROMPTS");
  const retention = pick(env, "RETENTION_DAYS");
  if (prompts !== undefined || retention !== undefined) {
    result.logging = {
      ...(prompts !== undefined ? { prompts: parseBoolean("LOG_PROMPTS", prompts) } : {}),
      ...(retention !== undefined ? { retentionDays: retention === "off" ? null : parseNumber("RETENTION_DAYS", retention) } : {}),
    };
  }

  const rpm = pick(env, "RATE_LIMIT_PER_MIN");
  const cap = pick(env, "MONTHLY_CAP_USD");
  if (rpm || cap) {
    result.limits = {
      ...(rpm ? { requestsPerMinute: parseNumber("RATE_LIMIT_PER_MIN", rpm) } : {}),
      ...(cap ? { monthlyCapUsd: parseNumber("MONTHLY_CAP_USD", cap) } : {}),
    };
  }

  const probeEnabled = pick(env, "PROBE_ENABLED");
  const probeBudget = pick(env, "PROBE_DAILY_BUDGET_USD");
  const probePaid = pick(env, "PROBE_INCLUDE_PAID");
  if (probeEnabled !== undefined || probeBudget !== undefined || probePaid !== undefined) {
    result.probes = {
      ...(probeEnabled !== undefined ? { enabled: parseBoolean("PROBE_ENABLED", probeEnabled) } : {}),
      ...(probeBudget !== undefined ? { dailyBudgetUsd: parseNumber("PROBE_DAILY_BUDGET_USD", probeBudget) } : {}),
      ...(probePaid !== undefined ? { includePaid: parseBoolean("PROBE_INCLUDE_PAID", probePaid) } : {}),
    };
  }

  const stepItems = pick(env, "BENCH_STEP_ITEMS");
  const codeExec = pick(env, "CODE_EXEC_ENABLED");
  const hfToken = pick(env, "HF_TOKEN");
  if (stepItems || codeExec !== undefined || hfToken) {
    result.bench = {
      ...(stepItems ? { stepItems: parseNumber("BENCH_STEP_ITEMS", stepItems) } : {}),
      ...(codeExec !== undefined ? { codeExecEnabled: parseBoolean("CODE_EXEC_ENABLED", codeExec) } : {}),
      ...(hfToken ? { hfToken } : {}),
    };
  }

  return result;
}

/**
 * Items per benchmark step from the runtime's actual limits.
 * Workers Free: 50 external subrequests per invocation, so 20 items is
 * judge-safe. Paid allows larger steps (still bounded by CPU per finalization).
 */
export function benchStepItems(runtime: "local" | "worker", plan: "free" | "paid" = "free"): number {
  if (runtime === "local") return 100;
  return plan === "free" ? 20 : 200;
}

function deepMerge<T>(base: T, override: DeepPartial<T> | undefined): T {
  if (!override) return base;
  if (typeof base !== "object" || base === null || Array.isArray(base)) return override as T;
  const output: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [key, value] of Object.entries(override as Record<string, unknown>)) {
    if (value === undefined) continue;
    const current = output[key];
    output[key] =
      value && typeof value === "object" && !Array.isArray(value) && current && typeof current === "object" && !Array.isArray(current)
        ? deepMerge(current, value as DeepPartial<typeof current>)
        : value;
  }
  return output as T;
}

function pick(env: Record<string, string | undefined>, key: string): string | undefined {
  const value = env[key];
  return value === undefined || value === "" ? undefined : value;
}

function parseBoolean(key: string, value: string): boolean {
  if (["1", "true", "yes", "on"].includes(value.toLowerCase())) return true;
  if (["0", "false", "no", "off"].includes(value.toLowerCase())) return false;
  throw new Error(`Invalid configuration at ${key}: expected a boolean.`);
}

function parseNumber(key: string, value: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`Invalid configuration at ${key}: expected a number.`);
  return parsed;
}
