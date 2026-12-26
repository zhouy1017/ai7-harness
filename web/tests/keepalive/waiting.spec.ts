import { expect, type Page, test } from "@playwright/test";
import {
  added,
  away,
  begin,
  beginReply,
  box,
  button,
  handled,
  linked,
  notice,
  open,
  order,
  pick,
  reply,
} from "./support";

// 断开时交的那一条还在等，又点了别的：不能没有反应。断开的那条提示摆出来以后也一样。

const BUSY = "上一步还没有做完";
const outage = (page: Page) =>
  expect(notice(page)).toContainText("后台服务断开了");
const back = async (page: Page) => {
  await order(page, "comeBack");
  await linked(page);
};

test.beforeEach(({ page }) => open(page));

test("正问着关不关，不拿这句盖掉它", async ({ page }) => {
  await begin(page, "头一条");
  await away(page);
  await button(page, "记下").click();
  await pick(page, 4);
  await page.evaluate(() => window.library.askToClose());
  await expect(notice(page)).toContainText("窗口先没有关", { timeout: 8000 });
  await button(page, "高亮").click();
  await page.waitForTimeout(500);
  await expect(notice(page)).toContainText("窗口先没有关");
});

for (const long of [false, true]) {
  const when = long ? "断开了好一会儿" : "刚断开";

  test(`${when}，再点高亮`, async ({ page }) => {
    await begin(page, "头一条");
    await away(page);
    await button(page, "记下").click();
    if (long) await outage(page);
    await pick(page, 4);
    await button(page, "高亮").click();
    await expect(notice(page)).toContainText(BUSY);
    await button(page, "知道了").click();
    await outage(page);
    await back(page);
    await expect.poll(() => added(page)).toHaveLength(1);
    await expect(notice(page)).toBeHidden();
    // 做完了就能再点。
    await pick(page, 4);
    await button(page, "高亮").click();
    await expect
      .poll(async () => (await added(page)).map(({ kind }) => kind))
      .toEqual(["comment", "highlight"]);
  });

  test(`${when}，又写了一条再记下：字还在框里`, async ({ page }) => {
    await begin(page, "头一条");
    await away(page);
    await button(page, "记下").click();
    if (long) await outage(page);
    await pick(page, 4);
    await box(page).fill("第二条");
    await button(page, "记下").click();
    await expect(notice(page)).toContainText(BUSY);
    await expect(notice(page)).toContainText("写好的字都在");
    await back(page);
    await expect.poll(() => added(page)).toHaveLength(1);
    await expect(notice(page)).toBeHidden();
    await expect(box(page)).toHaveValue("第二条");
    await button(page, "记下").click();
    await expect
      .poll(async () => (await added(page)).map(({ body }) => body))
      .toEqual(["头一条", "第二条"]);
  });

  test(`${when}，新批注等着，再点回复`, async ({ page }) => {
    await beginReply(page, "回一句");
    await begin(page, "头一条");
    await away(page);
    await button(page, "记下").click();
    if (long) await outage(page);
    await page.locator(".ai7-card form button.primary").click();
    await expect(notice(page)).toContainText(BUSY);
    await back(page);
    await expect.poll(() => added(page)).toHaveLength(1);
    await expect(reply(page)).toHaveValue("回一句");
    expect(await handled(page)).toEqual([]);
  });

  test(`${when}，同一条又点一下记下`, async ({ page }) => {
    await begin(page, "头一条");
    await away(page);
    await button(page, "记下").click();
    if (long) await outage(page);
    await button(page, "记下").click();
    await expect(notice(page)).toContainText("刚才那一下还没有做完");
    await back(page);
    await expect.poll(() => added(page)).toHaveLength(1);
    await expect(notice(page)).toBeHidden();
  });
}
