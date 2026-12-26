import { expect, type Page, test } from "@playwright/test";
import {
  away,
  button,
  caret,
  commits,
  composing,
  crash,
  drafts,
  editor,
  line,
  linked,
  notice,
  open,
  openBook,
  order,
  painted,
  quiet,
  reopen,
  saved,
  slowDisk,
  status,
} from "./support";

// 服务回来以后整份核对：核对完以前一个字也不交，也不说“已保存”；对不上的不写进去。

const CHECKING = "还没存好，正在核对稿件…";
const restore = (page: Page, changes: Record<number, string>) =>
  page.evaluate((changes) => window.library.restored(0, changes), changes);
const hold = (page: Page) =>
  page.evaluate(() => window.library.hold("manuscript.paragraphs"));
const release = (page: Page) =>
  page.evaluate(() => window.library.release("manuscript.paragraphs"));
/** 又过了几百毫秒，该交的早就交了。 */
const later = (page: Page, ms = 900) => page.waitForTimeout(ms);

test.beforeEach(async ({ page }) => {
  await open(page);
});

test.describe("没核对完，不说已经存好", () => {
  test("稿件晚一点才读回来，这时打的字", async ({ page }) => {
    await caret(page, 1);
    await away(page);
    await hold(page);
    await order(page, "comeBack");
    await linked(page);
    await page.keyboard.type("核对时打的");
    await expect(status(page)).toHaveText(CHECKING);
    await later(page);
    await expect(status(page)).toHaveText(CHECKING);
    expect(await commits(page)).toEqual([]);
    await release(page);
    await expect(status(page)).toHaveText("已保存");
    expect(await saved(page, 0, 1)).toMatch(/^核对时打的甲书第1段/);
  });

  test("没读成就自己再试；那句话别的话盖不掉，点“知道了”也没有丢下", async ({
    page,
  }) => {
    await caret(page, 1);
    await away(page);
    await page.evaluate(() => (window.library.unreadable = 2));
    await order(page, "comeBack");
    await expect(notice(page)).toContainText("还没有核对完");
    await page.keyboard.type("没核对成时打的");
    await expect(status(page)).toHaveText(CHECKING);
    // 当场就看：等一等的话，自己再试的那一次又会把它写回来。
    const told = await page.evaluate(() => {
      window.app.current!.say("别的话");
      return window.app.current!.notice.value!.text;
    });
    expect(told).toContain("还没有核对完");
    await expect(button(page, "再试一次")).toBeVisible();
    await expect(status(page)).toHaveText(CHECKING);
    // 不去点它，自己也会好。
    await expect(status(page)).toHaveText("已保存", { timeout: 10_000 });
    await expect(notice(page)).toBeHidden();
    expect(await saved(page, 0, 1)).toMatch(/^没核对成时打的甲书第1段/);
  });

  test("点“再试一次”，马上再核对", async ({ page }) => {
    await away(page);
    await page.evaluate(() => (window.library.unreadable = Infinity));
    await order(page, "comeBack");
    await expect(notice(page)).toContainText("还没有核对完");
    await page.waitForTimeout(3500);
    await page.evaluate(() => (window.library.unreadable = 0));
    await button(page, "再试一次").click();
    await expect(notice(page)).toBeHidden({ timeout: 700 });
    await expect(status(page)).toHaveText("已保存");
  });
});

test.describe("库换过了，不写错地方", () => {
  test("两份草稿没交时强行结束，第二份那一段换过了", async ({ page }) => {
    await page.evaluate(() => window.library.hold("manuscript.commit_edit"));
    await caret(page, 1);
    await page.keyboard.type("头一份");
    await later(page, 600);
    await caret(page, 2);
    await page.keyboard.type("第二份");
    await expect.poll(() => drafts(page)).toBe(2);
    await later(page, 600);
    await restore(page, { 2: "恢复回来的一段。" });
    const next = await crash(page);
    await expect(notice(next).locator("dd").first()).toHaveText(
      "恢复回来的一段。",
    );
    expect(await saved(next, 0, 1)).toMatch(/^头一份甲书第1段/);
    expect(await saved(next, 0, 2)).toBe("恢复回来的一段。");
    await button(next, "用我的草稿").click();
    await expect.poll(() => saved(next, 0, 2)).toMatch(/^第二份甲书第2段/);
    await expect.poll(() => drafts(next)).toBe(0);
  });

  test("同一段接着改了两份，第二份接着第一份，都补交进去", async ({ page }) => {
    await page.evaluate(() => window.library.hold("manuscript.commit_edit"));
    await caret(page, 1);
    await page.keyboard.type("头一份");
    await later(page, 600);
    await page.keyboard.type("第二份");
    await expect.poll(() => drafts(page)).toBe(2);
    await later(page, 600);
    const next = await crash(page);
    await expect(status(next)).toHaveText("已保存");
    await expect(notice(next)).toBeHidden();
    expect(await saved(next, 0, 1)).toMatch(/^头一份第二份甲书第1段/);
    await expect.poll(() => drafts(next)).toBe(0);
  });

  test("等本机存好的那一会儿断开又接上，还没核对完就不交", async ({ page }) => {
    await caret(page, 1);
    await slowDisk(page, 450);
    await page.keyboard.type("我的");
    await page.waitForTimeout(500);
    await away(page);
    await restore(page, { 1: "恢复回来的一段。" });
    await hold(page);
    await order(page, "comeBack");
    await linked(page);
    await later(page, 1500);
    expect(await commits(page)).toEqual([]);
    await release(page);
    await expect(notice(page).locator("dd").first()).toHaveText(
      "恢复回来的一段。",
    );
    expect(await saved(page, 0, 1)).toBe("恢复回来的一段。");
  });

  test("组着字连断两次，头一次读到的不算数", async ({ page }) => {
    await caret(page, 1);
    const input = await composing(page);
    await input.write("wode");
    await away(page);
    await order(page, "comeBack");
    await linked(page);
    // 头一次已经读完，在等这个字选定。
    await later(page, 300);
    await away(page);
    await restore(page, { 1: "恢复回来的一段。" });
    await hold(page);
    await order(page, "comeBack");
    await linked(page);
    await input.choose("我的");
    await later(page);
    expect(await commits(page)).toEqual([]);
    await release(page);
    await expect(notice(page).locator("dd").first()).toHaveText(
      "恢复回来的一段。",
    );
    expect(await saved(page, 0, 1)).toBe("恢复回来的一段。");
  });

  test("打开到一半断开又接上，先读到的不算数", async ({ page }) => {
    await line(page, 60).evaluate((one) => one.scrollIntoView());
    await painted(page);
    await page.waitForTimeout(1200);
    await page.addInitScript(() => {
      const { load } = FontFaceSet.prototype;
      const ready = new Promise<void>((done) => (window.letFontsCome = done));
      FontFaceSet.prototype.load = async function (...asked) {
        await ready;
        return load.apply(this, asked);
      };
    });
    await reopen(page);
    // 稿件读完了，在等字体。
    await expect
      .poll(() =>
        page.evaluate(() =>
          window.library.calls.some(
            ({ op }) =>
              op.name === "manuscript.paragraphs" &&
              op.params.part === "endnote",
          ),
        ),
      )
      .toBe(true);
    await painted(page);
    await away(page);
    await restore(page, { 1: "恢复回来的一段。" });
    await order(page, "comeBack");
    await linked(page);
    await page.evaluate(() => window.letFontsCome!());
    await expect(line(page, 1)).toHaveText("恢复回来的一段。");
  });

  for (const [what, change, now] of [
    [
      "多了一段",
      () =>
        window.library.restored(0, {}, (all) =>
          all.splice(6, 0, { ...all[6]!, id: "new" as never, text: "多的。" }),
        ),
      ["甲书第5段", "多的。", "甲书第6段"],
    ],
    [
      "少了一段",
      () => window.library.restored(0, {}, (all) => all.splice(6, 1)),
      ["甲书第5段", "甲书第7段", "甲书第8段"],
    ],
    [
      "两段换了次序",
      () =>
        window.library.restored(0, {}, (all) =>
          all.splice(5, 2, all[6]!, all[5]!),
        ),
      ["甲书第6段", "甲书第5段", "甲书第7段"],
    ],
  ] satisfies [string, () => void, string[]][]) {
    test(`字都一样，只是${what}，也换成新的`, async ({ page }) => {
      await caret(page, 1);
      await away(page);
      await page.keyboard.type("我的");
      await page.evaluate(change);
      await order(page, "comeBack");
      for (const [nth, text] of now.entries()) {
        await expect(line(page, 5 + nth)).toContainText(text);
      }
      await expect.poll(() => saved(page, 0, 1)).toMatch(/^我的甲书第1段/);
      await expect(status(page)).toHaveText("已保存");
    });
  }

  for (const [what, change, name, value] of [
    [
      "标题级别不同",
      () => window.library.restored(0, {}, (all) => (all[5]!.level = 2)),
      "data-level",
      "2",
    ],
    [
      "那一段是另外写的",
      () =>
        window.library.restored(
          0,
          {},
          (all) => (all[5] = { ...all[5]!, id: "new" as never }),
        ),
      "data-id",
      "new",
    ],
  ] satisfies [string, () => void, string, string][]) {
    test(`字都一样，只是${what}，也换成新的`, async ({ page }) => {
      await caret(page, 1);
      await away(page);
      await page.keyboard.type("我的");
      await page.evaluate(change);
      await order(page, "comeBack");
      await expect(line(page, 5)).toHaveAttribute(name, value);
      await expect.poll(() => saved(page, 0, 1)).toMatch(/^我的甲书第1段/);
    });
  }

  test("断开时点了“已处理”，回来不做了，要告诉编辑", async ({ page }) => {
    await page.evaluate(() => window.library.comment(0, 1, "这里对吗"));
    await button(page, "批注").click();
    await expect(button(page, "已处理")).toBeVisible();
    await away(page);
    await button(page, "已处理").click();
    await page.waitForTimeout(200);
    await restore(page, { 3: "恢复回来的一段。" });
    await order(page, "comeBack");
    await expect(notice(page)).toContainText("刚才点的那一步没有做");
    await expect(line(page, 3)).toHaveText("恢复回来的一段。");
    expect(await page.evaluate(() => window.library.handled)).toEqual([]);
    await button(page, "知道了").click();
    await expect(notice(page)).toBeHidden();
    await expect(status(page)).toHaveText("已保存");
  });

  test("断开时点了“撤销”，回来不做了，不说成没有可撤销的", async ({ page }) => {
    await caret(page, 1);
    await away(page);
    await button(page, "撤销").click();
    await page.waitForTimeout(200);
    await restore(page, { 3: "恢复回来的一段。" });
    await order(page, "comeBack");
    await expect(notice(page)).toContainText("刚才点的那一步没有做");
    await expect(status(page)).toHaveText("已保存");
  });
});

test("等编辑选留哪一份时，看旧版、收起来再回来、打别的字，都不说已保存", async ({
  page,
}) => {
  const CHOOSE = "有几处要你选，选好才算存好";
  await caret(page, 1);
  await away(page);
  await page.keyboard.type("我的");
  await restore(page, { 1: "恢复回来的一段。" });
  await order(page, "comeBack");
  await expect(button(page, "用我的草稿")).toBeVisible();
  await expect(status(page)).toHaveText(CHOOSE);

  await page.evaluate(() => window.app.current!.cover.set("这里是旧版"));
  await expect(page.getByText("这里是旧版")).toBeVisible();
  await expect(status(page)).toHaveText(CHOOSE);
  await page.evaluate(() => window.app.current!.cover.set(undefined));
  await expect(status(page)).toHaveText(CHOOSE);

  await openBook(page, "乙书");
  await expect(status(page)).toHaveText("已保存");
  await page.evaluate(() => window.library.elsewhere(0, 8, "别处改的。"));
  await openBook(page, "甲书");
  await expect(line(page, 8)).toHaveText("别处改的。");
  await expect(status(page)).toHaveText(CHOOSE);

  await caret(page, 4);
  await page.keyboard.type("另一段");
  await expect.poll(() => saved(page, 0, 4)).toMatch(/^另一段甲书第4段/);
  await expect(status(page)).toHaveText(CHOOSE);

  await button(page, "用已保存的").click();
  await expect(status(page)).toHaveText("已保存");
  await expect(notice(page)).toBeHidden();
  expect(await saved(page, 0, 1)).toBe("恢复回来的一段。");
});

test("读到的比手里的旧，不拿它盖掉新写的字", async ({ page }) => {
  await quiet(page);
  await page.evaluate(() => {
    window.library.on("manuscript.changes", () => ({
      kind: "everything" as const,
    }));
    window.library.late = "endnote";
    window.library.elsewhere(0, 3, "别处改的。", true);
  });
  await expect
    .poll(() => page.evaluate(() => window.library.answeredLate))
    .toBe(true);
  // 那份旧的还在路上，这边又写了一段，存好了。
  await caret(page, 1);
  await page.keyboard.type("后写的");
  await expect.poll(() => saved(page, 0, 1)).toMatch(/^后写的甲书第1段/);
  await expect(status(page)).toHaveText("已保存");
  await page.evaluate(() => window.library.arrive());
  await painted(page);
  await later(page, 200);
  await expect(line(page, 1)).toHaveText(/^后写的甲书第1段/);
  await page.keyboard.type("接着写的");
  await expect
    .poll(() => saved(page, 0, 1))
    .toMatch(/^后写的接着写的甲书第1段/);
  await expect(line(page, 3)).toHaveText("别处改的。");
});

test("交给服务以前，本机先存好", async ({ page }) => {
  await caret(page, 1);
  await slowDisk(page, 300);
  await page.keyboard.type("先记下");
  await expect.poll(() => commits(page)).toHaveLength(1);
  const [stored, sent] = await page.evaluate(() => [
    window.storedAt!,
    window.library.commits[0]!.at,
  ]);
  // 两边都在同一刻记的时候，先后差不到几毫秒；没有等的，要早将近三百毫秒。
  expect(stored! - sent!).toBeLessThan(50);
});

test("排在撤销后面的字，轮到它时换了依据的版本，也先记好再交", async ({
  page,
}) => {
  await page.evaluate(() => {
    window.library.on("manuscript.history", () => ({ undo: null, redo: null }));
    window.library.hold("manuscript.history");
  });
  await caret(page, 1);
  await button(page, "撤销").click();
  await slowDisk(page, 300);
  await editor(page).focus();
  await page.keyboard.type("后面的");
  await later(page, 1200);
  expect(await commits(page)).toEqual([]);
  await page.evaluate(() => window.library.release("manuscript.history"));
  await expect.poll(() => commits(page)).toHaveLength(1);
  await later(page, 600);
  const [stored, sent] = await page.evaluate(() => [
    window.storedAt!,
    window.library.commits[0]!.at,
  ]);
  expect(stored! - sent!).toBeLessThan(50);
});

test("刚打完就点关闭，先交上去再关", async ({ page }) => {
  await caret(page, 1);
  await page.keyboard.type("最后几个字");
  await page.evaluate(() => window.library.askToClose());
  await expect
    .poll(() => page.evaluate(() => window.library.closeAnswers))
    .toEqual([true]);
  expect(await saved(page, 0, 1)).toMatch(/^最后几个字甲书第1段/);
});

test.describe("断开的时候", () => {
  test("打开第四本，停着的不放，照样能回去看", async ({ page }) => {
    await openBook(page, "乙书");
    await openBook(page, "丙书");
    await away(page);
    await button(page, "书库").click();
    await button(page, "丁书").click();
    await page.waitForTimeout(300);
    await button(page, "书库").click();
    await button(page, "甲书").click();
    await expect(line(page, 1)).toContainText("甲书第1段");
    await expect(editor(page)).toBeVisible();
  });

  test("一直打字，合成几份，不是一个字一份", async ({ page }) => {
    await caret(page, 1);
    await away(page);
    await expect(notice(page)).toContainText("后台服务断开了");
    await page.keyboard.type("一二三四五六七八九十".repeat(6), { delay: 15 });
    await expect(notice(page)).toContainText("1 段");
    await expect.poll(() => drafts(page)).toBeGreaterThan(0);
    await later(page, 700);
    expect(await drafts(page)).toBeLessThanOrEqual(2);
    await order(page, "comeBack");
    await expect(status(page)).toHaveText("已保存");
    expect((await commits(page)).length).toBeLessThanOrEqual(2);
    expect(await saved(page, 0, 1)).toMatch(/^(一二三四五六七八九十){6}甲书/);
  });

  test("正在组字，说清楚有一段没存", async ({ page }) => {
    await caret(page, 1);
    const input = await composing(page);
    await input.write("wo");
    await away(page);
    await expect(notice(page)).toContainText("后台服务断开了");
    await expect(notice(page)).toContainText("1 段还没保存");
    await input.choose("我");
    await expect(notice(page)).toContainText("“我甲书第1段");
  });

  test("输入法刚打开、一个字母还没出来，也不说成“有 0 段”", async ({
    page,
  }) => {
    await caret(page, 1);
    const ime = (type: string) =>
      editor(page).evaluate(
        (editor, type) => editor.dispatchEvent(new CompositionEvent(type)),
        type,
      );
    await ime("compositionstart");
    await away(page);
    await expect(notice(page)).toContainText("1 段还没保存");
    await ime("compositionend");
  });
});

test.describe("等的途中断开过", () => {
  /** 做一件要等的事，头一次等着不回来。返回后写下的是第几次定的。 */
  const start = (page: Page) =>
    page.evaluate(() => {
      const session = window.app.current!;
      const { manuscript } = session.book.value;
      const wait = new Promise<void>((resolve) => (window.go = resolve));
      window.library.on("manuscript.undo", () => {});
      let times = 0;
      void session.perform(async () => {
        const nth = (times += 1);
        if (nth === 1) await wait;
        const undoes = `第 ${nth} 次定的` as never;
        const params = { manuscript, base: 1 as never, undoes };
        const intent = crypto.randomUUID() as never;
        return { name: "manuscript.undo", params: { ...params, intent } };
      });
    });
  const undone = (page: Page) =>
    page.evaluate(() =>
      window.library.calls.flatMap(({ op }) =>
        op.name === "manuscript.undo" ? [op.params.undoes as string] : [],
      ),
    );

  test("断开以前定的撤销不照用，回来再定一次", async ({ page }) => {
    await start(page);
    await away(page);
    await page.evaluate(() => window.go!());
    await order(page, "comeBack");
    await expect.poll(() => undone(page)).toEqual(["第 2 次定的"]);
    await expect(status(page)).toHaveText("已保存");
  });

  test("定好以前已经不做了的，定好了也不交", async ({ page }) => {
    await start(page);
    await away(page);
    // 库换过，照原来那个库定的不做了。
    await page.evaluate(() =>
      window.library.restored(0, { 5: "从备份回来的一段。" }),
    );
    await order(page, "comeBack");
    await expect(notice(page)).toContainText("刚才点的那一步没有做");
    await page.evaluate(() => window.go!());
    await expect(status(page)).toHaveText("已保存");
    expect(await undone(page)).toEqual([]);
  });

  test("定好以前编辑说了不要，就不做了；又说不关了，再定一次", async ({
    page,
  }) => {
    await start(page);
    await page.evaluate(() => window.app.current!.leave());
    await page.evaluate(() => window.go!());
    await painted(page);
    expect(await undone(page)).toEqual([]);
    await page.evaluate(() => window.app.current!.stay());
    await expect.poll(() => undone(page)).toEqual(["第 2 次定的"]);
    await expect(status(page)).toHaveText("已保存");
  });

  test("正往新的稿件上合：不当成合不了，回来自己存好", async ({ page }) => {
    await page.evaluate(() =>
      window.library.elsewhere(0, 5, "别处改过的一段。"),
    );
    await page.evaluate(() => window.library.hold("manuscript.paragraphs"));
    await caret(page, 1);
    await page.keyboard.type("我写的");
    // 交上去说依据过期了，正在读新的。
    await expect.poll(() => commits(page)).toHaveLength(1);
    await expect
      .poll(() =>
        page.evaluate(() => window.library.calls.at(-1)!.op.name as string),
      )
      .toBe("manuscript.paragraphs");
    await away(page);
    await page.evaluate(() => window.library.release("manuscript.paragraphs"));
    await order(page, "comeBack");
    await expect(status(page)).toHaveText("已保存");
    await expect(notice(page)).toBeHidden();
    expect(await saved(page, 0, 1)).toMatch(/^我写的甲书第1段/);
    await expect(line(page, 5)).toHaveText("别处改过的一段。");
  });
});
