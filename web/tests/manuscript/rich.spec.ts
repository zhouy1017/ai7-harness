import { expect, test } from "@playwright/test";
import { LINE_START } from "../support/keys";
import {
  button,
  caret,
  commits,
  line,
  notice,
  open,
  right,
  same,
  undo,
} from "./support";

// 带脚注、表格和图的稿件。段的先后：0 标题，1 甲乙，2 带图的，3–5 表格里的，6 表格后面，7、8 注文。

test.beforeEach(async ({ page }) => {
  await open(page, "?rich");
});

const anchors = (nth: number) => window.service.kept.all[nth]!.anchors;

test("删掉注两边的字再撤销，注还在两个字中间", async ({ page }) => {
  await caret(page, 1, "end");
  // 号码夹在中间，退格删的还是字。
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  expect((await same(page))[1]).toBe("");
  expect(await page.evaluate(anchors, 1)).toEqual([
    expect.objectContaining({ at: 0 }),
  ]);
  await expect(line(page, 1).locator("sup")).toHaveText("1");
  await undo(page);
  await expect.poll(async () => (await same(page))[1]).toBe("甲乙");
  expect(await page.evaluate(anchors, 1)).toEqual([
    expect.objectContaining({ at: 1 }),
  ]);
});

test("脚注看得见，改得了，号码点得过去", async ({ page }) => {
  await expect(page.locator(".ai7-notes p")).toHaveText([
    "1头一条注。",
    "2第二条注。",
  ]);
  await line(page, 2).locator("sup").click();
  await page.keyboard.type("改过，");
  expect((await same(page)).at(-1)).toBe("改过，第二条注。");
  // 两条注不能并成一条，头一条也不能并到正文里。
  for (const nth of [7, 8]) {
    // 段首是号码，点上去就跳走了。
    await caret(page, nth, "end");
    await page.keyboard.press(LINE_START);
    await page.keyboard.press("Backspace");
    await expect(notice(page)).toContainText("不能并");
    await button(page, "知道了").click();
  }
  await caret(page, 7, "end");
  await page.keyboard.press("Enter");
  await page.keyboard.type("注的第二段");
  expect((await same(page)).slice(7)).toEqual([
    "头一条注。",
    "注的第二段",
    "改过，第二条注。",
  ]);
});

test("表格只能看：改不了，也不会被一起删掉", async ({ page }) => {
  await expect(page.locator(".ai7-table td")).toHaveText([
    "格一",
    "格二",
    "",
    "格四",
  ]);
  const before = await same(page);
  await line(page, 3).click();
  await page.keyboard.type("字");
  await caret(page, 6, "start");
  await page.keyboard.press("Backspace");
  await expect(notice(page)).toContainText("表格在这里只能看");
  await button(page, "知道了").click();
  await line(page, 2).click();
  await page.keyboard.press(LINE_START);
  await page.evaluate(() => {
    const [from, to] = [1, 6].map(
      (nth) => document.querySelectorAll(".ai7-editor p")[nth]!,
    );
    getSelection()!.setBaseAndExtent(from!, 0, to!, 0);
  });
  await page.waitForTimeout(50);
  await page.keyboard.press("Delete");
  await expect(notice(page)).toContainText("稿件没有变");
  await page.waitForTimeout(500);
  expect(await commits(page)).toEqual([]);
  expect(await same(page)).toEqual(before);
});

test("图显示出来；显示不了的留着位置，写明为什么", async ({ page }) => {
  await expect(line(page, 2).getByRole("img")).toHaveAttribute(
    "src",
    /^data:image\/gif;base64,/,
  );
  await expect(line(page, 2).locator(".ai7-image").last()).toHaveText(
    "〔图太大，这里不显示，导出时原样保留〕",
  );
  // 图后面打字，图不重新取。
  const asked = () =>
    page.evaluate(
      () =>
        window.service.calls.filter(({ op }) => op.name === "manuscript.image")
          .length,
    );
  const before = await asked();
  await caret(page, 2, "start");
  await right(page, 4);
  await page.keyboard.type("字");
  expect((await same(page))[2]).toMatch(/字/);
  expect(await asked()).toBe(before);
});
