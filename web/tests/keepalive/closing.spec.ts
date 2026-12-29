import { expect, type Page, test } from "@playwright/test";
import {
  away,
  begin,
  box,
  button,
  caret,
  disk,
  linked,
  notice,
  open,
  order,
  status,
} from "./support";

// 关窗口的问话摆在眼前时，字又存好了、又没写成：这句话跟着改口，不另弹一条。

const SAFE = "这台电脑上记着";
const STORING = "这台电脑上正在记，还没有记完";
const LOST = "没有记下来";
const ASKED = "窗口先没有关";

const close = (page: Page) => page.evaluate(() => window.library.askToClose());
const answers = (page: Page) =>
  page.evaluate(() => window.library.closeAnswers);

/** 从现在起提示条说过的每一句。 */
async function listen(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const said: string[] = [];
    (window as unknown as { said: string[] }).said = said;
    const look = (): void => {
      const all = [...document.querySelectorAll("[role=alert]")];
      const now = all.map((one) => one.textContent).join("｜");
      if (now && now !== said.at(-1)) said.push(now);
    };
    new MutationObserver(look).observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  });
  return () =>
    page.evaluate(() => (window as unknown as { said: string[] }).said);
}

/** 服务停着，打几个字就关窗口。 */
async function stoppedTyping(page: Page, words: string): Promise<void> {
  await caret(page, 1);
  await order(page, "stop");
  await expect(status(page)).toHaveText("后台服务已停下");
  await page.keyboard.insertText(words);
  await close(page);
  await expect(notice(page)).toContainText(ASKED);
}

test.beforeEach(async ({ page }) => {
  await open(page);
});

test("正文，服务停着：还在写的说正在记，写成了改口说记着", async ({ page }) => {
  const said = await listen(page);
  await disk(page, { ms: 700 });
  await stoppedTyping(page, "慢慢存的字");
  await expect(notice(page)).toContainText(STORING);
  await expect(notice(page)).toContainText(SAFE);
  await expect(notice(page)).toContainText(ASKED);
  await expect(notice(page)).toHaveCount(1);
  const all = (await said()).filter((one) => one.includes(ASKED));
  expect(all[0]).toContain(STORING);
  expect(all[0]).not.toContain(SAFE);
  // 一直是关窗口的那几个按钮，按哪个都算数。
  await button(page, "先不关").click();
  await expect(notice(page)).not.toContainText(ASKED);
  expect(await answers(page)).toEqual([false]);
});

test("正文，服务停着：写不成的改口说没有记下来", async ({ page }) => {
  await disk(page, { ms: 700, fail: "" });
  await stoppedTyping(page, "记不下的字");
  await expect(notice(page)).toContainText(STORING);
  await expect(notice(page)).toContainText(LOST);
  await expect(notice(page)).toContainText(ASKED);
});

test("正文，服务停着：过了 1 秒才写成的，也改口说记着", async ({ page }) => {
  await disk(page, { ms: 1700 });
  await stoppedTyping(page, "很慢的字");
  await expect(notice(page)).toContainText(LOST);
  await expect(notice(page)).toContainText(SAFE, { timeout: 15_000 });
  await expect(notice(page)).toContainText(ASKED);
});

test("正文：问着的时候又接着打，没写成的不能还说记着", async ({ page }) => {
  await stoppedTyping(page, "头一句");
  await expect(notice(page)).toContainText(SAFE);
  await disk(page, { fail: "后一句" });
  await caret(page, 3);
  await page.keyboard.insertText("后一句");
  await expect(notice(page)).toContainText(LOST);
  await expect(notice(page)).toContainText("有 2 段还没保存");
  await expect(notice(page)).toContainText(ASKED);
});

test("正文：问着的时候服务停了，什么时候存进去跟着改口", async ({ page }) => {
  await caret(page, 1);
  await away(page);
  await page.keyboard.insertText("断开时的字");
  await close(page);
  await expect(notice(page)).toContainText(ASKED);
  await expect(notice(page)).toContainText("接上以后自己存进去");
  await order(page, "stop");
  await order(page, "comeBack");
  await expect(notice(page)).toContainText("重新打开本软件以后接着存");
  await expect(notice(page)).toContainText(ASKED);
});

test("正文：问着的时候都存进去了，不再说没有保存，能直接关", async ({
  page,
}) => {
  await page.evaluate(() => window.library.hold("manuscript.commit_edit"));
  await caret(page, 1);
  await page.keyboard.insertText("等着存的字");
  await close(page);
  await expect(notice(page)).toContainText("还有文字没有保存");
  await page.evaluate(() => window.library.release("manuscript.commit_edit"));
  await expect(notice(page)).toContainText("都存好了");
  await expect(notice(page)).not.toContainText("没有保存");
  await button(page, "关闭窗口").click();
  expect(await answers(page)).toEqual([false, true]);
});

test("批注：过了 1 秒才写成的，改口说记着，也给先关", async ({ page }) => {
  await disk(page, { ms: 2500 });
  await begin(page, "写到一半");
  await close(page);
  await expect(notice(page)).toContainText(LOST);
  await expect(button(page, "先关，下次接着写")).toBeHidden();
  await expect(notice(page)).toContainText(SAFE, { timeout: 15_000 });
  await expect(notice(page)).toContainText(ASKED);
  await button(page, "先关，下次接着写").click();
  expect(await answers(page)).toEqual([false, true]);
});

test("批注：问着的时候又接着写，没写成的不能还说记着，也不给先关", async ({
  page,
}) => {
  await begin(page, "头一遍");
  await close(page);
  await expect(notice(page)).toContainText(SAFE);
  await disk(page, { ms: 700, fail: "接着写的" });
  await box(page).fill("头一遍，接着写的");
  await expect(notice(page)).toContainText(STORING);
  await expect(button(page, "先关，下次接着写")).toBeHidden();
  await expect(notice(page)).toContainText(LOST);
  await expect(notice(page)).toContainText("头一遍，接着写的");
  await expect(notice(page)).toContainText(ASKED);
});

test("批注，服务停着：和没保存的字一起问，写成了一起改口", async ({ page }) => {
  await disk(page, { ms: 2500 });
  await begin(page, "写到一半");
  await stoppedTyping(page, "没存的字");
  await expect(notice(page)).toContainText("写到一半");
  await expect(notice(page)).toContainText("另存后关闭的，下次打开还在", {
    timeout: 15_000,
  });
  await expect(notice(page)).not.toContainText(LOST, { timeout: 15_000 });
  await expect(notice(page)).toContainText("重新打开本软件以后接着存");
  await expect(notice(page)).toContainText(ASKED);
});

test("收起来的问话，后来写成了不再弹出来", async ({ page }) => {
  await disk(page, { ms: 2500 });
  await begin(page, "写到一半");
  await close(page);
  await expect(notice(page)).toContainText(ASKED);
  await button(page, "回去接着写").click();
  await expect(notice(page)).toBeHidden();
  await page.waitForTimeout(3000);
  await expect(notice(page)).toBeHidden();
});

test("断着的提示头一次出来，还在写的不先说记着", async ({ page }) => {
  await caret(page, 1);
  await disk(page, { ms: 700 });
  await away(page);
  // 1.5 秒后提示条才出来。这时正打着字。
  await page.waitForTimeout(1300);
  const said = await listen(page);
  await page.keyboard.type("提示出来时正在打的字", { delay: 60 });
  await expect(notice(page)).toContainText(SAFE);
  const [first] = (await said()).filter((one) => one.includes("还没保存"));
  expect(first).toContain(STORING);
  expect(first).not.toContain(SAFE);
});

test.describe("等编辑选留哪一份的那几份，写进本机用了 1.7 秒", () => {
  test.beforeEach(async ({ page }) => {
    await caret(page, 1);
    await away(page);
    await page.keyboard.type("我的");
    await page.evaluate(() =>
      window.library.restored(0, { 1: "恢复回来的一段。" }),
    );
    await page.waitForTimeout(700);
    await disk(page, { ms: 1700 });
    await order(page, "comeBack");
    await linked(page);
    await expect(button(page, "用我的草稿")).toBeVisible();
  });

  test("正问着关不关的，写成了改口", async ({ page }) => {
    await close(page);
    await expect(notice(page)).toContainText(LOST);
    await expect(notice(page)).toContainText("有 1 处要你选", {
      timeout: 15_000,
    });
    await expect(notice(page)).toContainText(SAFE);
    await expect(notice(page)).not.toContainText(LOST);
    await button(page, "先不关").click();
    await expect(button(page, "用我的草稿")).toBeVisible();
  });

  test("写成以后再关，直接就关", async ({ page }) => {
    await page.waitForTimeout(4500);
    await close(page);
    await expect.poll(() => answers(page)).toEqual([true]);
  });
});
