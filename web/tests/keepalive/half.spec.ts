import { expect, type Page, test } from "@playwright/test";
import {
  away,
  button,
  crash,
  drafts,
  kept,
  line,
  linked,
  notice,
  open,
  openBook,
  order,
  painted,
  reopen,
  status,
} from "./support";

// 写到一半的批注：换书、断线、页面没了、强行结束，回来都还在原处；交出去、不要了才清掉。

const box = (page: Page) => page.getByRole("textbox", { name: "批注内容" });
const reply = (page: Page) => page.getByRole("textbox", { name: "回复内容" });
const added = (page: Page) => page.evaluate(() => window.library.added);
const handled = (page: Page) => page.evaluate(() => window.library.handled);

/** 右栏没开就打开。 */
async function rail(page: Page): Promise<void> {
  const add = button(page, "加批注");
  if (!(await add.isVisible())) await button(page, "批注").click();
  await expect(add).toBeVisible();
}

/** 选中第 2 段开头两个字，写一条没写完的批注。 */
async function begin(page: Page, text = "这里要再查"): Promise<void> {
  await rail(page);
  await line(page, 2).click({ position: { x: 1, y: 12 } });
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await painted(page);
  await button(page, "加批注").click();
  await box(page).fill(text);
}

/** 在作者的那条批注上写一句没写完的回复。 */
async function beginReply(page: Page, text = "已经核过"): Promise<void> {
  await page.evaluate(() => window.library.comment(0, 1, "这里对吗"));
  await rail(page);
  await button(page, "回复").click();
  await reply(page).fill(text);
}

const PLACE = { paragraph: "book-0-p2", start: 0, end: 2 };

test.beforeEach(async ({ page }) => {
  await open(page);
});

test("开了三本别的书再回来，字还在，加得上", async ({ page }) => {
  await begin(page);
  for (const name of ["乙书", "丙书", "丁书", "戊书"]) {
    await openBook(page, name);
  }
  expect(await kept(page)).toContain("甲书");
  await openBook(page, "甲书");
  await expect(box(page)).toHaveValue("这里要再查");
  await button(page, "记下").click();
  await expect.poll(() => added(page)).toHaveLength(1);
  const [one] = await added(page);
  expect(one).toMatchObject({ body: "这里要再查", position: PLACE });
  await expect(box(page)).toBeHidden();
  await expect.poll(() => drafts(page)).toBe(0);
});

test("在书库时服务断了又接上，回来字还在", async ({ page }) => {
  await begin(page);
  await button(page, "书库").click();
  await away(page);
  await order(page, "comeBack");
  await linked(page);
  await painted(page);
  await button(page, "甲书").click();
  await expect(box(page)).toHaveValue("这里要再查");
});

test("强行结束以后，新加的那条还在，照原来选的地方加", async ({ page }) => {
  await begin(page);
  await expect.poll(() => drafts(page)).toBe(1);
  const next = await crash(page);
  await expect(status(next)).toHaveText("已保存");
  await expect(box(next)).toHaveValue("这里要再查");
  await expect(next.getByRole("complementary")).toContainText("加在“甲书”");
  await button(next, "记下").click();
  await expect.poll(() => added(next)).toHaveLength(1);
  const [one] = await added(next);
  expect(one).toMatchObject({ body: "这里要再查", position: PLACE });
  await expect.poll(() => drafts(next)).toBe(0);
});

test("回来以后原来那几个字变了，不往别处加，等编辑重新选", async ({ page }) => {
  await begin(page);
  await expect.poll(() => drafts(page)).toBe(1);
  await page.evaluate(() => window.library.elsewhere(0, 2, "别处改过的一段。"));
  const next = await crash(page);
  await expect(status(next)).toHaveText("已保存");
  await button(next, "记下").click();
  await expect(notice(next)).toContainText("重新选");
  expect(await added(next)).toEqual([]);
  await expect(box(next)).toHaveValue("这里要再查");
  await line(next, 4).click({ position: { x: 1, y: 12 } });
  await next.keyboard.press("Shift+ArrowRight");
  await painted(next);
  await button(next, "记下").click();
  await expect.poll(() => added(next)).toHaveLength(1);
  const [one] = await added(next);
  expect(one!.position).toEqual({ paragraph: "book-0-p4", start: 0, end: 1 });
});

test("强行结束以后，卡片里的回复还在那张卡片上", async ({ page }) => {
  await beginReply(page);
  await expect.poll(() => drafts(page)).toBe(1);
  const next = await crash(page);
  await expect(status(next)).toHaveText("已保存");
  await expect(reply(next)).toHaveValue("已经核过");
  await next.locator(".ai7-card form button.primary").click();
  await expect.poll(() => handled(next)).toHaveLength(1);
  expect((await handled(next))[0]).toMatchObject({
    kind: "reply",
    mark: "mark-0-1",
    body: "已经核过",
  });
  await expect.poll(() => drafts(next)).toBe(0);
});

test.describe("服务收下了，本机那份还没清掉就强行结束", () => {
  const sent = (page: Page, name: "marks.add" | "marks.change") =>
    page.evaluate(
      (name) => window.library.hold(name, { answered: true }),
      name,
    );

  test("新加的那条已经在稿件里，不再摆出来叫人加第二遍", async ({ page }) => {
    await begin(page, "第一个想法");
    // 写完以后又改选了别处，记下的是最后选的那里。
    await line(page, 4).click({ position: { x: 1, y: 12 } });
    await page.keyboard.press("Shift+ArrowRight");
    await painted(page);
    await sent(page, "marks.add");
    await button(page, "记下").click();
    await expect.poll(() => added(page)).toHaveLength(1);
    expect(await drafts(page)).toBe(1);
    const next = await crash(page);
    await expect(status(next)).toHaveText("已保存");
    await expect.poll(() => drafts(next)).toBe(0);
    await rail(next);
    await expect(next.locator(".ai7-card")).toContainText("第一个想法");
    await expect(box(next)).toBeHidden();
  });

  test("回复也一样", async ({ page }) => {
    await beginReply(page);
    await sent(page, "marks.change");
    await page.locator(".ai7-card form button.primary").click();
    await expect.poll(() => handled(page)).toHaveLength(1);
    expect(await drafts(page)).toBe(1);
    const next = await crash(page);
    await expect(status(next)).toHaveText("已保存");
    await expect.poll(() => drafts(next)).toBe(0);
    await rail(next);
    await expect(button(next, "回复")).toBeVisible();
    await expect(reply(next)).toBeHidden();
  });
});

test("取消了、删空了，就不留着", async ({ page }) => {
  await begin(page);
  await expect.poll(() => drafts(page)).toBe(1);
  await button(page, "取消").click();
  await expect.poll(() => drafts(page)).toBe(0);
  await beginReply(page);
  await expect.poll(() => drafts(page)).toBe(1);
  await reply(page).fill("");
  await expect.poll(() => drafts(page)).toBe(0);
  await reopen(page);
  await expect(status(page)).toHaveText("已保存");
  await rail(page);
  await expect(box(page)).toBeHidden();
  await expect(reply(page)).toBeHidden();
});

test("写着批注，换成加备注，写的字还在", async ({ page }) => {
  await begin(page);
  await button(page, "加备注").click();
  await expect(page.getByRole("textbox", { name: "备注内容" })).toHaveValue(
    "这里要再查",
  );
});

test.describe("关窗口", () => {
  const close = (page: Page) =>
    page.evaluate(() => window.library.askToClose());
  const answers = (page: Page) =>
    page.evaluate(() => window.library.closeAnswers);

  test("新加的、卡片里的都提一声；先关的话，下次还在", async ({ page }) => {
    await begin(page);
    await beginReply(page);
    await expect.poll(() => drafts(page)).toBe(2);
    await close(page);
    await expect(notice(page)).toContainText("2 处写到一半");
    await expect(notice(page)).toContainText("这里要再查");
    await expect(notice(page)).toContainText("这台电脑上记着");
    expect(await answers(page)).toEqual([false]);
    await button(page, "先关，下次接着写").click();
    await expect.poll(() => answers(page)).toEqual([false, true]);
    await reopen(page);
    await expect(status(page)).toHaveText("已保存");
    await expect(box(page)).toHaveValue("这里要再查");
    await expect(reply(page)).toHaveValue("已经核过");
  });

  test("说了不要，下次就没有了", async ({ page }) => {
    await begin(page);
    await beginReply(page);
    await expect.poll(() => drafts(page)).toBe(2);
    await close(page);
    await button(page, "不要这些字，直接关").click();
    await expect.poll(() => answers(page)).toEqual([false, true]);
    expect(await drafts(page)).toBe(0);
  });

  test("“回去接着写”回到新加的那条", async ({ page }) => {
    await begin(page);
    await button(page, "设置").click();
    await close(page);
    await button(page, "回去接着写").click();
    await expect(box(page)).toHaveValue("这里要再查");
    await expect(box(page)).toBeFocused();
  });

  test("本机记不下来的，说清楚关了就没了", async ({ page }) => {
    await page.addInitScript(() => {
      IDBFactory.prototype.open = () => {
        throw new Error("存不了");
      };
    });
    await reopen(page);
    await button(page, "先不管").click();
    await begin(page);
    await close(page);
    await expect(notice(page)).toContainText("关了这些字就没了");
    await expect(button(page, "先关，下次接着写")).toBeHidden();
  });
});
