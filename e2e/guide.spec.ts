import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

/**
 * The guide on Home against a real gateway and the local prompt model. See recommendations.spec.ts for the variables it needs.
 * One worker: the local editor takes one draft at a time.
 */
const origin = process.env.GUIDE_E2E_URL;
const REFACTOR = "Fix the login bug in our Next.js app that signs people out after a refresh. Do not add a library.";

test.skip(!origin, "Set GUIDE_E2E_URL to a local gateway with an account.");
test.setTimeout(120_000);

async function open(page: Page, mode: "light" | "dark") {
  await page.addInitScript((value) => {
    window.localStorage.setItem("mr.theme", JSON.stringify({ mode: value, seed: "blue" }));
  }, mode);
  await page.goto(`${origin}/control?next=/dashboard`);
  await page.getByLabel("Email").fill(process.env.AUTH_EMAIL!);
  await page.locator("input[type=password]").fill(process.env.AUTH_PASSWORD!);
  await page.locator("input[type=password]").press("Enter");
  await page.waitForURL(/\/dashboard$/);
}

async function serious(page: Page) {
  const { violations } = await new AxeBuilder({ page }).disableRules(["label-content-name-mismatch"]).include("main").analyze();
  return violations.filter(({ impact }) => impact === "serious" || impact === "critical").map(({ id, nodes }) => `${id}: ${nodes[0]?.html}`);
}

for (const mode of ["light", "dark"] as const) for (const width of [390, 720, 1280]) {
  test(`agent prompt, ${mode} at ${width}px`, async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.setViewportSize({ width, height: 1400 });
    await open(page, mode);
    await page.getByLabel("What do you want to get done?").fill(REFACTOR);
    await page.getByRole("button", { name: "Get my prompt" }).click();
    await expect(page.getByRole("heading", { name: "Suggested models" })).toBeVisible({ timeout: 30_000 });
    const copy = page.getByRole("button", { name: "Copy for my agent" });
    const skip = page.getByRole("button", { name: "Skip" });
    await expect(copy.or(skip)).toBeVisible({ timeout: 90_000 });
    if (await skip.isVisible()) await skip.click();
    await expect(copy).toBeVisible({ timeout: 60_000 });
    await page.getByRole("heading", { name: "Your prompt" }).evaluate((node) => node.scrollIntoView({ block: "start" }));
    await page.screenshot({ path: `e2e/__screenshots__/guide-prompt-${mode}-${width}.png` });
    await copy.click();
    const text = await page.evaluate(() => navigator.clipboard.readText());
    expect(text).toContain("## Goal");
    expect(text).toContain("## How to work");
    await page.getByRole("button", { name: "Yes", exact: true }).click();
    await expect(page.getByRole("combobox", { name: "Which model did you use?" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: `e2e/__screenshots__/guide-${mode}-${width}.png` });
    if (width !== 720) expect(await serious(page)).toEqual([]);
  });
}

test("question, answer and Playground with the keyboard only", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await open(page, "light");
  await page.getByLabel("What do you want to get done?").focus();
  await page.keyboard.type("Write a message to my team telling them the new meeting time.");
  const submit = page.getByRole("button", { name: "Get my prompt" });
  for (let step = 0; step < 6 && !(await submit.evaluate((node) => node === document.activeElement)); step++) await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  const skip = page.getByRole("button", { name: "Skip" });
  await expect(skip).toBeVisible({ timeout: 90_000 });
  await expect(page.locator("input:focus")).toBeVisible();
  await page.screenshot({ path: "e2e/__screenshots__/guide-question-light-1280.png" });
  expect(await serious(page)).toEqual([]);
  await page.keyboard.type("3 pm on Thursday");
  await page.keyboard.press("Enter");
  const prompt = page.getByRole("textbox", { name: "Your prompt" });
  await expect(prompt).toHaveValue(/3 pm on Thursday/, { timeout: 60_000 });
  const value = await prompt.inputValue();
  const open_ = page.getByRole("button", { name: "Open in Playground" });
  await open_.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#playground-composer")).toHaveValue(value, { timeout: 30_000 });
  await page.reload();
  await expect(page.locator("#playground-composer")).toHaveValue("");
});
