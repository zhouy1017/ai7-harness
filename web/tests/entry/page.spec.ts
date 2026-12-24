import { expect, test } from "@playwright/test";

test("空页面能打开", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#app")).toHaveText("AI7");
});
