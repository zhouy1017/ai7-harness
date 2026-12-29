// 书库几组测试共用的：打开整个界面到书库页，假服务里摆好书目、备份包和合并结果。
import { expect, type Page } from "@playwright/test";
import { disk } from "../keepalive/support";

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

/** 眼前这本书手里只有一样没落定：排着的一步，或者本机没记下来的批注。没存的字一个也没有。 */
export const ONLY: Record<string, (page: Page) => Promise<void>> = {
  排着的一步: async (page) => {
    await page.evaluate(() => {
      window.fake.on("manuscript.history", () => ({ undo: null, redo: null }));
      window.fake.hold("manuscript.history");
    });
    await button(page, "撤销").click();
    await expect
      .poll(() =>
        page.evaluate(() => window.app.current!.unsettled.steps.length),
      )
      .toBe(1);
  },
  没记下来的批注: async (page) => {
    await disk(page, { fail: "写到一半的批注" });
    await button(page, "批注").click();
    await page.locator(".ai7-editor:visible p").nth(1).click();
    await button(page, "加批注").click();
    await page
      .getByRole("textbox", { name: "批注内容" })
      .fill("写到一半的批注");
    await expect
      .poll(() => page.evaluate(() => window.app.current!.unsettled.cards))
      .toBe("lost");
    expect(await page.evaluate(() => window.app.current!.unsaved)).toBe(false);
  },
};

/** 恢复、合并、导入、删书以前拦下来，说的都是这几样。 */
export const HELD = "还有没存好的文字、批注或还没做完的一步";
