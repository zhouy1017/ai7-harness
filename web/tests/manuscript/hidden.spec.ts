import { expect, type Page, test } from "@playwright/test";
import {
  caret,
  commits,
  compose,
  line,
  open,
  right,
  same,
  undo,
} from "./support";

// 原件里看不见的字。段的先后：0 标题，1 中间藏着几个字，2 另外三种，3 表格里的，4 最后一段。

test.beforeEach(async ({ page }) => {
  await open(page, "?hidden");
});

/** 稿面上标出来的字，和标着的原因。 */
const marked = (page: Page, nth: number) =>
  line(page, nth)
    .locator(".ai7-hidden")
    .evaluateAll((all) =>
      all.map((one) => [one.textContent, (one as HTMLElement).title]),
    );

/** 标出来的正好是服务里盖着的那几个字，稿件的字一个不多。 */
async function covered(page: Page): Promise<string> {
  const text = (await same(page))[1]!;
  const [one] = await page.evaluate(() => window.service.kept.all[1]!.anchors);
  if (one?.what !== "hidden") throw new Error("应当还标着");
  const words = text.slice(one.at, one.end);
  expect((await marked(page, 1)).map(([words]) => words).join("")).toBe(words);
  await expect(line(page, 1)).toHaveText(text);
  return words;
}

test("标得出来，说得清为什么；没有宽度的也看得见", async ({ page }) => {
  expect(await marked(page, 1)).toEqual([
    ["藏起来", "这些字在原件里看不见：设成了隐藏"],
  ]);
  expect(await marked(page, 2)).toEqual([
    ["白字", "这些字在原件里看不见：颜色和底色一样"],
    ["小字", "这些字在原件里看不见：字太小"],
    ["\u200b", "这里夹着看不见的字符"],
  ]);
  expect((await marked(page, 3)).map(([words]) => words)).toEqual(["格子"]);
  const zero = line(page, 2).locator(".ai7-hidden").last();
  expect((await zero.boundingBox())!.width).toBeGreaterThan(2);
});

test("跟着编辑走：前后打的字不算，中间打的算，退格一次一个字", async ({
  page,
}) => {
  await caret(page, 1, "start");
  await page.keyboard.type("先");
  expect(await covered(page)).toBe("藏起来");
  await right(page, 3);
  await page.keyboard.type("前");
  expect(await covered(page)).toBe("藏起来");
  await right(page, 1);
  await page.keyboard.type("中");
  expect(await covered(page)).toBe("藏中起来");
  await right(page, 2);
  await page.keyboard.type("后");
  expect(await covered(page)).toBe("藏中起来");
  expect((await same(page))[1]).toBe("先看得见前藏中起来后看得见");

  for (let nth = 0; nth < 2; nth += 1) await page.keyboard.press("Backspace");
  expect(await covered(page)).toBe("藏中起");
  await undo(page);
  expect(await covered(page)).toBe("藏中起来");
});

test("全删掉就不标了，撤销又标回来", async ({ page }) => {
  await caret(page, 1, "start");
  await right(page, 3);
  await right(page, 3, true);
  await page.keyboard.press("Delete");
  expect((await same(page))[1]).toBe("看得见看得见");
  expect(await marked(page, 1)).toEqual([]);
  await undo(page);
  expect(await covered(page)).toBe("藏起来");
});

test("从中间按回车：两半都还标着，撤销、退格并回去又是一截", async ({
  page,
}) => {
  const words = async (nth: number) =>
    (await marked(page, nth)).map(([words]) => words);
  for (const back of ["撤销", "退格"]) {
    await caret(page, 1, "start");
    await right(page, 4);
    await page.keyboard.press("Enter");
    const texts = await same(page);
    expect(texts.slice(1, 3)).toEqual(["看得见藏", "起来看得见"]);
    expect(await words(1)).toEqual(["藏"]);
    expect(await words(2)).toEqual(["起来"]);

    if (back === "撤销") await undo(page);
    else await page.keyboard.press("Backspace");
    expect((await same(page))[1]).toBe("看得见藏起来看得见");
    expect(await covered(page)).toBe("藏起来");
  }
});

test("在里面组字，不打断", async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  await caret(page, 1, "start");
  await right(page, 4);
  for (const text of ["q", "qi", "qiu"]) await compose(cdp, text);
  await expect(line(page, 1)).toHaveText("看得见藏qiu起来看得见");
  await cdp.send("Input.insertText", { text: "秋" });
  expect(await covered(page)).toBe("藏秋起来");
  expect(await commits(page)).toHaveLength(1);
});
