import { test, expect } from "@playwright/test";

/**
 * The landing page promises a working console behind "Sign in". This walks the
 * whole path a reviewer takes: landing → login → demo fill → console → sign out.
 * The console runs against its mock Admin API, so no database or secrets are
 * involved.
 */
test("landing → demo sign-in → console → sign out", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Sign in" }).first().click();

  await expect(page).toHaveURL(/^http:\/\/localhost:3000\/control/);

  const demo = page.getByRole("button", { name: "Use the demo account" });
  await expect(demo).toBeVisible();
  await demo.click();

  await expect(page.getByLabel("Email")).toHaveValue("demo@modelrouter.local");
  await expect(page.getByLabel("Password")).not.toHaveValue("");

  await page.getByRole("button", { name: "Sign in" }).click();

  await expect(page).toHaveURL(/^http:\/\/localhost:3000\/dashboard$/);
  await expect(page.getByRole("heading", { name: /Good (morning|afternoon|evening)/ })).toBeVisible();

  const account = page.getByRole("button", { name: /^Account:/ });
  await expect(account).toBeVisible();
  await account.click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();

  await expect(page).toHaveURL(/\/control$/);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Account:/ })).toHaveCount(0);
});
