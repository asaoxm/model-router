import { test, expect } from "@playwright/test";

async function ready(page: import("@playwright/test").Page, route: string) {
  await page.goto(route);
  await page.waitForLoadState("networkidle");
  await expect(page.locator("main")).toBeVisible();
}

test("command palette reaches pages, models, and actions", async ({ page }) => {
  // "/" is the marketing page; the palette belongs to the console shell.
  await ready(page, "/dashboard");
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("textbox", { name: "Search or jump to" })).toBeVisible();
  await page.keyboard.type("routing");
  await page.getByRole("option", { name: /Routing/ }).first().click();
  await expect(page).toHaveURL(/\/dashboard\/routing$/);
  await expect(page.getByRole("heading", { name: /How should requests be handled/ })).toBeVisible();
});

test("models filter from the URL, open a detail sheet, and test a provider", async ({ page }) => {
  await ready(page, "/dashboard/models?free=1");
  await expect(page.getByRole("button", { name: "Free" })).toHaveAttribute("aria-pressed", "true");

  const firstRow = page.locator('[role="row"][aria-rowindex]').nth(1);
  await expect(firstRow).toBeVisible();
  await firstRow.click();

  const sheet = page.getByRole("dialog");
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText("Providers for this model")).toBeVisible();

  await sheet.getByRole("button", { name: "Test" }).first().click();
  await expect(sheet.getByText(/1 token from/)).toBeVisible({ timeout: 15_000 });

  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/free=1/);
});

test("playground streams a reply and explains the routing decision", async ({ page }) => {
  await ready(page, "/dashboard/playground");
  await page.locator("#playground-composer").fill("Explain CORS in two sentences.");
  await page.getByRole("button", { name: "Send" }).click();

  await expect(page.getByText(/CORS is a browser rule/)).toBeVisible({ timeout: 20_000 });
  const why = page.getByRole("button", { name: "Why this model?" });
  await expect(why).toBeVisible({ timeout: 20_000 });
  // The streamed text must survive the final state update.
  await expect(page.getByText(/CORS is a browser rule/)).toBeVisible();
  await why.click();

  const sheet = page.getByRole("dialog");
  await expect(sheet.getByText("Chosen")).toBeVisible();
  await expect(sheet.getByText("If that fails, try in order")).toBeVisible();
  await expect(sheet.getByText("Nothing was sent to a model")).toBeVisible();
});

test("playground compares two models and can stop a reply", async ({ page }) => {
  await ready(page, "/dashboard/playground");
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  await expect(page.getByRole("button", { name: /Model: Cheapest/ })).toBeVisible();

  await page.locator("#playground-composer").fill("Say hi");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText(/Hi! I.m the playground.s mock responder/).first()).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByRole("button", { name: "Copy reply" })).toHaveCount(2);
});

test("routing presets save with undo, and test routing explains a decision", async ({ page }) => {
  await ready(page, "/dashboard/routing");
  await page.getByRole("button", { name: /Cheapest/ }).first().click();
  await expect(page.getByRole("status").filter({ hasText: "Switched to Cheapest" })).toBeVisible();

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("button", { name: /Balanced/ }).first()).toHaveAttribute("aria-pressed", "true");

  await page.getByRole("button", { name: "Test routing" }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: "Run" }).click();
  await expect(sheet.getByText("Chosen")).toBeVisible({ timeout: 15_000 });
  await expect(sheet.getByText("Filtered out")).toBeVisible();
});

test("advanced routing validates YAML before saving", async ({ page }) => {
  await ready(page, "/dashboard/routing");
  await page.getByRole("radio", { name: "Advanced" }).click();
  await expect(page.getByRole("button", { name: "Apply and save" })).toBeVisible();

  const editor = page.locator(".cm-content");
  await expect(editor).toBeVisible({ timeout: 15_000 });
  await editor.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("preset: [not: valid");
  await page.getByRole("button", { name: "Apply and save" }).click();
  await expect(page.locator("p.text-error").first()).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole("status").filter({ hasText: "YAML applied" })).toHaveCount(0);
});

test("activity lists requests, opens detail, and exports CSV", async ({ page }) => {
  await ready(page, "/dashboard/activity");
  const rows = page.locator('[role="row"][aria-rowindex]');
  await expect(rows.nth(1)).toBeVisible();
  await rows.nth(1).click();

  await expect(page).toHaveURL(/\/dashboard\/activity\/req_/);
  await expect(page.getByRole("heading", { name: "Attempts" })).toBeVisible();
  await expect(page.getByText(/Prompts aren.t stored|Prompt/)).toBeVisible();

  await page.goto("/dashboard/activity");
  await page.waitForLoadState("networkidle");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export CSV" }).click();
  expect((await download).suggestedFilename()).toMatch(/modelrouter-activity-.*\.csv/);
});

test("live activity polls without losing filters", async ({ page }) => {
  await ready(page, "/dashboard/activity?range=1h");
  await page.getByRole("switch", { name: "Live" }).click();
  await expect(page.getByText("Live", { exact: false }).last()).toBeVisible();
  await expect(page).toHaveURL(/range=1h/);
});

test("settings changes theme, color, and privacy toggles", async ({ page }) => {
  await ready(page, "/dashboard/settings/appearance");
  await page.getByRole("radio", { name: "Dark" }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);

  await page.getByRole("radio", { name: "Teal" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-seed", "teal");

  await page.goto("/dashboard/settings/data-and-privacy");
  await page.waitForLoadState("networkidle");
  const storePrompts = page.getByRole("switch", { name: /Save prompts and responses/ });
  await expect(storePrompts).toHaveAttribute("aria-checked", "false");
  await storePrompts.click();
  await expect(storePrompts).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("status").filter({ hasText: "Prompt storage on" })).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(storePrompts).toHaveAttribute("aria-checked", "false");
});

test("providers section shows key entry locally and wrangler secrets on Workers", async ({ page }) => {
  await ready(page, "/dashboard/settings/providers");
  await expect(page.getByRole("button", { name: "Add key" }).first()).toBeVisible();

  await page.evaluate(async () => {
    await fetch("/admin/api/dev/runtime", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ runtime: "worker" }),
    });
    // Worker mode requires an admin session before the console renders.
    await fetch("/admin/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "test-admin-token" }),
    });
  });
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(page.getByText(/keys live in Worker secrets/i)).toBeVisible();
  await expect(page.getByText(/wrangler secret put/).first()).toBeVisible();
});

test("access keys are created and shown once", async ({ page }) => {
  await ready(page, "/dashboard/settings/access-keys");
  await page.getByRole("button", { name: "Create key" }).click();
  await page.getByLabel("Name").fill("CI runner");
  await page.getByRole("dialog").getByRole("button", { name: "Create key" }).click();

  await expect(page.getByText("Copy this key now")).toBeVisible();
  await expect(page.getByRole("dialog").locator("code")).toContainText("mr_live_");
});

test("first run completes in three steps", async ({ page }) => {
  await ready(page, "/dashboard/welcome");
  await expect(page.getByText(/Ollama found/)).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();

  await expect(page.getByText("How should requests be handled by default?")).toBeVisible();
  await page.getByRole("button", { name: /Fastest/ }).click();
  await page.getByRole("button", { name: "Continue" }).click();

  await page.getByRole("button", { name: "Send test message" }).click();
  // The test message is "Say hello", so the demo gateway answers with its greeting.
  await expect(page.getByText(/mock responder/)).toBeVisible({ timeout: 25_000 });
  await expect(page.getByText(/Gateway: Local/)).toBeVisible();
  await page.getByRole("button", { name: "Go to Home" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
});

test("benchmark task set radio group moves with arrow keys", async ({ page }) => {
  await ready(page, "/dashboard/benchmarks/new");
  const radios = page.getByRole("radio");
  await expect(radios).toHaveCount(2);

  await radios.first().focus();
  await page.keyboard.press("ArrowDown");
  await expect(radios.nth(1)).toBeFocused();
  await expect(radios.nth(1)).toHaveAttribute("aria-checked", "true");
  await expect(radios.first()).toHaveAttribute("aria-checked", "false");

  // Arrows wrap at both ends; Home and End jump to the first and last option.
  await page.keyboard.press("ArrowDown");
  await expect(radios.first()).toBeFocused();
  await page.keyboard.press("End");
  await expect(radios.nth(1)).toBeFocused();
  await page.keyboard.press("Home");
  await expect(radios.first()).toBeFocused();
  await expect(radios.first()).toHaveAttribute("aria-checked", "true");

  // Only the selected option is in the tab order.
  await expect(radios.first()).toHaveAttribute("tabindex", "0");
  await expect(radios.nth(1)).toHaveAttribute("tabindex", "-1");
});

test("compact screens use the bottom navigation", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  // "/" is the marketing page; the bottom navigation belongs to the console shell.
  await ready(page, "/dashboard");
  const nav = page.locator('nav[aria-label="Primary"]').last();
  await expect(nav).toBeVisible();
  await nav.getByRole("link", { name: "Models" }).click();
  await expect(page).toHaveURL(/\/dashboard\/models/);
  await expect(page.getByRole("link", { name: "Models" })).toHaveAttribute("aria-current", "page");
});

test("head-to-head wizard creates a judged pairwise run", async ({ page }) => {
  await ready(page, "/dashboard/benchmarks/new");
  await page.getByRole("radio").first().click();
  await page.getByRole("button", { name: "Continue" }).click();

  const add = page.getByRole("button", { name: "Add", exact: true });
  await add.first().click();
  await add.first().click();

  const toggle = page.getByRole("switch", { name: /head to head/i });
  await expect(toggle).toBeEnabled();
  await toggle.click();

  // A third candidate leaves the mode with nowhere to go, so it is switched off.
  await add.first().click();
  await expect(toggle).toBeDisabled();
  await page.getByRole("button", { name: "Remove" }).last().click();
  await expect(toggle).toBeEnabled();
  await expect(toggle).toBeChecked();

  await page.getByLabel("AI grader model").fill("mock/judge-model");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Start benchmark" }).click();

  await expect(page).toHaveURL(/\/dashboard\/benchmarks\/[^/]+$/);
  await expect(page.getByText("Head-to-head", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/^An AI grader picked a winner in both presentation orders/)).toBeVisible();
  await expect(page.getByText(/^No clear difference between|was clearly better/)).toBeVisible();
});
