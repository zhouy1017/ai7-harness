// 设置里没存的：三档、代理、账号和密钥。离开、断开、放弃、换过服务进程、恢复过备份以后，不丢、不写错、
// 不替编辑交；密钥一个字也不记。

import { expect, type Page, test } from "@playwright/test";
import type { Settings } from "../../src/generated/Settings";
import {
  asksAbout,
  close,
  count,
  lookFirst,
  notice,
  settle,
} from "../library/open";
import { button, KEY, nowhere, openSettings, region, row, sent } from "./open";

const NEW = "样例服务商（国际站）";
const proxy = (page: Page) => page.getByLabel(/本机代理/);
const check = async (page: Page) => {
  await lookFirst(page);
  await button(page, "查一下结果").first().click();
};
/** 服务里现在的设置。 */
const now = (page: Page): Promise<Settings> =>
  page
    .evaluate(() => window.app.client.read({ name: "settings.read" })!)
    .then((read) => read!.value);
/** 点关闭，不问，直接关。 */
async function closes(page: Page): Promise<void> {
  await close(page);
  await expect
    .poll(() => page.evaluate(() => window.fake.closeAnswers.at(-1)))
    .toBe(true);
}

/** 写下了（`landed`）或者没写，回话没送到，服务没了、又起一个新的。 */
async function cutOff(
  page: Page,
  start: () => Promise<void>,
  landed: boolean,
): Promise<void> {
  const before = await count(page, "settings.change");
  await page.evaluate(
    (landed) => window.fake.hold("settings.change", { answered: landed }),
    landed,
  );
  await start();
  await expect.poll(() => count(page, "settings.change")).toBe(before + 1);
  await disconnect(page);
  await page.evaluate(() => window.fake.release("settings.change"));
}
async function disconnect(page: Page): Promise<void> {
  const epoch = await page.evaluate(() => {
    window.fake.disconnect();
    return window.fake.epoch;
  });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const link = window.app.link.value;
        return link.state === "ready" ? link.epoch : undefined;
      }),
    )
    .not.toBe(epoch);
}

test("代理、换模型、账号名字、没交的密钥没存：关窗口要问，去别的页回来还在，不要了就不问", async ({
  page,
}) => {
  await openSettings(page);
  await closes(page);
  await proxy(page).fill("http://127.0.0.1:7899");
  await asksAbout(page, "本机代理还没有存好");
  await button(page, "先不关").click();
  await page.getByRole("button", { name: /^中档/ }).click();
  const model = page.getByRole("combobox", { name: /^模型/ });
  await model.selectOption("sample-large");
  await asksAbout(page, "中档用哪个");
  await button(page, "先不关").click();
  await row(page, "社里的中转")
    .getByRole("button", { name: "改名字和地址" })
    .click();
  await page.getByLabel("账号名字").fill("编辑部的中转");
  await asksAbout(page, "账号“社里的中转”");
  await button(page, "先不关").click();
  await row(page, "社里的").getByRole("button", { name: "换密钥" }).click();
  await page.getByLabel("新的密钥").fill(KEY);
  await asksAbout(page, "“社里的”的密钥");
  await expect(notice(page)).not.toContainText(KEY);
  await button(page, "先不关").click();

  await button(page, "书库").click();
  await button(page, "设置").click();
  await expect(proxy(page)).toHaveValue("http://127.0.0.1:7899");
  await expect(model).toHaveValue("sample-large");
  await expect(page.getByLabel("账号名字")).toHaveValue("编辑部的中转");
  await expect(page.getByLabel("新的密钥")).toHaveValue(KEY);

  await button(page, "不改了").click();
  for (const one of [
    page.getByRole("form", { name: "中档用哪个" }),
    row(page, "社里的中转"),
    row(page, "社里的"),
  ]) {
    await one.getByRole("button", { name: "取消" }).click();
  }
  await closes(page);
  await nowhere(page);
});

for (const landed of [true, false]) {
  test(`代理交出去断开，${landed ? "其实写下了" : "没有写下"}：查一下结果只看不写`, async ({
    page,
  }) => {
    await openSettings(page);
    await proxy(page).fill("http://127.0.0.1:7899");
    await cutOff(page, () => button(page, "保存代理").click(), landed);
    await check(page);
    if (landed) await expect(button(page, "不改了")).toHaveCount(0);
    else await expect(page.getByText("刚才那次没有存上")).toBeVisible();
    await settle(page);
    expect(await count(page, "settings.change")).toBe(1);
    await expect(proxy(page)).toHaveValue("http://127.0.0.1:7899");
    if (landed) return closes(page);
    await button(page, "保存代理").click();
    await expect(button(page, "不改了")).toHaveCount(0);
    expect((await now(page)).proxy).toBe("http://127.0.0.1:7899");
  });

  test(`移除账号断开，${landed ? "其实移除了" : "没有移除"}：只看不写；移除了的给入口删密钥`, async ({
    page,
  }) => {
    await openSettings(page);
    await row(page, "社里的中转").getByRole("button", { name: "移除" }).click();
    await cutOff(page, () => button(page, "确认移除").click(), landed);
    await expect(notice(page)).toContainText("还不知道“社里的中转”移除了没有");
    await check(page);
    await settle(page);
    expect(await count(page, "settings.change")).toBe(1);
    expect(await count(page, "credential.delete")).toBe(0);
    if (!landed) {
      await expect(notice(page)).toContainText("“社里的中转”没有移除");
      await expect(button(page, "再删一次密钥")).toHaveCount(0);
      return;
    }
    await expect(row(page, "社里的中转")).toHaveCount(0);
    await button(page, "再删一次密钥").click();
    await expect(button(page, "再删一次密钥")).toHaveCount(0);
    expect(await sent(page, "credential.delete")).toEqual([
      { account: "00000000-0000-4000-8000-000000000051" },
    ]);
  });
}

test("移除账号断开，提示点掉了：看出账号不在了，删密钥的入口照样在", async ({
  page,
}) => {
  await openSettings(page);
  await row(page, "社里的中转").getByRole("button", { name: "移除" }).click();
  await cutOff(page, () => button(page, "确认移除").click(), true);
  await expect(row(page, "社里的中转")).toHaveCount(0);
  await expect(button(page, "再删一次密钥")).toBeVisible();
  expect(await count(page, "credential.delete")).toBe(0);
});

const RELAY = "00000000-0000-4000-8000-000000000051";
const drop = (page: Page) => button(page, "再删一次密钥");

/** 移除写下了、回话没到，页面留着“再删一次密钥”。返回移除以前的设置。 */
async function removedOffline(page: Page): Promise<Settings> {
  await openSettings(page);
  const before = await now(page);
  await row(page, "社里的中转").getByRole("button", { name: "移除" }).click();
  await cutOff(page, () => button(page, "确认移除").click(), true);
  await expect(drop(page)).toBeVisible();
  return before;
}
/** 恢复备份，把以前的设置带回来。`tell` 是页面知道设置变了。 */
const restored = (page: Page, before: Settings, tell: boolean) =>
  page.evaluate(
    ({ before, tell }) => {
      window.fake.on("settings.read", () => before);
      window.fake.change("settings", null, tell);
    },
    { before, tell },
  );

test("移除以后恢复备份，同一个号又回来了：删密钥的入口马上收走", async ({
  page,
}) => {
  const before = await removedOffline(page);
  await restored(page, before, true);
  await expect(row(page, "社里的中转")).toBeVisible();
  await expect(drop(page)).toHaveCount(0);
  expect(await count(page, "credential.delete")).toBe(0);
});

test("恢复回来了、页面还没重读就点了删密钥：先读一遍，在用的不删，说清楚", async ({
  page,
}) => {
  const before = await removedOffline(page);
  await restored(page, before, false);
  await drop(page).click();
  await expect(notice(page)).toContainText(
    "账号“社里的中转”又在用了，它的密钥没有删",
  );
  await expect(drop(page)).toHaveCount(0);
  await settle(page);
  expect(await count(page, "credential.delete")).toBe(0);
});

test("点删密钥时账号没读成：不删，说清楚；读成了再点才删", async ({ page }) => {
  await removedOffline(page);
  const after = await now(page);
  await page.evaluate(() =>
    window.fake.on("settings.read", () => {
      throw window.failure({
        code: "STORAGE_FAILED",
        reason: { kind: "unreadable" },
      });
    }),
  );
  await drop(page).click();
  await expect(page.getByText("没有读到现在有哪些账号")).toBeVisible();
  expect(await count(page, "credential.delete")).toBe(0);
  await page.evaluate(
    (after) => window.fake.on("settings.read", () => after),
    after,
  );
  await drop(page).click();
  await expect(drop(page)).toHaveCount(0);
  expect(await sent(page, "credential.delete")).toEqual([{ account: RELAY }]);
});

for (const when of ["点以前", "读的途中"] as const) {
  test(`${when}正在恢复备份：不删密钥，说清楚`, async ({ page }) => {
    await removedOffline(page);
    const swap = () =>
      page.evaluate(() =>
        window.fake.operation("r", { kind: { name: "backup.restore" } }),
      );
    if (when === "点以前") {
      await swap();
      await expect(page.getByText("正在从备份恢复").first()).toBeVisible();
      await drop(page).click();
    } else {
      const before = await count(page, "settings.read");
      await page.evaluate(() => window.fake.hold("settings.read"));
      await drop(page).click();
      await expect
        .poll(() => count(page, "settings.read"))
        .toBeGreaterThan(before);
      await swap();
      await expect(page.getByText("正在从备份恢复").first()).toBeVisible();
      await page.evaluate(() => window.fake.release("settings.read"));
    }
    await expect(
      page.getByText("正在恢复或者合并备份，或者后台服务还没有接好"),
    ).toBeVisible();
    await settle(page);
    expect(await count(page, "credential.delete")).toBe(0);
    await expect(drop(page)).toBeVisible();
  });
}

test("代理：没等到回话就点“不改了”，再填别的，早先的不写、后填的不替他交", async ({
  page,
}) => {
  await openSettings(page);
  await proxy(page).fill("http://127.0.0.1:78");
  await cutOff(page, () => button(page, "保存代理").click(), false);
  await expect(button(page, "查一下结果")).toBeVisible();
  await button(page, "不改了").click();
  await expect(button(page, "查一下结果")).toHaveCount(0);
  await proxy(page).fill("http://127.0.0.1:1080");
  await settle(page);
  expect(await count(page, "settings.change")).toBe(1);
  await expect(proxy(page)).toHaveValue("http://127.0.0.1:1080");
  await asksAbout(page, "本机代理还没有存好");
});

test("代理没写下就断开，改回原来的再点：不写成早先的，关得掉", async ({
  page,
}) => {
  await openSettings(page);
  const before = await proxy(page).inputValue();
  await proxy(page).fill("http://127.0.0.1:78");
  await cutOff(page, () => button(page, "保存代理").click(), false);
  await proxy(page).fill(before);
  await button(page, "保存代理").click();
  await expect(button(page, "不改了")).toHaveCount(0);
  await expect(notice(page)).toBeHidden();
  await settle(page);
  expect(await count(page, "settings.change")).toBe(1);
  expect((await now(page)).proxy ?? "").toBe(before);
  await closes(page);
});

test("恢复过备份、版本号碰巧一样：换模型不拿旧的一版写，别处变过先说", async ({
  page,
}) => {
  await openSettings(page);
  await page.getByRole("button", { name: /^中档/ }).click();
  const model = page.getByRole("combobox", { name: /^模型/ });
  await model.selectOption("sample-large");
  await page.evaluate(async () => {
    const read = await window.app.client.read({ name: "settings.read" });
    const settings = structuredClone(read!.value);
    const medium = settings.tiers.find((one) => one.tier === "medium")!;
    medium.route = { ...medium.route!, model: "恢复回来的模型" };
    window.fake.on("settings.read", () => settings);
  });
  await disconnect(page);
  await button(page, "就用这个").click();
  await expect(page.getByRole("form", { name: "中档用哪个" })).toContainText(
    "中档（现在是“恢复回来的模型”）",
  );
  await expect(model).toHaveValue("sample-large");
  await settle(page);
  expect(await count(page, "settings.change")).toBe(0);
});

test("找一家打字：正填着的表单和密钥都不收", async ({ page }) => {
  await openSettings(page);
  await row(page, NEW).getByRole("button", { name: "添加" }).click();
  await page.getByLabel("账号名字").fill("社里的套餐");
  await page.getByLabel(`${NEW}的密钥`).fill(KEY);
  await row(page, "社里的").getByRole("button", { name: "换密钥" }).click();
  await page.getByLabel("新的密钥").fill(`${KEY}-2`);
  await page.getByLabel("找一家").fill("官方客户端");
  await expect(page.getByLabel("账号名字")).toHaveValue("社里的套餐");
  await expect(page.getByLabel(`${NEW}的密钥`)).toHaveValue(KEY);
  await expect(page.getByLabel("新的密钥")).toHaveValue(`${KEY}-2`);
  await expect(row(page, "社里的中转")).toHaveCount(0);
});

test("换密钥交出去以后点取消，没存上照样说", async ({ page }) => {
  await openSettings(page);
  await page.evaluate(() => {
    window.fake.on("credential.replace", () => {
      throw window.failure({
        code: "CREDENTIAL_FAILED",
        reason: { kind: "denied" },
      });
    });
    window.fake.hold("credential.replace");
  });
  const one = row(page, "社里的");
  await one.getByRole("button", { name: "换密钥" }).click();
  await page.getByLabel("新的密钥").fill(KEY);
  await button(page, "保存密钥").click();
  await one.getByRole("button", { name: "取消" }).click();
  await expect(one).toContainText("正在存密钥");
  await page.evaluate(() => window.fake.release("credential.replace"));
  await expect(one.getByRole("alert")).toBeVisible();
  await expect(one).toContainText("要再试就重新贴一次");
  await nowhere(page);
  await one.getByRole("button", { name: "知道了" }).click();
  await expect(one.getByRole("alert")).toHaveCount(0);
  await closes(page);
});

test("密钥现在的情况没读到：不说成还没有填", async ({ page }) => {
  await openSettings(page);
  await page.evaluate(() => {
    window.fake.on("credential.status", () => {
      throw window.failure({
        code: "STORAGE_FAILED",
        reason: { kind: "unreadable" },
      });
    });
  });
  // 离开时间长了，读过的不留，要从头读。
  await page.evaluate(() => {
    window.app.cache.restarted();
  });
  await row(page, NEW).getByRole("button", { name: "添加" }).click();
  await page.getByLabel(`${NEW}的密钥`).fill(KEY);
  await button(page, "保存账号").click();
  const added = row(page, NEW).first();
  await expect(added).toContainText("再试一次");
  await expect(added.getByRole("button", { name: "填写密钥" })).toHaveCount(0);
  await expect(added.getByRole("button", { name: "换密钥" })).toBeDisabled();
});

test("接一家断开、账号其实存上了：查一下结果只看，密钥等再点一次才交", async ({
  page,
}) => {
  await openSettings(page);
  await row(page, NEW).getByRole("button", { name: "添加" }).click();
  await page.getByLabel(`${NEW}的密钥`).fill(KEY);
  await cutOff(page, () => button(page, "保存账号").click(), true);
  await check(page);
  await expect(region(page, "用密钥接入")).toContainText("密钥还没有交");
  await settle(page);
  expect(await count(page, "credential.write")).toBe(0);
  await expect(page.getByLabel(`${NEW}的密钥`)).toHaveValue(KEY);
  await button(page, "保存账号").click();
  await expect(page.getByLabel(`${NEW}的密钥`)).toHaveCount(0);
  expect(await sent(page, "credential.write")).toMatchObject([{ secret: KEY }]);
  const ids = (await sent(page, "settings.change")).map(
    (one) => one.changes[0].account.id,
  );
  expect(new Set(ids).size).toBe(1);
  await nowhere(page);
});

test("三档都用这一条：三档一起换，交的是同一条", async ({ page }) => {
  await openSettings(page);
  await page.getByRole("button", { name: /^中档/ }).click();
  await page
    .getByRole("combobox", { name: /^模型/ })
    .selectOption("sample-large");
  await page.getByLabel("三档都用这一条").check();
  await button(page, "就用这个").click();
  await expect(page.getByRole("form", { name: "中档用哪个" })).toHaveCount(0);
  const [{ changes }] = await sent(page, "settings.change");
  expect(changes.map((one: { tier: string }) => one.tier)).toEqual([
    "low",
    "medium",
    "high",
  ]);
  expect(
    new Set(changes.map((one: any) => JSON.stringify(one.route))).size,
  ).toBe(1);
  expect(changes[0].route.model).toBe("sample-large");
});

test("键盘拨开关：存完焦点还在开关上", async ({ page }) => {
  await openSettings(page);
  const auto = page.getByRole("switch", { name: /到点自动继续/ });
  await auto.focus();
  await page.evaluate(() => window.fake.hold("settings.change"));
  await page.keyboard.press("Space");
  await expect.poll(() => count(page, "settings.change")).toBe(1);
  // 存的途中再按一下不算。
  await page.keyboard.press("Space");
  await page.evaluate(() => window.fake.release("settings.change"));
  await expect(auto).toBeChecked();
  await expect(auto).toBeFocused();
  expect(await count(page, "settings.change")).toBe(1);
});
