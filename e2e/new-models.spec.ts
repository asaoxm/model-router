import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

/**
 * The daily check on a real gateway, with the real public lists. Give the server a CATALOG_WATCH_DIR of its own.
 *
 *   E2E_NO_SERVER=1 GUIDE_E2E_URL=http://127.0.0.1:3055 AUTH_EMAIL=… AUTH_PASSWORD=… npx playwright test e2e/new-models.spec.ts --workers=1
 */
const origin = process.env.GUIDE_E2E_URL;
test.skip(!origin, "Set GUIDE_E2E_URL to a local gateway with an account.");

test("checks now, goes back, and works at every size", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(`${origin}/control?next=/dashboard/models`);
  await page.getByLabel("Email").fill(process.env.AUTH_EMAIL!);
  await page.locator("input[type=password]").fill(process.env.AUTH_PASSWORD!);
  await page.locator("input[type=password]").press("Enter");
  await page.waitForURL(/dashboard\/models/);
  await expect(page.getByRole("heading", { name: "New models" })).toBeVisible();
  await page.getByRole("button", { name: "Check now" }).click();
  await expect(page.getByText("The model list is up to date.")).toBeVisible({ timeout: 90_000 });
  await expect(page.getByText("Checked just now.")).toBeVisible();
  for (const mode of ["light", "dark"] as const) for (const width of [390, 720, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate((value) => window.localStorage.setItem("mr.theme", JSON.stringify({ mode: value, seed: "blue" })), mode);
    await page.reload();
    await expect(page.getByRole("heading", { name: "New models" })).toBeVisible();
    await page.getByText("About these checks").click();
    await expect(page.getByRole("switch", { name: /Check every day/ })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: `e2e/__screenshots__/new-models-${mode}-${width}.png`, fullPage: true });
    const { violations } = await new AxeBuilder({ page }).disableRules(["label-content-name-mismatch"]).analyze();
    expect(violations.filter(({ impact }) => impact === "serious" || impact === "critical").map(({ id, nodes }) => [id, nodes[0]?.html])).toEqual([]);
  }
  const back = page.getByRole("button", { name: "Go back to the previous list" });
  await back.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("The previous list is back. The daily check is off.")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/The daily check is off\./).first()).toBeVisible();
});
