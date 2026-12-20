import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

/**
 * Router roadmap phases A–E (docs/router-roadmap.md): screenshots at three
 * widths in light and dark, plus an axe gate on the new states. Runs against
 * the demo (mock) gateway.
 */
const WIDTHS = [390, 720, 1280];

async function theme(page: Page, mode: "light" | "dark") {
  await page.addInitScript((value) => {
    window.localStorage.setItem("mr.theme", JSON.stringify({ mode: value, seed: "blue" }));
  }, mode);
}

async function ready(page: Page, route: string) {
  await page.goto(route);
  await page.waitForLoadState("networkidle");
  await expect(page.locator("main")).toBeVisible();
}

async function noSeriousViolations(page: Page, include?: string) {
  const builder = new AxeBuilder({ page }).disableRules(["label-content-name-mismatch"]);
  const results = await (include ? builder.include(include) : builder).analyze();
  const serious = results.violations.filter((violation) => violation.impact === "serious" || violation.impact === "critical");
  expect(serious.map((violation) => `${violation.id}: ${violation.help}`), JSON.stringify(serious, null, 2)).toEqual([]);
}

for (const mode of ["light", "dark"] as const) {
  for (const width of WIDTHS) {
    test.describe(`router roadmap, ${mode} at ${width}px`, () => {
      test.use({ viewport: { width, height: 900 }, colorScheme: mode });
      const shot = (name: string) => `e2e/__screenshots__/roadmap-${name}-${mode}-${width}.png`;
      const scan = width === 1280;

      test("routing simulator compares presets with what happened", async ({ page }) => {
        await theme(page, mode);
        await ready(page, "/dashboard/routing");
        const card = page.locator("section, div").filter({ has: page.getByRole("heading", { name: "Try presets on past requests" }) }).last();
        await page.getByRole("button", { name: "Run simulation" }).click();
        await expect(page.getByText("184 requests replayed")).toBeVisible();
        await expect(page.getByText("92% cheaper")).toBeVisible();
        await page.getByRole("heading", { name: "Try presets on past requests" }).scrollIntoViewIfNeeded();
        await page.screenshot({ path: shot("simulator") });
        if (scan) await noSeriousViolations(page);
        await expect(card).toBeVisible();
      });

      test("providers show a health sentence only when something is wrong", async ({ page }) => {
        await theme(page, mode);
        await ready(page, "/dashboard/settings/providers");
        const sentence = page.getByText("82% of 40 requests succeeded in the last 24 hours; median 910 ms.").first();
        await expect(sentence).toBeVisible();
        await sentence.scrollIntoViewIfNeeded();
        await page.screenshot({ path: shot("provider-health") });
        if (scan) await noSeriousViolations(page);
      });

      test("access keys carry a data rule and a default route", async ({ page }) => {
        await theme(page, mode);
        await ready(page, "/dashboard/settings/access-keys");
        await expect(page.getByText("Zero retention only · Auto: Cheap, then checked")).toBeVisible();
        await page.getByRole("button", { name: "Create key" }).click();
        const dialog = page.getByRole("dialog");
        await dialog.getByLabel("Name").fill("Support bot 2");
        await dialog.getByLabel("Monthly spending cap in USD (optional)").fill("abc");
        await dialog.getByRole("button", { name: "Create key" }).click();
        await expect(dialog.getByText("Enter the monthly cap in dollars")).toBeVisible();
        await dialog.getByLabel("Monthly spending cap in USD (optional)").fill("5");
        await expect(dialog.getByText("The data rule is a hard limit")).toBeVisible();
        await page.screenshot({ path: shot("key-dialog") });
        if (scan) await noSeriousViolations(page, '[role="dialog"]');
      });

      test("compare offers an AI grader that only suggests", async ({ page }) => {
        test.skip(width === 390, "Compare shows one column at a time on phones, so there is nothing to grade side by side.");
        await theme(page, mode);
        await ready(page, "/dashboard/playground");
        await page.getByRole("button", { name: "Compare", exact: true }).click();
        await page.locator("#playground-composer").fill("Say hi");
        await page.getByRole("button", { name: "Send" }).click();
        await expect(page.getByRole("button", { name: "Copy reply" })).toHaveCount(2, { timeout: 20_000 });
        await page.getByRole("button", { name: "Ask an AI grader" }).click();
        await expect(page.getByText(/AI grader suggests/)).toBeVisible();
        await expect(page.getByRole("button", { name: "Use this pick" })).toBeVisible();
        await page.screenshot({ path: shot("ai-grader") });
        if (scan) await noSeriousViolations(page);
      });
    });
  }
}
