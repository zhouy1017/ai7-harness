// 试用包里的设置页：服务还没做好的模型、账号和开发者两块收着，也不去问。
import { expect, type Page, test } from "@playwright/test";
import { button, region } from "./open";

/** 问过的、写过的里面，属于那两块的。 */
const asked = (page: Page) =>
  page.evaluate(() =>
    window.fake.calls
      .map(({ op }) => op.name)
      .filter((name) => /^(settings|credential|tasks\.sends)/.test(name)),
  );

async function open(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.beforeOpen = (fake) => {
      // 就算那边答得出来、开发者模式还开着，也不露。
      fake.on("settings.read", () => ({
        ...fake.reply("settings.read", "three_tiers"),
        developer: true,
      }));
      fake.on("settings.providers", () =>
        fake.reply("settings.providers", "every_kind"),
      );
      fake.on("legacy.find", () => ({ found: null, unfinished: null }));
    };
  });
  await page.goto("/tests/support/app.html");
  await expect(page.getByRole("status")).toHaveText("已保存");
}

test("试用包的设置页只有外观、数据与备份、版本；那两块不露，也不发请求", async ({
  page,
}) => {
  await open(page);
  await button(page, "设置").click();
  await expect(page.getByText(/^版本 /)).toBeVisible();
  await expect(page.getByRole("group", { name: "外观" })).toBeVisible();
  await expect(region(page, "备份")).toBeVisible();
  await expect(region(page, "从旧版导入")).toBeVisible();
  const sheet = page.locator(".ai7-settings");
  await expect(sheet.getByRole("region")).toHaveCount(2);
  await expect(sheet).not.toContainText(/模型|账号|密钥|开发者|正在读设置/);
  await expect(button(page, "开发者")).toHaveCount(0);
  // 换过服务、去别处转一圈再回来，也不问。
  await page.evaluate(() => window.fake.disconnect());
  await expect
    .poll(() => page.evaluate(() => window.app.link.value.state))
    .toBe("ready");
  await button(page, "书库").click();
  await button(page, "设置").click();
  await expect(region(page, "备份")).toBeVisible();
  await page.evaluate(() =>
    window.app.client.read({ name: "system.status" } as never),
  );
  expect(await asked(page)).toEqual([]);
});

test("做好以后去掉收着的，那两块照旧都在", async ({ page }) => {
  await open(page);
  await button(page, "设置").click();
  await expect(region(page, "备份")).toBeVisible();
  await page.evaluate(() => window.app.showsUnfinished.set(true));
  for (const name of ["高、中、低三档", "其他", "请求明细"]) {
    await expect(region(page, name)).toBeVisible();
  }
  await expect(button(page, "开发者")).toBeVisible();
});
