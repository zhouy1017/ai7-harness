// 设置页几组用例共用的几步。密钥一律是这里自拟的假值。
import { expect, type Page } from "@playwright/test";

export const KEY = "sk-made-up-0000-only-for-tests";

export const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
export const region = (page: Page, name: string) =>
  page.getByRole("region", { name, exact: true });
/** 一个账号或一家服务商那一行。 */
export const row = (page: Page, name: string) =>
  page.getByRole("listitem", { name, exact: true });

/** 打开设置页。`which` 是照契约里的哪一份设置。 */
export async function openSettings(
  page: Page,
  which: "three_tiers" | "one_model" | "nothing_set_up" = "three_tiers",
) {
  await page.addInitScript((which) => {
    window.beforeOpen = (fake) => {
      const settings = fake.reply("settings.read", which);
      settings.developer = false;
      fake.on("settings.read", () => settings);
      fake.on("settings.providers", () =>
        fake.reply("settings.providers", "every_kind"),
      );
      fake.on("legacy.find", () => ({ found: null, unfinished: null }));
      fake.on("credential.status", () => ({ state: "configured" }) as const);
      fake.on("credential.write", () => undefined);
      fake.on("credential.replace", () => undefined);
      fake.on("credential.delete", () => undefined);
      fake.on("settings.change", ({ changes }) => {
        for (const change of changes) {
          if (change.kind === "save_account") {
            const rest = settings.accounts.filter(
              (one) => one.id !== change.account.id,
            );
            settings.accounts = [...rest, change.account];
          } else if (change.kind === "remove_account") {
            settings.accounts = settings.accounts.filter(
              (one) => one.id !== change.account,
            );
          } else if (change.kind === "bind_tier") {
            settings.tiers.find((one) => one.tier === change.tier)!.route =
              change.route;
          } else if (change.kind === "proxy") {
            settings.proxy = change.address;
          } else {
            settings[change.kind] = change.on;
          }
        }
      });
      fake.touches("settings.change", () => [["settings", null]]);
    };
  }, which);
  await page.goto("/tests/support/app.html");
  await expect(page.getByRole("status")).toHaveText("已保存");
  await button(page, "设置").click();
  await expect(region(page, "高、中、低三档")).toBeVisible();
}

/** 发给服务的请求里名字是 `name` 的参数。 */
export const sent = (page: Page, name: string) =>
  page.evaluate(
    (name) =>
      window.fake.calls
        .filter((call) => call.op.name === name)
        .map((call) => (call.op as { params?: any }).params),
    name,
  );

/** 页面上、本机存储里哪里都找不到这把密钥。 */
export async function nowhere(page: Page, key = KEY) {
  const held = await page.evaluate(() =>
    JSON.stringify([
      document.body.innerHTML,
      [...document.querySelectorAll("input, textarea")].map(
        (one) => (one as HTMLInputElement).value,
      ),
      { ...localStorage },
      { ...sessionStorage },
    ]),
  );
  expect(held).not.toContain(key);
}
