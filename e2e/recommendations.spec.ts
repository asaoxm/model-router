import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

/**
 * Test routing against a real gateway, which the demo does not cover. It needs a running server and an account:
 *
 *   E2E_NO_SERVER=1 GUIDE_E2E_URL=http://127.0.0.1:3055 AUTH_EMAIL=… AUTH_PASSWORD=… npx playwright test e2e/recommendations.spec.ts
 */
const origin = process.env.GUIDE_E2E_URL;
const BUG = "In our Next.js app the login page sometimes logs users out after refresh. Find out why and fix it, then add a test.";

test.skip(!origin, "Set GUIDE_E2E_URL to a local gateway with an account.");

async function open(page: Page, mode: "light" | "dark") {
  await page.addInitScript((value) => {
    window.localStorage.setItem("mr.theme", JSON.stringify({ mode: value, seed: "blue" }));
  }, mode);
  await page.goto(`${origin}/control?next=/dashboard/routing`);
  await page.getByLabel("Email").fill(process.env.AUTH_EMAIL!);
  await page.locator("input[type=password]").fill(process.env.AUTH_PASSWORD!);
  await page.locator("input[type=password]").press("Enter");
  await page.waitForURL(/dashboard\/routing/);
  await page.getByRole("button", { name: "Test routing" }).first().click();
}

for (const mode of ["light", "dark"] as const) for (const width of [390, 720, 1280]) {
  test(`three picks, ${mode} at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await open(page, mode);
    const dialog = page.getByRole("dialog", { name: "Test routing" });
    await dialog.getByLabel("Sample prompt").fill(BUG);
    await dialog.getByRole("button", { name: "Run" }).click();
    await expect(dialog.getByRole("heading", { name: "Suggested models" })).toBeVisible({ timeout: 30_000 });
    await expect(dialog.getByText("Guessed from your text. Prices are for the whole task.")).toBeVisible();
    await dialog.getByRole("heading", { name: "Suggested models" }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: `e2e/__screenshots__/picks-${mode}-${width}.png` });

    if (width === 1280) {
      const { violations } = await new AxeBuilder({ page }).disableRules(["label-content-name-mismatch"]).include("[role=dialog]").analyze();
      expect(violations.filter(({ impact }) => impact === "serious" || impact === "critical").map(({ id }) => id)).toEqual([]);
      await dialog.getByRole("radio", { name: "Chat answer" }).click();
      await expect(dialog.getByText("Prices are for one answer.", { exact: true })).toBeVisible({ timeout: 30_000 });
      await page.screenshot({ path: `e2e/__screenshots__/picks-chat-${mode}-${width}.png` });
    }
  });
}
