import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

/**
 * The guide as a friend sees it: consent, saving, deleting, and no way into the owner's pages. Needs a member
 * account that has not chosen yet; see recommendations.spec.ts for the other variables:
 *
 *   E2E_NO_SERVER=1 GUIDE_E2E_URL=… FRIEND_EMAIL=… AUTH_PASSWORD=… npx playwright test e2e/friends.spec.ts --workers=1
 */
const origin = process.env.GUIDE_E2E_URL;
test.skip(!origin || !process.env.FRIEND_EMAIL, "Set GUIDE_E2E_URL and FRIEND_EMAIL.");
test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);

async function open(page: Page, mode: "light" | "dark" = "light", next = "/dashboard") {
  await page.addInitScript((value) => window.localStorage.setItem("mr.theme", JSON.stringify({ mode: value, seed: "blue" })), mode);
  await page.goto(`${origin}/control?next=${next}`);
  await page.getByLabel("Email").fill(process.env.FRIEND_EMAIL!);
  await page.locator("input[type=password]").fill(process.env.AUTH_PASSWORD!);
  await page.locator("input[type=password]").press("Enter");
  await page.waitForURL(/\/dashboard$/);
}

async function serious(page: Page) {
  const { violations } = await new AxeBuilder({ page }).disableRules(["label-content-name-mismatch"]).analyze();
  return violations.filter(({ impact }) => impact === "serious" || impact === "critical").map(({ id, nodes }) => `${id}: ${nodes[0]?.html}`);
}

for (const [mode, width] of [["light", 390], ["light", 720], ["light", 1280], ["dark", 390], ["dark", 720], ["dark", 1280]] as const) {
  test(`first visit, ${mode} at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1100 });
    await open(page, mode);
    await expect(page.getByRole("heading", { name: "May we keep your tasks for our study?" })).toBeVisible();
    await expect(page.getByLabel("What do you want to get done?")).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Primary" })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(await serious(page)).toEqual([]);
    await page.screenshot({ path: `e2e/__screenshots__/friend-first-${mode}-${width}.png` });
  });
}

test("a friend agrees, uses the guide, says it worked and deletes everything", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.setViewportSize({ width: 1280, height: 1400 });
  const refused: string[] = [];
  page.on("response", (response) => { if (response.status() === 403) refused.push(response.url()); });
  await open(page);
  await page.getByRole("button", { name: "Yes, keep my tasks" }).click();
  await expect(page.getByText("0 tasks saved.")).toBeVisible();
  await page.getByLabel("What do you want to get done?").fill("Write a two sentence thank you note to our library for staying open during exams.");
  await page.getByRole("button", { name: "Get my prompt" }).click();
  await page.getByRole("button", { name: "Copy prompt" }).click({ timeout: 90_000 });
  await expect(page.getByText("1 task saved.")).toBeVisible();
  await page.getByRole("button", { name: "Yes", exact: true }).click();
  await page.getByRole("heading", { name: "Your data" }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: "e2e/__screenshots__/friend-data-light-1280.png" });
  expect(await serious(page)).toEqual([]);

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download" }).click();
  expect((await download).suggestedFilename()).toBe("my-guide-tasks.json");

  await page.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("0 tasks saved.")).toBeVisible();
  await expect(page.getByText("Your recent tasks")).toHaveCount(0);
  // The page never asked for something the friend may not have.
  expect(refused).toEqual([]);

  for (const path of ["settings/providers", "playground", "activity", "benchmarks"]) {
    await page.goto(`${origin}/dashboard/${path}`);
    await page.waitForURL(/\/dashboard$/);
    await expect(page.getByLabel("What do you want to get done?")).toBeVisible();
  }
});
