// 书库几组测试共用的：打开整个界面到书库页，假服务里摆好书目、备份包和合并结果。
import { expect, type Page } from "@playwright/test";

export const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
export const shelfOf = (page: Page) => page.locator(".ai7-library");

/** 发给服务的请求，只看名字是 `name` 的。 */
export const sent = (page: Page, name: string) =>
  page.evaluate(
    (name) =>
      window.fake.calls
        .filter((call) => call.op.name === name)
        .map((call) => (call.op as { params?: unknown }).params),
    name,
  );

/** 打开整个界面，到书库页。`before` 在页面里、假服务接上以前做。 */
export async function openLibrary(page: Page, before?: () => void) {
  if (before) {
    await page.addInitScript(`window.prepare = ${before.toString()};`);
  }
  await page.addInitScript(() => {
    window.beforeOpen = (fake) => {
      const none = () => ({ items: [], unreadable: [], next: null });
      fake.on("library.series", none);
      fake.on("library.credits", none);
      fake.on("library.people", none);
      fake.on("legacy.find", () => ({ found: null, unfinished: null }));
      (window as { prepare?: () => void }).prepare?.();
    };
  });
  await page.goto("/tests/support/app.html");
  await expect(page.getByRole("button", { name: "书库" })).toBeVisible();
  await button(page, "书库").click();
}
