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
  await page.getByRole("menuitem", { name: "Improve prompt" }).click();
  const sheet = page.getByRole("dialog", { name: "Improve prompt" });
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
        await sheet.getByLabel("Examples", { exact: true }).fill("France => Paris\nJapan => Paris");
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

test.describe("guide features, demo local model", () => {
  test.use({ viewport: { width: 1280, height: 900 }, colorScheme: "light" });

  test("the picker lists the local model first, and the wizard offers the thinking switch for it", async ({ page }) => {
    await theme(page, "light");
    await page.goto("/dashboard/benchmarks/new?suite=builtin-smoke");
    await page.waitForLoadState("networkidle");
    await expect(page.getByRole("radio", { checked: true })).toContainText("Built-in smoke set");
    await page.getByRole("button", { name: "Continue" }).click();

    const thinking = page.getByRole("switch", { name: /Let local models think first/ });
    await expect(thinking).toHaveCount(0);
    await page.getByRole("searchbox", { name: "Search models" }).or(page.getByRole("textbox", { name: "Search models" })).fill("qwen3.5");
    await page.getByRole("listitem").filter({ hasText: "qwen3.5-2b" }).getByRole("button", { name: "Add" }).click();
    await expect(thinking).toBeVisible();
    await expect(thinking).not.toBeChecked();
    await thinking.scrollIntoViewIfNeeded();
    await page.screenshot({ path: "e2e/__screenshots__/guide-wizard-local-thinking-light-1280.png" });
    await noSeriousViolations(page);
  });

  test("improve prompt: suggest versions, then score them", async ({ page }) => {
    await theme(page, "light");
    const sheet = await openPromptTest(page);
    await sheet.getByRole("combobox", { name: "Model" }).selectOption({ index: 1 });
    await sheet.getByLabel("Examples", { exact: true }).fill("France => Paris\nJapan => Tokyo");
    await sheet.getByRole("button", { name: /Suggest versions/ }).click();
    await expect(sheet.getByLabel(/Variant 2 · Rewritten for clarity/)).toHaveValue(/Answer the request below accurately\./);
    await expect(sheet.getByLabel(/Variant 3 · Made concise/)).toBeVisible();
    await expect(sheet.getByLabel(/Variant 4 · Given structure/)).toBeVisible();
    await expect(sheet.getByLabel(/Variant 5 · Answer only/)).toHaveValue(/Reply with only the answer/);
    await expect(sheet.getByLabel(/Variant 6 · Brief reasoning first/)).toBeVisible();
    await sheet.getByLabel(/Variant 6/).scrollIntoViewIfNeeded();
    await page.screenshot({ path: "e2e/__screenshots__/guide-improve-suggested-light-1280.png" });
    await noSeriousViolations(page, '[role="dialog"]');

    await sheet.getByRole("button", { name: /Run test/ }).click();
    await expect(sheet.getByRole("heading", { name: "Results" })).toBeVisible();
    await expect(sheet.getByRole("row")).toHaveCount(7);
    await sheet.getByRole("heading", { name: "Results" }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: "e2e/__screenshots__/guide-improve-results-light-1280.png" });
    await noSeriousViolations(page, '[role="dialog"]');
  });

  test("a test graded by an AI grader saves as a task set, and the wizard asks for the grader", async ({ page }) => {
    await theme(page, "light");
    const sheet = await openPromptTest(page);
    await sheet.getByRole("combobox", { name: "Model" }).selectOption({ index: 1 });
    await sheet.getByRole("radio", { name: /An AI grader judges it/ }).check();
    await sheet.getByRole("combobox", { name: "AI grader" }).selectOption({ index: 1 });
    await sheet.getByLabel("Variant 2").fill("Reply with only the capital of {{input}}.");
    await sheet.getByLabel("Examples", { exact: true }).fill("France => Paris\nJapan => Tokyo");
    await sheet.getByRole("button", { name: /Run test/ }).click();
    await expect(sheet.getByRole("heading", { name: "Results" })).toBeVisible();
    await expect(sheet.getByText(/The benchmark will ask for a grader model/)).toBeVisible();
    await sheet.getByRole("button", { name: /Save as task set/ }).click();
    await sheet.getByRole("link", { name: "Benchmark models on it" }).click();

    await expect(page).toHaveURL(/\/dashboard\/benchmarks\/new\?suite=/);
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByText(/This task set is graded by an AI grader/)).toBeVisible();
    const grader = page.getByRole("textbox", { name: "AI grader model" });
    await expect(grader).toBeVisible();
    await grader.scrollIntoViewIfNeeded();
    await page.screenshot({ path: "e2e/__screenshots__/guide-wizard-graded-set-light-1280.png" });
    await noSeriousViolations(page);
  });
});
