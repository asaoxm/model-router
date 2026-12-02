import { test } from "@playwright/test";

/**
 * Visual regression seeds: three window size classes, light and dark.
 * Run `npm run e2e -- screenshots` after UI changes and compare visually.
 */
const SCREENS = [
  "/",
  "/dashboard/playground",
  "/dashboard/models",
  "/dashboard/routing",
  "/dashboard/activity",
  "/dashboard/settings/providers",
  "/dashboard/benchmarks",
  "/dashboard/benchmarks/new",
  "/dashboard/benchmarks/run_mock_smoke",
  "/dashboard/benchmarks/claims",
  // Control page baseline: the sign-in page is allowed to change, but it must
  // still be captured so the guard's pixel diff can prove nothing else moved.
  "/control",
];
const WIDTHS = [390, 720, 1280];

for (const mode of ["light", "dark"] as const) {
  for (const width of WIDTHS) {
    test.describe(`${mode} at ${width}px`, () => {
      test.use({ viewport: { width, height: 900 }, colorScheme: mode });

      for (const screen of SCREENS) {
        test(`${screen}`, async ({ page }) => {
          await page.addInitScript((theme) => {
            window.localStorage.setItem("mr.theme", JSON.stringify({ mode: theme, seed: "blue" }));
          }, mode);
          await page.goto(screen);
          await page.waitForLoadState("networkidle");
          await page.waitForTimeout(500);
          const name = `${screen === "/" ? "home" : screen.slice(1).replace(/\//g, "-")}-${mode}-${width}.png`;
          await page.screenshot({ path: `e2e/__screenshots__/${name}`, fullPage: true });
        });
      }
    });
  }
}
