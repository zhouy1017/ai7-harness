import { expect, type Page, test } from "@playwright/test";
import {
  away,
  begin,
  box,
  button,
  caret,
  commits,
  composing,
  crash,
  disk,
  line,
  notice,
  open,
  openBook,
  order,
  reopen,
  saved,
  status,
  written,
} from "./support";

// 页面突然没了，最后打的几个字还没有记下来：下次打开这本书说一句。平常关窗口、换书的不说。

const SAID =
  "页面刚才意外关了，已经接着打开。最后打的几个字可能没有记下来，请看一眼。";
const close = (page: Page) => page.evaluate(() => window.library.askToClose());
const closed = (page: Page) =>
  expect
    .poll(() => page.evaluate(() => window.library.closeAnswers.at(-1)))
    .toBe(true);

/** 重新打开以后，什么也没有说。 */
async function quietly(page: Page): Promise<void> {
  await expect(status(page)).toHaveText("已保存");
  await page.waitForTimeout(300);
  await expect(notice(page)).toBeHidden();
}

test.beforeEach(async ({ page }) => {
  await open(page);
});

test("字还没有记下来页面就没了：说一次，能收起来，再开不说", async ({
  page,
}) => {
  await disk(page, { ms: 20_000 });
  await caret(page, 1);
  await page.keyboard.insertText("没来得及记的字");
  const next = await crash(page);
  await expect(notice(next)).toContainText(SAID);
  // 不挡着打字，也不拦着看别的。
  await caret(next, 1);
  await next.keyboard.insertText("接着打");
  await expect.poll(() => saved(next, 0, 1)).toMatch(/^接着打甲书/);
  await expect(notice(next)).toContainText(SAID);
  await button(next, "知道了").click();
  await expect(notice(next)).toBeHidden();
  await reopen(next);
  await quietly(next);
});

test("没有去点“知道了”，下次打开也不再说", async ({ page }) => {
  await disk(page, { ms: 20_000 });
  await caret(page, 1);
  await page.keyboard.insertText("没来得及记的字");
  const next = await crash(page);
  await expect(notice(next)).toContainText(SAID);
  await reopen(next);
  await quietly(next);
});

test("拼音还没选定，页面就没了：也说", async ({ page }) => {
  await caret(page, 1);
  const { write } = await composing(page);
  await write("guihua");
  await expect(line(page, 1)).toContainText("guihua");
  const next = await crash(page);
  await expect(notice(next)).toContainText(SAID);
});

test("批注没有记下来页面就没了：也说，说的是那本书", async ({ page }) => {
  await openBook(page, "乙书");
  await openBook(page, "甲书");
  await disk(page, { ms: 20_000 });
  await begin(page, "没来得及记的批注");
  const next = await crash(page);
  await openBook(next, "乙书");
  await quietly(next);
  await openBook(next, "甲书");
  await expect(notice(next)).toContainText(SAID);
});

test("打的字、写的批注都记下了，页面没了：不用说", async ({ page }) => {
  await away(page);
  await caret(page, 1);
  await page.keyboard.insertText("记下了的字");
  await written(page, "记下了的字");
  await begin(page, "记下了的批注");
  await written(page, "记下了的批注");
  await page.waitForTimeout(200);
  const next = await crash(page);
  await expect(box(next)).toHaveValue("记下了的批注");
  await quietly(next);
});

test("本机记不下，可是交上去了：不用说", async ({ page }) => {
  await disk(page, { fail: "" });
  await caret(page, 1);
  await page.keyboard.insertText("交上去的字");
  await expect.poll(() => commits(page)).toHaveLength(1);
  await expect(status(page)).toHaveText("已保存");
  await reopen(page);
  await quietly(page);
});

test.describe("平常的都不说", () => {
  test("没有记下来，编辑选了“不保存，直接关”", async ({ page }) => {
    await disk(page, { fail: "" });
    await caret(page, 1);
    await order(page, "stop");
    await page.keyboard.insertText("不要的字");
    await expect(notice(page)).toContainText("没有记下来");
    await close(page);
    await button(page, "不保存，直接关").click();
    await closed(page);
    await reopen(page);
    await quietly(page);
  });

  test("没有记下来，另存以后关", async ({ page }) => {
    await disk(page, { fail: "" });
    await caret(page, 1);
    await order(page, "stop");
    await page.keyboard.insertText("另存的字");
    await expect(notice(page)).toContainText("没有记下来");
    await close(page);
    await button(page, "另存后关闭").click();
    await closed(page);
    await reopen(page);
    await quietly(page);
  });

  test("没有记下来的批注，编辑选了不要", async ({ page }) => {
    await disk(page, { fail: "" });
    await begin(page, "不要的批注");
    await close(page);
    await button(page, "不要这些字，直接关").click();
    await closed(page);
    await reopen(page);
    await quietly(page);
  });

  test("打着字就关窗口，字都存好了", async ({ page }) => {
    await caret(page, 1);
    await page.keyboard.insertText("最后几个字");
    await close(page);
    await closed(page);
    await reopen(page);
    await quietly(page);
    expect(await saved(page, 0, 1)).toMatch(/^最后几个字甲书/);
  });

  test("打着字就换到别的书，前面那本放掉了", async ({ page }) => {
    await caret(page, 1);
    await page.keyboard.insertText("换书前的字");
    for (const name of ["乙书", "丙书", "丁书", "戊书"]) {
      await openBook(page, name);
    }
    await expect(status(page)).toHaveText("已保存");
    await openBook(page, "甲书");
    await quietly(page);
    await reopen(page);
    await quietly(page);
  });

  test("写了又取消的批注", async ({ page }) => {
    await disk(page, { ms: 3000 });
    await begin(page, "不写了");
    await button(page, "取消").click();
    await reopen(page);
    await quietly(page);
  });
});
