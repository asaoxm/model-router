import AxeBuilder from "@axe-core/playwright";
import { test, expect } from "@playwright/test";

const MODES = ["light", "dark"] as const;
const WIDTHS = [390, 720, 1280, 1600];

for (const mode of MODES) {
  test.describe(`${mode} theme`, () => {
    test.use({ colorScheme: mode });

    test("has no serious accessibility violations", async ({ page }) => {
      await page.addInitScript((theme) => window.localStorage.setItem("mr.web.theme", theme), mode);
      await page.goto("/");
      await page.waitForLoadState("networkidle");
      await expect(page.locator("html")).toHaveClass(mode === "dark" ? /dark/ : /light/);

      const results = await new AxeBuilder({ page }).analyze();
      const serious = results.violations.filter(
        (violation) => violation.impact === "serious" || violation.impact === "critical",
      );
      expect(serious.map((violation) => `${violation.id}: ${violation.help}`), JSON.stringify(serious, null, 2)).toEqual(
        [],
      );
    });
  });
}

for (const mode of MODES) {
  for (const width of WIDTHS) {
    test.describe(`${mode} at ${width}px`, () => {
      test.use({ viewport: { width, height: 900 }, colorScheme: mode });

      test("screenshot", async ({ page }) => {
        await page.addInitScript((theme) => window.localStorage.setItem("mr.web.theme", theme), mode);
        await page.goto("/");
        await page.waitForLoadState("networkidle");
        await page.waitForTimeout(400);
        await page.screenshot({ path: `e2e/__screenshots__/landing-${mode}-${width}.png`, fullPage: true });
      });
    });
  }
}

test("theme toggle overrides the OS, in both directions, and survives a reload", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");

  const toggle = page.getByRole("button", { name: "Switch color theme" });
  await toggle.click();
  await expect(page.locator("html")).toHaveClass(/dark/);

  await page.reload();
  await expect(page.locator("html")).toHaveClass(/dark/);

  // An explicit light choice must beat a dark OS preference.
  await page.emulateMedia({ colorScheme: "dark" });
  await toggle.click();
  await expect(page.locator("html")).toHaveClass(/light/);
  await expect(page.locator("html")).not.toHaveClass(/dark/);

  await page.reload();
  await expect(page.locator("html")).toHaveClass(/light/);
  await expect(page.locator("html")).not.toHaveClass(/dark/);
});

test("reduced motion gets static states, not faster animations", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");

  await expect(page.locator(".graph__pulse")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Pause animation" })).toHaveCount(0);
  const decision = page.getByRole("group", { name: "Sample routing decision" });
  await expect(decision.getByText("Nothing was sent to a model.")).toBeVisible();

  const revealName = await page.locator("#demo").evaluate((element) => getComputedStyle(element).animationName);
  expect(revealName).toBe("none");
});

test("the sample decision reacts to the request shape", async ({ page }) => {
  await page.goto("/");

  await page.getByLabel("Has an image").check();
  await expect(page.getByText("A vision-capable large model")).toBeVisible();

  await page.getByLabel("Uses tools").check();
  await page.getByLabel("Has an image").uncheck();
  await expect(page.getByText(/Tools are required, so options without tool support/)).toBeVisible();
  const decision = page.getByRole("group", { name: "Sample routing decision" });
  await expect(decision.getByText("Nothing was sent to a model.")).toBeVisible();
});
