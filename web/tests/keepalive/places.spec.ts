import { expect, type Page, test } from "@playwright/test";
import {
  added,
  away,
  begin,
  box,
  button,
  caret,
  composing,
  crash,
  drafts,
  handled,
  line,
  linked,
  notice,
  open,
  order,
  painted,
  pick,
  rail,
  saved,
  status,
} from "./support";

// 批注加在哪里、改指哪里：点下去那一刻选中的算数。等的时候编辑又选了别处、稿件又动过，
// 认得准的跟过去，认不准的请他重新选，写的字不丢。

const PLACE = { paragraph: "book-0-p2", start: 0, end: 2 };
const add = (page: Page) => page.locator(".ai7-marks-add").first();
const quotes = (page: Page) =>
  page.evaluate(() =>
    (window.library.kept.marks["book-0"] ?? []).map(({ quote }) => quote),
  );
/** 点了以后服务迟迟不答：断开了，或者只是慢。`come` 是等到了。 */
const waits = [
  [
    "断开着",
    away,
    async (page: Page) => {
      await order(page, "comeBack");
      await linked(page);
    },
  ],
  [
    "服务答得慢",
    (page: Page) => page.evaluate(() => window.library.hold("marks.counts")),
    (page: Page) => page.evaluate(() => window.library.release("marks.counts")),
  ],
] as const;

test.beforeEach(async ({ page }) => {
  await open(page);
});

for (const [why, wait, come] of waits) {
  test.describe(`${why}时点下去，等的时候又选了别处`, () => {
    test("批注加在点的时候选中的那里", async ({ page }) => {
      await begin(page);
      await wait(page);
      await button(page, "记下").click();
      await pick(page, 5, 3);
      await come(page);
      await expect.poll(() => added(page)).toHaveLength(1);
      expect((await added(page))[0]!.position).toEqual(PLACE);
      await expect(box(page)).toBeHidden();
    });

    test("高亮也一样", async ({ page }) => {
      await rail(page);
      await pick(page, 2);
      await wait(page);
      await button(page, "高亮").click();
      await pick(page, 5, 3);
      await come(page);
      await expect.poll(() => added(page)).toHaveLength(1);
      expect((await added(page))[0]!.position).toEqual(PLACE);
    });

    test("重新定位也一样", async ({ page }) => {
      await page.evaluate(() => {
        window.library.comment(0, 1, "这里对吗");
        window.library.kept.marks["book-0"]![0]!.placed = false;
      });
      await rail(page);
      await expect(button(page, "重新定位")).toBeVisible();
      await pick(page, 2);
      await wait(page);
      await button(page, "重新定位").click();
      await pick(page, 5, 3);
      await come(page);
      await expect.poll(() => handled(page)).toHaveLength(1);
      expect((await handled(page))[0]).toMatchObject({
        kind: "place",
        position: PLACE,
      });
    });
  });
}

test("等的时候又在同一段前面打了字：批注还在原来那两个字上", async ({
  page,
}) => {
  await begin(page);
  await away(page);
  await button(page, "记下").click();
  await caret(page, 2);
  await page.keyboard.type("后来加的");
  await order(page, "comeBack");
  await expect.poll(() => added(page)).toHaveLength(1);
  // 轮到它时，后来打的还没有交：位置是那一版稿件里的。
  expect(await quotes(page)).toEqual(["甲书"]);
  await expect(status(page)).toHaveText("已保存");
  expect(await saved(page, 0, 2)).toMatch(/^后来加的甲书第2段/);
});

test("轮到它时前面正组着字，还没交：也照那一版稿件的位置加", async ({
  page,
}) => {
  await begin(page);
  await page.evaluate(() => window.library.hold("marks.counts"));
  await button(page, "记下").click();
  await caret(page, 2);
  const input = await composing(page);
  await input.write("qiu");
  await expect(line(page, 2)).toHaveText(/^qiu甲书/);
  await page.evaluate(() => window.library.release("marks.counts"));
  await expect.poll(() => added(page)).toHaveLength(1);
  expect(await quotes(page)).toEqual(["甲书"]);
  await input.choose("秋天");
  await expect(line(page, 2)).toHaveText(/^秋天甲书/);
  await expect(status(page)).toHaveText("已保存");
});

test("等的时候取消了，就不加了", async ({ page }) => {
  await begin(page);
  await away(page);
  await button(page, "记下").click();
  await button(page, "取消").click();
  await order(page, "comeBack");
  await linked(page);
  await expect(status(page)).toHaveText("已保存");
  await expect.poll(() => drafts(page)).toBe(0);
  expect(await added(page)).toEqual([]);
});

test.describe("写到一半", () => {
  test("自己在那几个字前后打了字，跟过去", async ({ page }) => {
    await begin(page);
    await caret(page, 2);
    await page.keyboard.type("前面");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.type("后面");
    await expect(line(page, 2)).toContainText("前面甲书第后面2段");
    await expect(add(page)).toContainText("加在第 3 段“甲书”");
    await button(page, "记下").click();
    await expect.poll(() => quotes(page)).toEqual(["甲书"]);
  });

  test("在别处点了一下，没有另选字：还加在原来选的那里", async ({ page }) => {
    await begin(page);
    await pick(page, 5, 0);
    await expect(add(page)).toContainText("加在第 3 段“甲书”");
    await button(page, "记下").click();
    await expect.poll(() => added(page)).toHaveLength(1);
    expect((await added(page))[0]!.position).toEqual(PLACE);
  });

  /** 不加在别处，写的字还在；重新选了就加得上。 */
  const asksAgain = async (page: Page) => {
    await expect(add(page)).toContainText("重新选一下");
    await button(page, "记下").click();
    await expect(notice(page)).toContainText("重新选一下");
    expect(await added(page)).toEqual([]);
    await expect(box(page)).toHaveValue("这里要再查");
    await pick(page, 4, 1);
    await expect(add(page)).toContainText("加在第 5 段“甲”");
    await button(page, "记下").click();
    await expect.poll(() => added(page)).toHaveLength(1);
    const paragraph = await line(page, 4).getAttribute("data-id");
    const position = { paragraph, start: 0, end: 1 };
    expect((await added(page))[0]!.position).toEqual(position);
  };

  test("那一段被别处改了，请编辑重新选", async ({ page }) => {
    await begin(page);
    await page.evaluate(() =>
      window.library.elsewhere(0, 2, "全新的开头，别处改过的。", true),
    );
    await expect(line(page, 2)).toContainText("全新的开头");
    await asksAgain(page);
  });

  for (const [how, texts, removed] of [
    ["那一段的字全不同了", { 2: "恢复回来的另外一段。" }, false],
    ["那一段没有了", {}, true],
  ] as [string, Record<number, string>, boolean][]) {
    test(`库换过了，${how}，请编辑重新选`, async ({ page }) => {
      await begin(page);
      await away(page);
      await page.evaluate(
        ([texts, removed]) =>
          window.library.restored(0, texts, (all) => {
            if (removed) all.splice(2, 1);
          }),
        [texts, removed] as const,
      );
      await order(page, "comeBack");
      await expect(line(page, 2)).not.toContainText("甲书第2段");
      await asksAgain(page);
    });
  }

  const restore = (page: Page, texts: Record<number, string>) =>
    page.evaluate(async (texts) => {
      window.library.oldVersion = texts;
      const session = window.app.current!;
      const { manuscript } = session.book.value;
      const params = { manuscript } as never;
      await session.perform(async () => ({ name: "versions.restore", params }));
    }, texts);

  test("恢复了旧版，那一段变了，请编辑重新选", async ({ page }) => {
    await begin(page);
    await restore(page, { 2: "旧版里的这一段。", 3: "旧版里的下一段。" });
    await expect(line(page, 2)).toHaveText("旧版里的这一段。");
    await asksAgain(page);
  });

  test("恢复了旧版，只有那几个字后面变了，照样加在那里", async ({ page }) => {
    await begin(page);
    await restore(page, { 2: "甲书第2段，旧版里的。" });
    await expect(line(page, 2)).toHaveText("甲书第2段，旧版里的。");
    await button(page, "记下").click();
    await expect.poll(() => added(page)).toHaveLength(1);
    expect((await added(page))[0]!.position).toEqual(PLACE);
  });
});

test("选着的字换过以后，不变成选着别的字：接着打字不会删掉它们", async ({
  page,
}) => {
  await caret(page, 2);
  await pick(page, 2);
  const text = "全新的开头，别处改过的。";
  await page.evaluate(
    (text) => window.library.elsewhere(0, 2, text, true),
    text,
  );
  await expect(line(page, 2)).toHaveText(text);
  await page.keyboard.type("我");
  await expect(line(page, 2)).toHaveText("全新我的开头，别处改过的。");
});

test.describe("在光标处插入的建议", () => {
  const words = (page: Page) => page.getByRole("textbox", { name: "建议改成" });
  const start = async (page: Page) => {
    await rail(page);
    await pick(page, 2, 0);
    await button(page, "加建议").click();
    await words(page).fill("插进来的字");
    await expect.poll(() => drafts(page)).toBe(1);
    const next = await crash(page);
    await expect(status(next)).toHaveText("已保存");
    await expect(words(next)).toHaveValue("插进来的字");
    return next;
  };

  test("光标挨着的字变过了，请编辑重新点", async ({ page }) => {
    await rail(page);
    await pick(page, 2, 0);
    await button(page, "加建议").click();
    await words(page).fill("插进来的字");
    await page.evaluate(() =>
      window.library.elsewhere(0, 2, "全新的开头，别处改过的。", true),
    );
    await expect(add(page)).toContainText("重新选一下");
    await button(page, "记下").click();
    await expect(notice(page)).toContainText("重新选一下");
    expect(await added(page)).toEqual([]);
    await pick(page, 4, 0);
    await expect(add(page)).toContainText("加在第 5 段开头");
  });

  test("打开时光标回到上次读的地方，不算另选了", async ({ page }) => {
    await rail(page);
    await pick(page, 2, 0);
    await button(page, "加建议").click();
    await words(page).fill("插进来的字");
    await line(page, 60).evaluate((one) => one.scrollIntoView());
    // 读到的地方停下来才记。
    await expect
      .poll(() => page.evaluate(() => JSON.stringify({ ...localStorage })))
      .toMatch(/paragraph.{1,20}book-0-p[56]\d/);
    const next = await crash(page);
    await expect(status(next)).toHaveText("已保存");
    await expect(line(next, 60)).toBeInViewport();
    await expect(add(next)).toContainText("加在第 3 段开头");
  });

  test("强行结束以后写明会加在哪里，照原处加", async ({ page }) => {
    const next = await start(page);
    await expect(add(next)).toContainText("加在第 3 段开头");
    await button(next, "记下").click();
    await expect.poll(() => added(next)).toHaveLength(1);
    const [one] = await added(next);
    expect(one!.position).toEqual({ paragraph: "book-0-p2", start: 0, end: 0 });
  });

  test("强行结束以后光标点到别处，加在新的光标那里", async ({ page }) => {
    const next = await start(page);
    await pick(next, 6, 0);
    await next.keyboard.press("ArrowRight");
    await next.keyboard.press("ArrowRight");
    await expect(add(next)).toContainText("加在第 7 段“甲书”后面");
    await button(next, "记下").click();
    await expect.poll(() => added(next)).toHaveLength(1);
    const [one] = await added(next);
    expect(one!.position).toEqual({ paragraph: "book-0-p6", start: 2, end: 2 });
  });
});

test("别处刚办过的那条，再点“不处理”“重新打开”不照旧的做", async ({ page }) => {
  await page.evaluate(() => window.library.comment(0, 1, "这里对吗"));
  await rail(page);
  await expect(button(page, "不处理")).toBeVisible();
  // 通知还没到：眼前的卡片是旧的。
  await page.evaluate(() => {
    window.library.kept.marks["book-0"]![0]!.state = "resolved";
  });
  await button(page, "不处理").click();
  await expect(notice(page)).toContainText("在别处改过了");
  await painted(page);
  expect(await handled(page)).toEqual([]);
});
