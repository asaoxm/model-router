import { describe, expect, it } from "vitest";
import { benchStepItems, CONFIG_DEFAULTS, envToConfig, loadConfig } from "./config";

describe("config precedence", () => {
  it("uses safe defaults", () => {
    const config = loadConfig();
    expect(config.runtime).toBe("local");
    expect(config.logging.prompts).toBe(false);
    expect(config.probes.enabled).toBe(false);
    expect(config.bench.stepItems).toBe(20);
    expect(config.auth.adminToken).toBeNull();
  });

  it("lets the file override defaults and the environment override the file", () => {
    const config = loadConfig({
      file: { logging: { prompts: true, retentionDays: 90 }, limits: { monthlyCapUsd: 5 } },
      env: { LOG_PROMPTS: "false", MONTHLY_CAP_USD: "12.5" },
    });
    expect(config.logging.prompts).toBe(false);
    expect(config.logging.retentionDays).toBe(90);
    expect(config.limits.monthlyCapUsd).toBe(12.5);
  });

  it("merges nested partials without wiping siblings", () => {
    const config = loadConfig({ file: { bench: { codeExecEnabled: true } }, env: { BENCH_STEP_ITEMS: "40" } });
    expect(config.bench.codeExecEnabled).toBe(true);
    expect(config.bench.stepItems).toBe(40);
    expect(config.bench.outputLimitBytes).toBe(CONFIG_DEFAULTS.bench.outputLimitBytes);
  });

  it("parses booleans, 'off' retention, and the runtime", () => {
    const config = loadConfig({
      env: { MODELROUTER_RUNTIME: "worker", LOG_PROMPTS: "1", RETENTION_DAYS: "off", ADMIN_TOKEN: "secret-token" },
    });
    expect(config.runtime).toBe("worker");
    expect(config.logging.prompts).toBe(true);
    expect(config.logging.retentionDays).toBeNull();
    expect(config.auth.adminToken).toBe("secret-token");
  });

  it("fails loudly instead of silently falling back", () => {
    expect(() => loadConfig({ env: { RATE_LIMIT_PER_MIN: "fast" } })).toThrow(/RATE_LIMIT_PER_MIN/);
    expect(() => loadConfig({ env: { LOG_PROMPTS: "maybe" } })).toThrow(/LOG_PROMPTS/);
    expect(() => loadConfig({ file: { bench: { stepItems: 0 } } })).toThrow(/bench.stepItems/);
  });

  it("reads no unrelated environment variables", () => {
    expect(envToConfig({ PATH: "/usr/bin", HOME: "/root" })).toEqual({});
  });
});

describe("worker step size", () => {
  it("keeps Workers Free judge-safe and local larger", () => {
    expect(benchStepItems("worker", "free")).toBe(20);
    expect(benchStepItems("worker", "paid")).toBe(200);
    expect(benchStepItems("local")).toBe(100);
  });
});
