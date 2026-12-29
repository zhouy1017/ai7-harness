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

const said = new WeakMap<Page, string[]>();

/** 打开设置页。`which` 是照契约里的哪一份设置。 */
export async function openSettings(
  page: Page,
  which: "three_tiers" | "one_model" | "nothing_set_up" = "three_tiers",
) {
  const lines: string[] = [];
  said.set(page, lines);
  page.on("console", (message) => lines.push(message.text()));
  page.on("pageerror", (error) => lines.push(String(error.stack ?? error)));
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
      fake.on("settings.change", ({ base, changes }) => {
        // 照协议核对看到的是哪一版。
        if (base !== fake.version("settings", null)) {
          throw fake.refusal("EDIT_STALE", "settings_changed");
        }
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
  // 模型、账号和开发者两块还没有做好，平常收着，见 trial.spec.ts。
  await page.evaluate(() => window.app.showsUnfinished.set(true));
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

/**
 * 页面上、本机存储里、控制台里、历史记录和挂在 window 上的东西里都找不到这把密钥；
 * 交给服务的请求里，只有管密钥的那几个带着它。
 */
export async function nowhere(page: Page, key = KEY) {
  const held = await page.evaluate(() =>
    JSON.stringify([
      document.body.innerHTML,
      [...document.querySelectorAll("input, textarea")].map(
        (one) => (one as HTMLInputElement).value,
      ),
      { ...localStorage },
      { ...sessionStorage },
      history.state,
      window.name,
      // 假服务记着收到过的请求，另外看。
      ...Object.keys(window)
        .filter((name) => name !== "fake" && name !== "window")
        .map((name) => {
          const seen = new WeakSet<object>();
          try {
            return JSON.stringify((window as any)[name], (_, value) => {
              if (typeof value !== "object" || !value) return value;
              if (value === window.fake || value instanceof Node) return null;
              if (seen.has(value)) return null;
              seen.add(value);
              return value;
            });
          } catch {
            return null;
          }
        }),
      window.fake.calls
        .filter((call) => !call.op.name.startsWith("credential."))
        .map((call) => call.op),
    ]),
  );
  // 不用 toContain：没过时它会把整页打出来。
  expect(held.includes(key)).toBe(false);
  expect(said.get(page)!.join("\n")).not.toContain(key);
}
