import { expect, type Page, test } from "@playwright/test";
import { LINE_END } from "../support/keys";
import {
  caret,
  commits,
  compose,
  drafts,
  line,
  notice,
  numbers,
  open,
  painted,
  paste,
  redo,
  right,
  same,
  status,
  undo,
} from "./support";

// 打字、组字和自动保存：不丢、不重、不乱序，撤销一步退一次。

const FIRST = "院子里的桂花开了一半。";

test.beforeEach(async ({ page }) => {
  await open(page);
});

const hold = (page: Page, answered = false) =>
  page.evaluate(
    (answered) => window.service.hold("manuscript.commit_edit", { answered }),
    answered,
  );
const release = (page: Page) =>
  page.evaluate(() => window.service.release("manuscript.commit_edit"));

test("一口气打很多字，途中答得慢、断开两次，一个不少，顺序不乱", async ({
  page,
}) => {
  const words = Array.from({ length: 400 }, (_, nth) =>
    String.fromCodePoint(0x4e00 + nth * 7),
  ).join("");
  await page.evaluate(() => (window.service.delay = 60));
  await caret(page, 1, "end");
  for (let nth = 0; nth < 4; nth += 1) {
    if (nth > 0 && nth < 3) {
      await page.evaluate(() => window.service.disconnect());
    }
    await page.keyboard.type(words.slice(nth * 100, (nth + 1) * 100), {
      delay: 12,
    });
  }
  await expect(line(page, 1)).toHaveText(FIRST + words);
  expect((await same(page))[1]).toBe(FIRST + words);
  const all = await commits(page);
  expect(all.length).toBeGreaterThan(1);
  // 分了几次交，还是一步：撤一次全退掉。
  expect(new Set(all.map(({ intent }) => intent)).size).toBe(1);
  await undo(page);
  await expect(line(page, 1)).toHaveText(FIRST);
  await redo(page);
  await expect(line(page, 1)).toHaveText(FIRST + words);
  await same(page);
});

test("停一会儿、换个地方、粘贴，各是一步", async ({ page }) => {
  await caret(page, 1, "end");
  await page.keyboard.type("甲");
  await page.waitForTimeout(900);
  await page.keyboard.type("乙");
  await paste(page, "粘贴的");
  await page.keyboard.type("丙");
  await caret(page, 2, "end");
  await page.keyboard.type("丁");
  await same(page);
  const steps = [
    `${FIRST}甲乙粘贴的丙`,
    `${FIRST}甲乙粘贴的`,
    `${FIRST}甲乙`,
    `${FIRST}甲`,
    FIRST,
  ];
  for (const text of steps) {
    await undo(page);
    await expect(line(page, 1)).toHaveText(text);
  }
  await expect(line(page, 2)).toHaveText("他把信又看了一遍。");
  await same(page);
  await undo(page);
  await expect(status(page)).toHaveText("没有可以撤销的了");
  for (const text of steps.toReversed().slice(1)) {
    await redo(page);
    await expect(line(page, 1)).toHaveText(text);
  }
  await redo(page);
  await expect(line(page, 2)).toHaveText("他把信又看了一遍。丁");
  await same(page);
});

test("停了手再打，页面忙得顾不上计时，也还是两步", async ({ page }) => {
  await caret(page, 1, "end");
  await painted(page);
  await page.evaluate(async () => {
    document.execCommand("insertText", false, "甲");
    await Promise.resolve();
    // 一口气忙这么久，中间定时的事一件也轮不到。
    const until = performance.now() + 900;
    while (performance.now() < until);
    document.execCommand("insertText", false, "乙");
  });
  await expect(line(page, 1)).toHaveText(`${FIRST}甲乙`);
  await same(page);
  await undo(page);
  await expect(line(page, 1)).toHaveText(`${FIRST}甲`);
  await same(page);
});

test("撤销还没回来就接着打，打的字都在", async ({ page }) => {
  await caret(page, 1, "end");
  await page.keyboard.type("错的");
  await same(page);
  await page.evaluate(() => window.service.hold("manuscript.undo"));
  await undo(page);
  await expect(status(page)).toHaveText("正在保存…");
  await page.keyboard.type("对的");
  await caret(page, 2, "end");
  await page.keyboard.type("也是");
  await page.evaluate(() => window.service.release("manuscript.undo"));
  await expect(line(page, 1)).toHaveText(`${FIRST}对的`);
  const texts = await same(page);
  expect(texts.slice(1, 3)).toEqual([`${FIRST}对的`, "他把信又看了一遍。也是"]);
  await expect(notice(page)).toBeHidden();
});

test("撤销还没回来时打了又删，删掉的不回来", async ({ page }) => {
  await caret(page, 1, "end");
  await page.keyboard.type("错的");
  await same(page);
  await page.evaluate(() => window.service.hold("manuscript.undo"));
  await undo(page);
  await expect(status(page)).toHaveText("正在保存…");
  await page.keyboard.type("对的");
  await page.waitForTimeout(500);
  await page.keyboard.press("Backspace");
  await page.waitForTimeout(700);
  await page.evaluate(() => window.service.release("manuscript.undo"));
  await expect(line(page, 1)).toHaveText(`${FIRST}对`);
  expect((await same(page))[1]).toBe(`${FIRST}对`);
});

test("撤销还没回来就去拆那一段，停下来问，字都在", async ({ page }) => {
  await caret(page, 1, "end");
  await page.keyboard.type("错的");
  await same(page);
  await page.evaluate(() => window.service.hold("manuscript.undo"));
  await undo(page);
  await expect(status(page)).toHaveText("正在保存…");
  await page.keyboard.press("Enter");
  await page.keyboard.type("后一段");
  await page.evaluate(() => window.service.release("manuscript.undo"));
  await expect(status(page)).toHaveText("没有存进去，草稿还在");
  await page.getByRole("button", { name: "一处一处选" }).click();
  await expect(notice(page).locator("dd").first()).toHaveText(FIRST);
  // 同一处紧跟着的第二下算连点，页面不理：看过再点，鼠标先挪开。
  await page.mouse.move(0, 0);
  await page.getByRole("button", { name: "把草稿也留下" }).click();
  expect((await same(page)).slice(1, 4)).toEqual([
    FIRST,
    `${FIRST}错的`,
    "后一段",
  ]);
});

test("撤销的途中服务断了，接上以后用原来的写号，只撤一次", async ({ page }) => {
  await caret(page, 1, "end");
  await page.keyboard.type("甲");
  await page.waitForTimeout(900);
  await page.keyboard.type("乙");
  await same(page);
  await page.evaluate(() => window.service.hold("manuscript.undo"));
  await undo(page);
  await expect(status(page)).toHaveText("正在保存…");
  await page.evaluate(() => {
    window.service.disconnect();
    window.service.release("manuscript.undo");
  });
  await expect(line(page, 1)).toHaveText(`${FIRST}甲`);
  await same(page);
  const ids = await page.evaluate(() =>
    window.service.calls.flatMap((call) =>
      call.mode === "write" && call.op.name === "manuscript.undo"
        ? [call.write_id]
        : [],
    ),
  );
  expect(new Set(ids).size).toBe(1);
});

test("动过了撤不了的，说明原因，稿件不变", async ({ page }) => {
  await caret(page, 1, "end");
  await page.keyboard.type("甲");
  await same(page);
  await page.evaluate(() => (window.service.refuseUndo = true));
  await undo(page);
  await expect(notice(page)).toContainText("后面又改过同一处文字");
  expect((await same(page))[1]).toBe(`${FIRST}甲`);
});

test("打字时别处改了别的段，自己合上，光标不动", async ({ page }) => {
  await caret(page, 1, "end");
  await page.keyboard.type("我的");
  await page.evaluate(() => {
    const { id } = window.service.kept.all[2]!;
    const change = {
      kind: "text",
      paragraph: id,
      start: 0,
      end: 0,
      before_anchors: false,
    } as const;
    window.service.elsewhere([{ ...change, text: "别处" }]);
  });
  await expect(line(page, 2)).toHaveText("别处他把信又看了一遍。");
  await page.keyboard.type("接着");
  const texts = await same(page);
  expect(texts[1]).toBe(`${FIRST}我的接着`);
  await expect(notice(page)).toBeHidden();
});

test("同一段两边都改了，停下来，一处一处选", async ({ page }) => {
  await caret(page, 1, "end");
  await page.keyboard.type("我的");
  await page.evaluate(() => {
    const { id } = window.service.kept.all[1]!;
    const change = {
      kind: "text",
      paragraph: id,
      start: 0,
      end: 0,
      before_anchors: false,
    } as const;
    window.service.elsewhere([{ ...change, text: "别处" }]);
  });
  await expect(status(page)).toHaveText("没有存进去，草稿还在");
  await page.keyboard.type("接着");
  await expect(line(page, 1)).toHaveText(`${FIRST}我的接着`);
  await page.getByRole("button", { name: "一处一处选" }).click();
  await expect(notice(page).locator("dd")).toHaveText([
    `别处${FIRST}`,
    `${FIRST}我的接着`,
  ]);
  await page.mouse.move(0, 0);
  await page.getByRole("button", { name: "用我的草稿" }).click();
  expect((await same(page))[1]).toBe(`${FIRST}我的接着`);
  await expect.poll(() => drafts(page)).toEqual([]);
});

test("一失焦就交，不等停手", async ({ page }) => {
  await caret(page, 1, "end");
  await page.keyboard.type("甲");
  await page.getByRole("button", { name: "查找替换" }).focus();
  await page.waitForTimeout(100);
  expect(await commits(page)).toHaveLength(1);
});

test.describe("组字", () => {
  test("没结束就不提交，本机也不留拼音；结束只留最后的字", async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    await caret(page, 1, "end");
    await page.keyboard.type("前");
    for (const text of ["q", "qi", "qiu", "qiuye"]) await compose(cdp, text);
    await page.waitForTimeout(3500);
    expect((await commits(page)).flatMap(({ changes }) => changes)).toEqual([
      expect.objectContaining({ text: "前" }),
    ]);
    expect(await drafts(page)).toEqual([]);
    await cdp.send("Input.insertText", { text: "秋夜" });
    expect((await same(page))[1]).toBe(`${FIRST}前秋夜`);
    // 停得再久，拼音也没有单独交过。
    expect((await commits(page)).flatMap(({ changes }) => changes)).toEqual([
      expect.objectContaining({ text: "前" }),
      expect.objectContaining({ text: "秋夜" }),
    ]);
  });

  test("途中回执到了、别处改了、服务断了，都不打断", async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    await hold(page, true);
    await caret(page, 1, "end");
    await page.keyboard.type("前");
    await compose(cdp, "qiu");
    await release(page);
    await page.evaluate(() => {
      const change = {
        kind: "text",
        start: 0,
        end: 0,
        before_anchors: false,
      } as const;
      const { id: paragraph } = window.service.kept.all[2]!;
      window.service.elsewhere([{ ...change, paragraph, text: "别处" }], true);
      window.service.disconnect();
    });
    await page.waitForTimeout(400);
    await compose(cdp, "qiuye");
    await expect(line(page, 1)).toHaveText(`${FIRST}前qiuye`);
    await cdp.send("Input.insertText", { text: "秋夜" });
    await expect(line(page, 2)).toHaveText("别处他把信又看了一遍。");
    expect((await same(page))[1]).toBe(`${FIRST}前秋夜`);
  });

  test("撤销回来时正在组字，等组完再换", async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    await caret(page, 1, "end");
    await page.keyboard.type("错的");
    await same(page);
    await page.evaluate(() => window.service.hold("manuscript.undo"));
    await undo(page);
    await expect(status(page)).toHaveText("正在保存…");
    await caret(page, 2, "end");
    await compose(cdp, "qiu");
    await page.evaluate(() => window.service.release("manuscript.undo"));
    await page.waitForTimeout(300);
    await compose(cdp, "qiuye");
    await expect(line(page, 1)).toHaveText(`${FIRST}错的`);
    await expect(line(page, 2)).toHaveText("他把信又看了一遍。qiuye");
    await cdp.send("Input.insertText", { text: "秋夜" });
    await expect(line(page, 1)).toHaveText(FIRST);
    expect((await same(page)).slice(1, 3)).toEqual([
      FIRST,
      "他把信又看了一遍。秋夜",
    ]);
  });

  test("取消了就当没有这回事", async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    await caret(page, 1, "end");
    await compose(cdp, "qiu");
    await compose(cdp, "");
    await page.waitForTimeout(600);
    expect((await same(page))[1]).toBe(FIRST);
    expect(await commits(page)).toEqual([]);
    expect(await drafts(page)).toEqual([]);
  });

  test("选着几段开始组字，几段并好，字在接缝上", async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    await caret(page, 1, "start");
    await right(page, 2);
    await page.keyboard.press("Shift+ArrowDown");
    await expect
      .poll(() => page.evaluate(() => getSelection()!.toString()))
      .toContain("\n");
    for (const text of ["z", "zi"]) await compose(cdp, text);
    await cdp.send("Input.insertText", { text: "字" });
    const texts = await same(page);
    expect(texts[1]).toMatch(/^院子字.*信又看了一遍。$/);
    expect(texts[2]).toBe("明天还来吗？");
    expect(texts).toHaveLength(64);
  });

  test("一个词一个词接着组，是一步", async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    await caret(page, 1, "end");
    for (const word of ["秋夜", "很凉", "。"]) {
      await compose(cdp, "pin");
      await cdp.send("Input.insertText", { text: word });
    }
    expect((await same(page))[1]).toBe(`${FIRST}秋夜很凉。`);
    await undo(page);
    await expect(line(page, 1)).toHaveText(FIRST);
    await same(page);
  });
});

/** 种子。同一个种子每次按的键都一样；断开和存盘的先后每次不同，结果应该一样。 */
for (const seed of [201_004, 201_005, 201_006]) {
  test(`随便按一通键，编辑器和服务总是一样（${seed}）`, async ({ page }) => {
    // 一百五十步，再全撤、全重做，快机器也要十几秒。
    test.slow();
    const random = numbers(seed);
    await page.evaluate(() => (window.service.delay = 15));
    await caret(page, 2, "end");
    const press = (key: string) => page.keyboard.press(key);
    // 等它回来再接着按：没回来就去拆那一段的，会停下来问，另有用例。
    const back = async (which: typeof undo) => {
      await which(page);
      await page.waitForFunction(() => !window.app.current!.unsaved);
    };
    const keys: (() => Promise<unknown>)[] = [
      () => page.keyboard.type("春风"),
      () => page.keyboard.type("𠮷👨‍👩‍👧"),
      () => page.keyboard.type("a"),
      () => press("Enter"),
      () => press("Backspace"),
      () => press("Delete"),
      () => press("ArrowUp"),
      () => press("ArrowDown"),
      () => press("ArrowLeft"),
      () => press(LINE_END),
      () => press("Shift+ArrowDown"),
      () => press("Shift+ArrowLeft"),
      () => paste(page, "一行\n\n又一行"),
      () => paste(page, "粘贴"),
      () => back(undo),
      () => back(undo),
      () => back(redo),
      () => page.waitForTimeout(random(500)),
      () => page.evaluate(() => window.service.disconnect()),
    ];
    for (let nth = 0; nth < 150; nth += 1) await keys[random(keys.length)]!();
    const texts = await same(page);
    expect(await notice(page).allTextContents()).toEqual([]);
    expect(await drafts(page)).toEqual([]);

    // 一步一步全撤掉，回到打开时的样子；再全重做，回到刚才。
    const [start, steps] = await page.evaluate(() => {
      const { done, all } = window.service.kept;
      const first = done[0]?.before ?? all;
      return [first.map(({ text }) => text), done.length] as const;
    });
    for (let nth = 0; nth < steps; nth += 1) await back(undo);
    expect(await same(page)).toEqual(start);
    for (let nth = 0; nth < steps; nth += 1) await back(redo);
    expect(await same(page)).toEqual(texts);
  });
}
