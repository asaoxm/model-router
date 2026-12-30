import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  timeout: 45_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : [["list"]],
  use: { trace: "on-first-retry" },
  projects: [
    {
      name: "console",
      testDir: "./e2e",
      testIgnore: ["landing/**"],
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1280, height: 900 },
        baseURL: "http://127.0.0.1:3000",
      },
    },
    {
      name: "landing",
      testDir: "./e2e/landing",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1280, height: 900 },
        baseURL: "http://127.0.0.1:4321",
      },
    },
  ],
  // A test against a server that already runs does not need the demo servers.
  webServer: process.env.E2E_NO_SERVER ? [] : [
    {
      command: "npm run dev",
      env: { NEXT_PUBLIC_USE_MOCKS: "true" },
      url: "http://127.0.0.1:3000",
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    {
      command: "npm run build:web && npm run preview --prefix apps/web",
      url: "http://127.0.0.1:4321",
      reuseExistingServer: !process.env.CI,
      timeout: 240_000,
    },
  ],
});
