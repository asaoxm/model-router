import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const ROUTES = [
  "/",
  "/dashboard/playground",
  "/dashboard/models",
  "/dashboard/routing",
  "/dashboard/activity",
  "/dashboard/welcome",
  "/dashboard/settings/providers",
  "/dashboard/settings/access-keys",
  "/dashboard/settings/appearance",
  "/dashboard/settings/data-and-privacy",
  "/dashboard/settings/about",
  "/dashboard/benchmarks",
  "/dashboard/benchmarks/new",
  "/dashboard/benchmarks/run_mock_smoke",
  "/dashboard/benchmarks/claims",
  "/control",
];

const MODES = ["light", "dark"] as const;

for (const mode of MODES) {
  test.describe(`${mode} theme`, () => {
    test.use({ colorScheme: mode === "dark" ? "dark" : "light" });

    for (const route of ROUTES) {
      test(`${route} renders without serious accessibility violations`, async ({ page }) => {
        await page.addInitScript((theme) => {
          window.localStorage.setItem("mr.theme", JSON.stringify({ mode: theme, seed: "blue" }));
        }, mode);

        await page.goto(route);
        await expect(page.locator("main")).toBeVisible();
        // Wait for the mock gateway so axe scans the loaded layout, not skeletons.
        await page.waitForLoadState("networkidle");
        await expect(page.locator("html")).toHaveClass(mode === "dark" ? /dark/ : /^(?!.*dark).*$/);
        // Entry fades blend a button with its background while they run; scan the settled page.
        await page.evaluate(() =>
          Promise.all(
            document
              .getAnimations()
              .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
              .map((animation) => animation.finished.catch(() => undefined)),
          ),
        );

        const results = await new AxeBuilder({ page })
          // Icon ligatures (`home`, `delete`) are glyphs, not visible words. Axe
          // reads the underlying text node and reports a false name mismatch.
          .disableRules(["label-content-name-mismatch"])
          .analyze();
        const serious = results.violations.filter(
          (violation) => violation.impact === "serious" || violation.impact === "critical",
        );
        expect(
          serious.map((violation) => `${violation.id}: ${violation.help}`),
          JSON.stringify(serious, null, 2),
        ).toEqual([]);
      });
    }
  });
}

test("unknown routes show a friendly 404", async ({ page }) => {
  await page.goto("/this-page-does-not-exist");
  await expect(page.getByText(/That page doesn.t exist/)).toBeVisible();
});
