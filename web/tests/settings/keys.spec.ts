import { expect, test } from "@playwright/test";
import { button, KEY, nowhere, openSettings, region, row, sent } from "./open";

// 密钥：脱敏、不留底、失败和断开怎么说、在用的不能移除。

const NEW = "样例服务商（国际站）";

test("接一家：先存账号再交密钥，页面里不留，只显示遮住的状态", async ({
  page,
}) => {
  await openSettings(page);
  await row(page, NEW).getByRole("button", { name: "添加" }).click();
  const box = page.getByLabel(`${NEW}的密钥`);
  await expect(box).toHaveAttribute("type", "password");
  await expect(box).toHaveAttribute("autocomplete", "new-password");
  await box.fill(KEY);
  await box.press("Enter");
  await expect(box).toHaveCount(0);
  const [change] = await sent(page, "settings.change");
  expect(change.changes[0]).toMatchObject({
    kind: "save_account",
    account: { name: NEW, provider: "sample-bundle", address: null },
  });
  expect(JSON.stringify(change)).not.toContain(KEY);
  expect(await sent(page, "credential.write")).toEqual([
    { account: change.changes[0].account.id, secret: KEY },
  ]);
  await expect(row(page, NEW).first()).toContainText("已配置");
  await nowhere(page);
});

test("账号没存上：填的都留着，密钥还没有交出去", async ({ page }) => {
  await openSettings(page);
  await page.evaluate(() =>
    window.fake.on("settings.change", () => {
      throw window.fake.refusal("EDIT_STALE", "settings_changed");
    }),
  );
  await row(page, NEW).getByRole("button", { name: "添加" }).click();
  await page.getByLabel("账号名字").fill("社里的套餐");
  await page.getByLabel(`${NEW}的密钥`).fill(KEY);
  await button(page, "保存账号").click();
  await expect(page.getByRole("alert")).toContainText("刚才的修改没有存进去");
  await expect(page.getByRole("alert")).not.toContainText(KEY);
  await expect(page.getByLabel("账号名字")).toHaveValue("社里的套餐");
  await expect(page.getByLabel(`${NEW}的密钥`)).toHaveValue(KEY);
  expect(await sent(page, "credential.write")).toEqual([]);
});

test("没填密钥、自己的地址没确认，什么也不发", async ({ page }) => {
  await openSettings(page);
  await row(page, NEW).getByRole("button", { name: "添加" }).click();
  await button(page, "保存账号").click();
  await expect(region(page, "用密钥接入")).toContainText("先把密钥贴进来");
  await row(page, "自己填地址")
    .getByRole("button", { name: "再加一个账号" })
    .click();
  await page.getByLabel("接口地址").fill("https://relay.example.com/v2");
  await page.getByLabel("自己填地址的密钥").fill(KEY);
  await button(page, "保存账号").click();
  await expect(region(page, "用密钥接入")).toContainText("先确认密钥只发到");
  expect(await sent(page, "settings.change")).toEqual([]);
});

test("换密钥时断了：不说成功、不自动再交、撤销键拿不回来", async ({ page }) => {
  await openSettings(page);
  await page.evaluate(() => window.fake.hold("credential.replace"));
  await row(page, "社里的").getByRole("button", { name: "换密钥" }).click();
  const box = page.getByLabel("新的密钥");
  await box.pressSequentially(KEY);
  await button(page, "保存密钥").click();
  await expect(box).toHaveValue("");
  await expect(button(page, "保存密钥")).toBeDisabled();
  await nowhere(page);
  await page.evaluate(() => window.fake.disconnect());
  // 重新接上以后这一句还在。
  await expect(page.getByRole("status").first()).toHaveText("");
  const one = row(page, "社里的");
  await expect(one.getByRole("alert")).toContainText("查一下现在的情况");
  await page.waitForTimeout(200);
  await expect(one.getByRole("alert")).not.toContainText("已经保存");
  await expect(one).toContainText("密钥没有留在页面里");
  await box.press("ControlOrMeta+z");
  await expect(box).toHaveValue("");
  await nowhere(page);
  expect(await sent(page, "credential.replace")).toHaveLength(1);
});

test("还有档位在用的账号不能移除；没在用的，账号和密钥一起拿掉", async ({
  page,
}) => {
  await openSettings(page);
  await row(page, "社里的").getByRole("button", { name: "移除" }).click();
  await expect(row(page, "社里的")).toContainText("低档、中档、高档正在用它");
  await expect(button(page, "确认移除")).toHaveCount(0);
  expect(await sent(page, "settings.change")).toEqual([]);

  await page.evaluate(() =>
    window.fake.on("credential.delete", () => {
      throw window.failure({
        code: "CREDENTIAL_FAILED",
        reason: { kind: "unavailable" },
      });
    }),
  );
  await row(page, "社里的中转").getByRole("button", { name: "移除" }).click();
  await button(page, "确认移除").click();
  await expect(button(page, "再删一次密钥")).toBeVisible();
  await expect(row(page, "社里的中转")).toHaveCount(0);
  await page.evaluate(() =>
    window.fake.on("credential.delete", () => undefined),
  );
  await button(page, "再删一次密钥").click();
  await expect(button(page, "再删一次密钥")).toHaveCount(0);
  expect(await sent(page, "credential.delete")).toHaveLength(2);
});

test("不在本机、读取失败各说各的", async ({ page }) => {
  await openSettings(page);
  await page.evaluate(() => {
    window.fake.on("credential.status", ({ account }) =>
      account.endsWith("008")
        ? { state: "not_on_this_machine" as const }
        : {
            state: "unreadable" as const,
            problem: { kind: "denied" as const },
          },
    );
    window.app.cache.missed();
  });
  await expect(row(page, "社里的")).toContainText("不在本机");
  await expect(row(page, "社里的中转")).toContainText("读取失败");
});

test("接一家时密钥没存上：账号在，原因写在原位，不再自动交", async ({
  page,
}) => {
  await openSettings(page);
  await page.evaluate(() =>
    window.fake.on("credential.write", () => {
      throw window.failure(
        { code: "CREDENTIAL_FAILED", reason: { kind: "denied" } },
        { next: "check_status" },
      );
    }),
  );
  await row(page, NEW).getByRole("button", { name: "添加" }).click();
  await page.getByLabel(`${NEW}的密钥`).fill(KEY);
  await button(page, "保存账号").click();
  await expect(region(page, "用密钥接入")).toContainText("账号存好了");
  await expect(button(page, "查一下现在的情况")).toBeVisible();
  await nowhere(page);
  expect(await sent(page, "credential.write")).toHaveLength(1);
});
