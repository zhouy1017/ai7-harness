// 备份和旧版导入两组测试共用的几步。
import { expect, type Page } from "@playwright/test";

export const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
export const backup = (page: Page) =>
  page.getByRole("region", { name: "备份", exact: true });
export const legacy = (page: Page) =>
  page.getByRole("region", { name: "从旧版导入" });

/** 打开整个界面，到设置页。`before` 在页面里、假服务接上以前做。 */
export async function openSettings(page: Page, before?: () => void) {
  if (before) {
    await page.addInitScript(`window.prepare = ${before.toString()};`);
  }
  await page.addInitScript(() => {
    window.beforeOpen = (fake) => {
      fake.on("legacy.find", () => ({ found: null, unfinished: null }));
      (window as { prepare?: () => void }).prepare?.();
    };
  });
  await page.goto("/tests/support/app.html");
  await expect(page.getByRole("status")).toHaveText("已保存");
  await button(page, "设置").click();
}

/** 发给服务的办事请求，只看名字是 `name` 的。 */
export const sent = (page: Page, name: string) =>
  page.evaluate(
    (name) =>
      window.fake.calls
        .filter((call) => call.op.name === name)
        .map((call) => (call.op as { params?: unknown }).params),
    name,
  );

/** 等请求真的到了假服务。开始以前页面先查一遍状态，不是点下去就到。 */
export const arrived = (page: Page, name: string) =>
  expect.poll(async () => (await sent(page, name)).length).toBe(1);
