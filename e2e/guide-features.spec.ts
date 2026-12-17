import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

/**
 * The prompt and model guide features (roadmap phases 3–6 and task sets):
 * screenshots at three widths in light and dark, plus an axe gate on the new
 * states. Runs against the demo (mock) gateway.
 */
const WIDTHS = [390, 720, 1280];

async function theme(page: Page, mode: "light" | "dark") {
  await page.addInitScript((value) => {
    window.localStorage.setItem("mr.theme", JSON.stringify({ mode: value, seed: "blue" }));
  }, mode);
}

async function noSeriousViolations(page: Page, include?: string) {
  const builder = new AxeBuilder({ page }).disableRules(["label-content-name-mismatch"]);
  const results = await (include ? builder.include(include) : builder).analyze();
  const serious = results.violations.filter((violation) => violation.impact === "serious" || violation.impact === "critical");
  expect(serious.map((violation) => `${violation.id}: ${violation.help}`), JSON.stringify(serious, null, 2)).toEqual([]);
}

async function openPromptTest(page: Page) {
  await page.goto("/dashboard/playground");
  await page.waitForLoadState("networkidle");
  await page.getByRole("textbox", { name: /message/i }).first().fill("Name the capital of {{input}}.");
  await page.getByRole("button", { name: "More playground options" }).click();
  await page.getByRole("menuitem", { name: "Test prompt on examples" }).click();
  const sheet = page.getByRole("dialog", { name: "Test prompt on examples" });
  await expect(sheet).toBeVisible();
  return sheet;
}

for (const mode of ["light", "dark"] as const) {
  for (const width of WIDTHS) {
    test.describe(`guide features, ${mode} at ${width}px`, () => {
      test.use({ viewport: { width, height: 900 }, colorScheme: mode });
      const shot = (name: string) => `e2e/__screenshots__/guide-${name}-${mode}-${width}.png`;
      const scan = width === 1280;

      test("prompt test sheet: run, results and save as task set", async ({ page }) => {
        await theme(page, mode);
        const sheet = await openPromptTest(page);
        await expect(sheet.getByLabel("Variant 1 (original)")).toHaveValue("Name the capital of {{input}}.");
        await sheet.getByRole("combobox", { name: "Model" }).selectOption({ index: 1 });
        await sheet.getByLabel("Variant 2").fill("Reply with only the capital of {{input}}: Paris");
        await sheet.getByLabel("Examples").fill("France => Paris\nJapan => Paris");
        await page.screenshot({ path: shot("prompt-test-form") });
        if (scan) await noSeriousViolations(page, '[role="dialog"]');

        await sheet.getByRole("button", { name: /Run test/ }).click();
        await expect(sheet.getByRole("heading", { name: "Results" })).toBeVisible();
        await sheet.getByRole("heading", { name: "Results" }).scrollIntoViewIfNeeded();
        await page.screenshot({ path: shot("prompt-test-results") });
        if (scan) await noSeriousViolations(page, '[role="dialog"]');

        await sheet.getByRole("button", { name: /Save as task set/ }).click();
        await expect(sheet.getByRole("status")).toContainText("Saved as task set");
        const link = sheet.getByRole("link", { name: "Benchmark models on it" });
        await link.scrollIntoViewIfNeeded();
        await page.screenshot({ path: shot("prompt-test-saved") });

        await link.click();
        await expect(page).toHaveURL(/\/dashboard\/benchmarks\/new\?suite=/);
        await expect(page.getByRole("radio", { checked: true })).toContainText("Prompt test:");
        await page.screenshot({ path: shot("wizard-preselected") });
      });

      test("benchmark run: cheap-first card", async ({ page }) => {
        await theme(page, mode);
        await page.goto("/dashboard/benchmarks/run_mock_smoke");
        await page.waitForLoadState("networkidle");
        const card = page.getByRole("heading", { name: "Cheap first, then escalate" });
        await expect(card).toBeVisible();
        await card.scrollIntoViewIfNeeded();
        await page.screenshot({ path: shot("cascade-card") });
        if (scan) await noSeriousViolations(page);
      });

      test("routing: your picks card", async ({ page }) => {
        await theme(page, mode);
        await page.goto("/dashboard/routing");
        await page.waitForLoadState("networkidle");
        const heading = page.getByRole("heading", { name: "Your picks" });
        await expect(heading).toBeVisible();
        await heading.scrollIntoViewIfNeeded();
        await page.screenshot({ path: shot("your-picks") });
        if (scan) await noSeriousViolations(page);
      });
    });
  }
}
