import { expect, type Page, test } from "@playwright/test";
import {
  away,
  begin,
  button,
  caret,
  commits,
  crash,
  disk,
  drafts,
  editor,
  kept,
  line,
  linked,
  notice,
  open,
  openBook,
  order,
  reopen,
  saved,
  sent,
  status,
  title,
} from "./support";

// 服务没了又回来：断开时照样打字，回来以后用原来的写号补交，只落一次，也不写到换过的库里去。

/** 每个写号交过几次。 */
const timesOf = async (page: Page) => {
  const times = new Map<string, number>();
  for (const id of await sent(page)) times.set(id, (times.get(id) ?? 0) + 1);
  return [...times.values()];
};

test.beforeEach(async ({ page }) => {
  await open(page);
});

test.describe("断开时打的字", () => {
  test("接着打，回来以后都存上，只存一次", async ({ page }) => {
    await caret(page, 1);
    await page.keyboard.type("断开前");
    await away(page);
    await page.keyboard.type("断开中");
    await page.waitForTimeout(600);
    await caret(page, 2);
    await page.keyboard.type("另一段");
    await expect.poll(() => drafts(page)).toBeGreaterThan(1);
    await order(page, "comeBack");
    await page.keyboard.type("回来后");
    await expect(status(page)).toHaveText("已保存");
    await expect.poll(() => drafts(page)).toBe(0);
    expect(await saved(page, 0, 1)).toMatch(/^断开前断开中甲书第1段/);
    expect(await saved(page, 0, 2)).toMatch(/^另一段回来后甲书第2段/);
    expect((await timesOf(page)).every((times) => times === 1)).toBe(true);
  });

  test("服务收过、回执丢了的，用原来的写号认出来，不写第二遍", async ({
    page,
  }) => {
    await page.evaluate(() =>
      window.library.hold("manuscript.commit_edit", { answered: true }),
    );
    await caret(page, 1);
    await page.keyboard.type("只此一次");
    await expect.poll(() => commits(page)).toHaveLength(1);
    await away(page);
    await page.evaluate(() => window.library.release("manuscript.commit_edit"));
    await page.keyboard.type("后面的");
    await order(page, "comeBack");
    await expect(status(page)).toHaveText("已保存");
    expect(await saved(page, 0, 1)).toMatch(/^只此一次后面的甲书第1段/);
    const [first, second] = await sent(page);
    expect(second).toBe(first);
    expect(await commits(page)).toHaveLength(2);
  });

  test("一断再断，也只存一次", async ({ page }) => {
    await caret(page, 1);
    for (const word of ["一", "二", "三"]) {
      await away(page);
      await page.keyboard.type(word);
      await page.waitForTimeout(500);
      await order(page, "comeBack");
      await linked(page);
    }
    await expect(status(page)).toHaveText("已保存");
    expect(await saved(page, 0, 1)).toMatch(/^一二三甲书第1段/);
  });

  test("撤销正好赶上断开，回来以后照样做", async ({ page }) => {
    await page.evaluate(() => {
      window.library.on("manuscript.history", () => ({
        undo: null,
        redo: null,
      }));
    });
    await caret(page, 1);
    await away(page);
    await page.keyboard.type("字");
    await button(page, "撤销").click();
    await page.waitForTimeout(300);
    await order(page, "comeBack");
    await expect(status(page)).toHaveText("没有可以撤销的了");
    expect(await saved(page, 0, 1)).toMatch(/^字甲书第1段/);
  });
});

test.describe("回来的服务，库换过了", () => {
  // 从备份恢复的库，版本号可能碰巧一样，字不一样。

  test("手里没有草稿，也要整份换成新的", async ({ page }) => {
    await away(page);
    await page.evaluate(() =>
      window.library.restored(0, { 1: "恢复回来的一段。" }),
    );
    await order(page, "comeBack");
    await expect(line(page, 1)).toHaveText("恢复回来的一段。");
    await caret(page, 1);
    await page.keyboard.type("接着");
    await expect.poll(() => saved(page, 0, 1)).toBe("接着恢复回来的一段。");
  });

  test("改过的那一段变了：问编辑，不写进去", async ({ page }) => {
    await caret(page, 1);
    await away(page);
    await page.keyboard.type("我的");
    await page.waitForTimeout(500);
    await page.evaluate(() =>
      window.library.restored(0, { 1: "恢复回来的一段。" }),
    );
    await order(page, "comeBack");
    await expect(notice(page).locator("dd").first()).toHaveText(
      "恢复回来的一段。",
    );
    expect(await saved(page, 0, 1)).toBe("恢复回来的一段。");
    expect(await commits(page)).toEqual([]);
    await button(page, "用我的草稿").click();
    await expect.poll(() => saved(page, 0, 1)).toMatch(/^我的甲书第1段/);
    await expect.poll(() => drafts(page)).toBe(0);
  });

  test("别的段变了：我的照样存上，那一段换成新的", async ({ page }) => {
    await caret(page, 1);
    await away(page);
    await page.keyboard.type("我的");
    await page.waitForTimeout(500);
    await page.evaluate(() =>
      window.library.restored(0, { 3: "恢复回来的一段。" }),
    );
    await order(page, "comeBack");
    await expect(line(page, 3)).toHaveText("恢复回来的一段。");
    await expect.poll(() => saved(page, 0, 1)).toMatch(/^我的甲书第1段/);
    await caret(page, 3);
    await page.keyboard.type("接着");
    await expect.poll(() => saved(page, 0, 3)).toBe("接着恢复回来的一段。");
  });

  test("交出去没有回音的撤销，是照原来那个库定的，不再做", async ({ page }) => {
    await page.evaluate(() => {
      const step = { intent: "step" as never, kind: "type" as const, at: 0 };
      window.library.on("manuscript.history", () => ({
        undo: step,
        redo: null,
      }));
      window.library.on("manuscript.undo", () => {
        window.library.elsewhere(0, 1, "撤销做下去了。");
      });
      window.library.hold("manuscript.undo");
    });
    await button(page, "撤销").click();
    await expect.poll(() => sent(page)).toHaveLength(1);
    await away(page);
    await page.evaluate(() => {
      window.library.release("manuscript.undo");
      window.library.restored(0, { 1: "恢复回来的一段。" });
    });
    await order(page, "comeBack");
    await expect(line(page, 1)).toHaveText("恢复回来的一段。");
    await page.waitForTimeout(300);
    expect(await sent(page)).toHaveLength(1);
    expect(await saved(page, 0, 1)).toBe("恢复回来的一段。");
  });

  test("还没核对完就打字，先不交", async ({ page }) => {
    await caret(page, 1);
    await away(page);
    await page.evaluate(() => {
      window.library.restored(0, { 1: "恢复回来的一段。" });
      window.library.hold("manuscript.paragraphs");
    });
    await order(page, "comeBack");
    await linked(page);
    await page.keyboard.type("抢先打的");
    await page.waitForTimeout(800);
    expect(await commits(page)).toEqual([]);
    await page.evaluate(() => window.library.release("manuscript.paragraphs"));
    await expect(notice(page).locator("dd").nth(1)).toContainText("抢先打的");
    expect(await saved(page, 0, 1)).toBe("恢复回来的一段。");
  });

  test("核对的途中又断了，下次回来接着核对", async ({ page }) => {
    await caret(page, 1);
    await away(page);
    await page.keyboard.type("我的");
    await page.waitForTimeout(500);
    await page.evaluate(() => {
      window.library.restored(0, { 1: "恢复回来的一段。" });
      window.library.hold("manuscript.paragraphs");
    });
    await order(page, "comeBack");
    await linked(page);
    await away(page);
    await page.evaluate(() => window.library.release("manuscript.paragraphs"));
    await order(page, "comeBack");
    await expect(notice(page).locator("dd").first()).toHaveText(
      "恢复回来的一段。",
    );
    expect(await commits(page)).toEqual([]);
  });

  test("收起来的书作废，下次打开是新的；没存的字先存好", async ({ page }) => {
    await page.evaluate(() => window.library.hold("manuscript.commit_edit"));
    await caret(page, 1);
    await page.keyboard.type("没存的");
    const root = await editor(page).elementHandle();
    await openBook(page, "乙书");
    const other = await editor(page).elementHandle();
    await openBook(page, "丙书");
    await expect(status(page)).toHaveText("已保存");
    await away(page);
    await page.evaluate(() => {
      window.library.release("manuscript.commit_edit");
      window.library.restored(1, { 1: "恢复回来的一段。" });
    });
    await order(page, "comeBack");
    await expect.poll(() => kept(page)).toEqual(["丙书"]);
    await expect.poll(() => saved(page, 0, 1)).toMatch(/^没存的甲书第1段/);
    await openBook(page, "乙书");
    await expect(line(page, 1)).toHaveText("恢复回来的一段。");
    for (const one of [root, other]) {
      expect(await one!.evaluate((one) => one.isConnected)).toBe(false);
    }
  });
});

test.describe("说清楚", () => {
  test("很快就接上的，不弹出来", async ({ page }) => {
    await order(page, "goAway");
    await page.waitForTimeout(500);
    await expect(notice(page)).toBeHidden();
    await order(page, "comeBack");
    await expect(status(page)).toHaveText("已保存");
    await page.waitForTimeout(1500);
    await expect(notice(page)).toBeHidden();
  });

  test("一时接不上：出了什么事、哪些没存、怎么办，接上就收走", async ({
    page,
  }) => {
    await away(page);
    await expect(notice(page)).toContainText("后台服务断开了");
    await expect(notice(page)).toContainText("没有还没保存的字");
    await caret(page, 1);
    await page.keyboard.type("这几个字");
    await expect(notice(page)).toContainText("1 段");
    await expect(notice(page)).toContainText("这几个字甲书第1段");
    await expect(notice(page)).toContainText("这台电脑");
    await caret(page, 4);
    await page.keyboard.type("还有");
    await expect(notice(page)).toContainText("2 段");
    await button(page, "把文字另存成文件").click();
    const [copy] = await page.evaluate(() => window.library.saved);
    expect(copy!.text).toContain("这几个字甲书第1段");
    // 照样看得见、选得中、打得了字。
    await page.keyboard.type("接着");
    await expect(line(page, 4)).toContainText("还有接着甲书第4段");
    await order(page, "comeBack");
    await expect(notice(page)).toBeHidden();
    await expect(status(page)).toHaveText("已保存");
  });

  test("只有本机没记下来的批注：停下时说的和关窗口时说的一样", async ({
    page,
  }) => {
    await disk(page, { fail: "这里要再查" });
    await begin(page);
    await expect
      .poll(() => page.evaluate(() => window.app.current!.unsettled.cards))
      .toBe("lost");
    await order(page, "stop");
    await expect(notice(page)).toContainText("不再自动重新打开");
    const said = "《甲书》的批注里有 1 处写到一半：“这里要再查”。";
    const lost = "这台电脑上没有记下来，关了这些字就没了。";
    await expect(notice(page)).toContainText(said);
    await expect(notice(page)).toContainText(lost);
    await expect(notice(page)).not.toContainText("没有还没保存的字");
    await page.evaluate(() => window.library.askToClose());
    await expect(notice(page)).toContainText("窗口先没有关");
    await expect(notice(page)).toContainText(said);
    await expect(notice(page)).toContainText(lost);
  });

  test("不再启动了：在哪一页都说，几本书的都列出来、都能另存", async ({
    page,
  }) => {
    await page.evaluate(() => window.library.hold("manuscript.commit_edit"));
    await caret(page, 1);
    await page.keyboard.type("甲的字");
    await openBook(page, "乙书");
    await caret(page, 1);
    await page.keyboard.type("乙的字");
    await expect(status(page)).toHaveText("正在保存…");
    await order(page, "stop");
    await expect(notice(page)).toContainText("不再自动重新打开");
    await expect(notice(page)).toContainText("《甲书》");
    await expect(notice(page)).toContainText("《乙书》");
    await button(page, "书库").click();
    await expect(notice(page)).toContainText("不再自动重新打开");
    await button(page, "把《甲书》的文字另存成文件").click();
    await button(page, "把《乙书》的文字另存成文件").click();
    const copies = await page.evaluate(() => window.library.saved);
    expect(copies.map(({ name }) => name)).toEqual(["甲书.txt", "乙书.txt"]);
    expect(copies[0]!.text).toContain("甲的字甲书第1段");
    expect(copies[1]!.text).toContain("乙的字乙书第1段");
    await expect(page.getByRole("alert")).toHaveCount(1);
  });

  test("本机也存不下的，要说现在就另存", async ({ page }) => {
    await page.addInitScript(() => {
      IDBFactory.prototype.open = () => {
        throw new Error("存不了");
      };
    });
    await reopen(page);
    await button(page, "先不管").click();
    await away(page);
    await caret(page, 1);
    await page.keyboard.type("记不下来");
    await expect(notice(page)).toContainText("这台电脑上也没有记下来");
  });
});

test.describe("关窗口", () => {
  const close = (page: Page) =>
    page.evaluate(() => window.library.askToClose());
  const answers = (page: Page) =>
    page.evaluate(() => window.library.closeAnswers);
  const twoUnsaved = async (page: Page) => {
    await page.evaluate(() => window.library.hold("manuscript.commit_edit"));
    await caret(page, 1);
    await page.keyboard.type("甲的字");
    await openBook(page, "乙书");
    await caret(page, 1);
    await page.keyboard.type("乙的字");
    await expect(status(page)).toHaveText("正在保存…");
    await order(page, "stop");
    await expect(notice(page)).toContainText("不再自动重新打开");
    await button(page, "设置").click();
    await close(page);
    await expect(notice(page)).toContainText("窗口先没有关");
    expect(await answers(page)).toEqual([false]);
  };

  test("都存好了，服务停着也关得掉", async ({ page }) => {
    await order(page, "stop");
    await expect(notice(page)).toContainText("不再自动重新打开");
    await close(page);
    await expect.poll(() => answers(page)).toEqual([true]);
  });

  test("几本都有没存的：一次说全，另存后关闭，一本不漏", async ({ page }) => {
    await twoUnsaved(page);
    await expect(notice(page)).toContainText("《甲书》");
    await expect(notice(page)).toContainText("《乙书》");
    await button(page, "另存后关闭").click();
    await expect.poll(() => answers(page)).toEqual([false, true]);
    const copies = await page.evaluate(() => window.library.saved);
    expect(copies.map(({ name }) => name)).toEqual(["甲书.txt", "乙书.txt"]);
    // 没有说不要，本机那份留着，下次打开接着交。
    expect(await drafts(page)).toBe(2);
  });

  test("另存时取消，窗口不关，还能再选", async ({ page }) => {
    await twoUnsaved(page);
    await page.evaluate(() => (window.library.refuseCopy = true));
    await button(page, "另存后关闭").click();
    await page.waitForTimeout(200);
    expect(await answers(page)).toEqual([false]);
    await expect(notice(page)).toContainText("窗口先没有关");
    await button(page, "先不关").click();
    await expect(notice(page)).toContainText("不再自动重新打开");
    await expect(title(page)).toHaveText("甲书");
    await expect(line(page, 1)).toContainText("甲的字甲书第1段");
  });

  test("不保存直接关：两本的都不要了，下次不再提", async ({ page }) => {
    await twoUnsaved(page);
    await button(page, "不保存，直接关").click();
    await expect.poll(() => answers(page)).toEqual([false, true]);
    await reopen(page);
    await expect(status(page)).toHaveText("已保存");
    expect(await drafts(page)).toBe(0);
    await expect(line(page, 1)).toHaveText(/^甲书第1段/);
  });
});

test("页面进程没了再开，字一个不少，补交只落一次", async ({ page }) => {
  await page.evaluate(() => window.library.hold("manuscript.commit_edit"));
  await caret(page, 1);
  await page.keyboard.type("交了没有回音的");
  await expect.poll(() => commits(page)).toHaveLength(0);
  await page.waitForTimeout(500);
  await caret(page, 2);
  await page.keyboard.type("排着队的");
  await page.waitForTimeout(500);
  await caret(page, 3);
  // 刚打完，还没有停够交出去的工夫，只来得及记在本机。
  await page.keyboard.type("刚打的");
  await expect.poll(() => drafts(page)).toBe(3);

  const next = await crash(page);
  await expect(status(next)).toHaveText("已保存");
  await expect(line(next, 1)).toHaveText(/^交了没有回音的甲书第1段/);
  await expect(line(next, 2)).toHaveText(/^排着队的甲书第2段/);
  await expect(line(next, 3)).toHaveText(/^刚打的甲书第3段/);
  await expect.poll(() => drafts(next)).toBe(0);
  expect(await saved(next, 0, 1)).toMatch(/^交了没有回音的甲书第1段/);
  expect(await saved(next, 0, 2)).toMatch(/^排着队的甲书第2段/);
  expect(await saved(next, 0, 3)).toMatch(/^刚打的甲书第3段/);
});
