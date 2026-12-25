import { expect, type Page, test } from "@playwright/test";
import {
  button,
  caret,
  commits,
  line,
  notice,
  open,
  paste,
  redo,
  right,
  same,
  undo,
} from "./support";

// 拆段、并段、跨段删改、粘贴几段、改标题层级。每一样都是一步，撤得回，也重做得了。

const [HEAD, ONE, TWO, THREE] = [
  "头一章",
  "院子里的桂花开了一半。",
  "他把信又看了一遍。",
  "明天还来吗？",
];

const top = async (page: Page, many: number) =>
  (await same(page)).slice(0, many);
const levels = (page: Page, many: number) =>
  page.evaluate(
    (many) => window.service.kept.all.slice(0, many).map(({ level }) => level),
    many,
  );

/** 做一件事，结果对；撤一次回到原样，重做又是做完的样子。 */
async function step(page: Page, act: () => Promise<unknown>, now: string[]) {
  const before = await same(page);
  const made = await page.evaluate(() => window.service.kept.done.length);
  await act();
  expect(await top(page, now.length)).toEqual(now);
  const all = await same(page);
  expect(await page.evaluate(() => window.service.kept.done.length)).toBe(
    made + 1,
  );
  const saved = await page.evaluate(() => window.service.kept.all);
  await undo(page);
  await expect
    .poll(() => page.evaluate(() => window.service.kept.undone.length))
    .toBe(1);
  expect(await same(page)).toEqual(before);
  await redo(page);
  await expect
    .poll(() => page.evaluate(() => window.service.kept.undone.length))
    .toBe(0);
  expect(await same(page)).toEqual(all);
  expect(await page.evaluate(() => window.service.kept.all)).toEqual(saved);
}

test.beforeEach(async ({ page }) => {
  await open(page);
});

test("回车把一段拆成两段，接着打在后一段", async ({ page }) => {
  await caret(page, 1, "start");
  await right(page, 3);
  await step(page, () => page.keyboard.press("Enter"), [
    HEAD!,
    "院子里",
    "的桂花开了一半。",
    TWO!,
  ]);
  await caret(page, 2, "end");
  await page.keyboard.press("Enter");
  await page.keyboard.type("后");
  expect((await top(page, 4))[3]).toBe("后");
});

test("在段首、段末回车，加的是空段，原来的段还是原来的号", async ({ page }) => {
  const id = (nth: number) =>
    page.evaluate((nth) => window.service.kept.all[nth]!.id, nth);
  const old = await id(1);
  await caret(page, 1, "start");
  await page.keyboard.press("Enter");
  expect(await top(page, 3)).toEqual([HEAD, "", ONE]);
  expect(await id(2)).toBe(old);
  await caret(page, 2, "end");
  await page.keyboard.press("Enter");
  await page.keyboard.type("新");
  expect(await top(page, 5)).toEqual([HEAD, "", ONE, "新", TWO]);
  expect(await id(2)).toBe(old);
});

test("标题末尾回车，新的一段是正文", async ({ page }) => {
  await caret(page, 0, "end");
  await page.keyboard.press("Enter");
  await page.keyboard.type("正文");
  expect(await top(page, 3)).toEqual([HEAD, "正文", ONE]);
  expect(await levels(page, 2)).toEqual([1, 0]);
});

test("段首退格、段末删除，并成一段", async ({ page }) => {
  await caret(page, 2, "start");
  await step(page, () => page.keyboard.press("Backspace"), [
    HEAD!,
    ONE! + TWO!,
    THREE!,
  ]);
  await caret(page, 1, "end");
  await step(page, () => page.keyboard.press("Delete"), [
    HEAD!,
    ONE! + TWO! + THREE!,
    "第二章",
  ]);
});

test("空段后面的标题往前退格，标题还是标题", async ({ page }) => {
  await caret(page, 3, "end");
  await page.keyboard.press("Enter");
  await caret(page, 5, "start");
  await page.keyboard.press("Backspace");
  expect((await top(page, 5))[4]).toBe("第二章");
  expect((await levels(page, 5))[4]).toBe(1);
});

test("全文最前面退格、最后面删除，什么也不发生", async ({ page }) => {
  await caret(page, 0, "start");
  await page.keyboard.press("Backspace");
  await caret(page, 64, "end");
  await page.keyboard.press("Delete");
  await page.waitForTimeout(500);
  expect(await commits(page)).toEqual([]);
  await same(page);
});

test.describe("选中几段", () => {
  /** 从第 1 段第 2 个字后，选到第 3 段第 2 个字后。 */
  test.beforeEach(async ({ page }) => {
    await caret(page, 1, "start");
    await right(page, 2);
    await right(page, ONE!.length - 2 + 1 + TWO!.length + 1 + 2, true);
    // 浏览器过一会儿才把新选区告诉编辑器。
    await page.waitForTimeout(50);
  });

  test("删除", async ({ page }) => {
    await step(page, () => page.keyboard.press("Delete"), [
      HEAD!,
      "院子还来吗？",
      "第二章",
    ]);
  });

  test("直接打字换掉，接着打的字也在", async ({ page }) => {
    await step(page, () => page.keyboard.type("新"), [
      HEAD!,
      "院子新还来吗？",
      "第二章",
    ]);
  });

  test("回车", async ({ page }) => {
    await step(page, () => page.keyboard.press("Enter"), [
      HEAD!,
      "院子",
      "还来吗？",
      "第二章",
    ]);
  });

  test("粘贴几段", async ({ page }) => {
    await step(page, () => paste(page, "甲\r\n乙\r\n丙\r\n"), [
      HEAD!,
      "院子甲",
      "乙",
      "丙还来吗？",
      "第二章",
    ]);
  });

  test("剪掉再粘回来，还是那几段", async ({ page }) => {
    const before = await same(page);
    const text = await page.locator(".ai7-editor").evaluate((editor) => {
      const clipboardData = new DataTransfer();
      editor.dispatchEvent(
        new ClipboardEvent("cut", {
          clipboardData,
          bubbles: true,
          cancelable: true,
        }),
      );
      return clipboardData.getData("text/plain");
    });
    expect(text).toBe("里的桂花开了一半。\n他把信又看了一遍。\n明天");
    expect(await top(page, 2)).toEqual([HEAD, "院子还来吗？"]);
    await paste(page, text);
    expect(await same(page)).toEqual(before);
  });
});

test("在一段中间粘贴几段，空行也留着", async ({ page }) => {
  await caret(page, 1, "start");
  await right(page, 2);
  await step(page, () => paste(page, "甲\n\n乙"), [
    HEAD!,
    "院子甲",
    "",
    "乙里的桂花开了一半。",
    TWO!,
  ]);
  await page.keyboard.type("后");
});

test("改标题层级：选中的几段一起改，是一步", async ({ page }) => {
  const level = page.getByLabel("标题层级");
  await caret(page, 0, "end");
  await expect(level).toHaveValue("1");
  await caret(page, 1, "start");
  await expect(level).toHaveValue("0");
  await page.keyboard.press("Shift+ArrowDown");
  await expect
    .poll(() => page.evaluate(() => window.app.current!.editor!.selected()))
    .toBeUndefined();
  await level.selectOption("标题 2");
  await same(page);
  expect(await levels(page, 4)).toEqual([1, 2, 2, 0]);
  await expect(line(page, 1)).toHaveAttribute("data-level", "2");
  await undo(page);
  await expect(line(page, 1)).not.toHaveAttribute("data-level");
  await same(page);
  expect(await levels(page, 4)).toEqual([1, 0, 0, 0]);
});

test("工具栏上也能撤销、重做，光标留在稿件里", async ({ page }) => {
  await caret(page, 1, "end");
  await page.keyboard.type("甲");
  await button(page, "撤销").click();
  await expect(line(page, 1)).toHaveText(ONE!);
  await button(page, "重做").click();
  await expect(line(page, 1)).toHaveText(`${ONE}甲`);
  await expect(page.locator(".ai7-editor")).toBeFocused();
  await page.keyboard.type("乙");
  expect((await same(page))[1]).toBe(`${ONE}甲乙`);
  await expect(notice(page)).toBeHidden();
});
