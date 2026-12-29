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
  drafts,
  line,
  notice,
  open,
  openBook,
  order,
  painted,
  puts,
  rail,
  reopen,
  saved,
  settledAs,
  slowClear,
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
  await settledAs(page, "stored");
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

test.describe("本机一样也写不进去，又有两处要编辑选", () => {
  test.beforeEach(async ({ page }) => {
    await disk(page, { fail: "" });
    await away(page);
    for (const nth of [1, 3]) {
      await caret(page, nth);
      await page.keyboard.insertText("我的");
      await settledAs(page, "lost");
    }
    await page.evaluate(() =>
      window.library.restored(0, { 1: "恢复的一段。", 3: "恢复的又一段。" }),
    );
    await order(page, "comeBack");
    await expect(button(page, "用我的草稿")).toBeVisible();
  });

  test("选好一处、存进去了，页面没了：剩下那处也说", async ({ page }) => {
    await button(page, "用我的草稿").click();
    await expect.poll(() => saved(page, 0, 1)).toContain("我的");
    await settledAs(page, "lost");
    const next = await crash(page);
    await expect(notice(next)).toContainText(SAID);
  });
});

test("本机写不进去，别处又改了同一段，正一处一处选着就没了：说", async ({
  page,
}) => {
  await disk(page, { fail: "" });
  await page.evaluate(() => window.library.elsewhere(0, 1, "别处改的一段。"));
  await caret(page, 1);
  await page.keyboard.insertText("我的");
  await button(page, "一处一处选").click();
  await expect(button(page, "用我的草稿")).toBeVisible();
  await settledAs(page, "lost");
  const next = await crash(page);
  await expect(notice(next)).toContainText(SAID);
});

test("记下了的字，停手交出来时又写一遍，途中没了：不说", async ({ page }) => {
  await away(page);
  await caret(page, 1);
  await disk(page, {});
  await page.evaluate(() => {
    // 头一遍记完以后，后面的都拖着。
    const { put } = IDBObjectStore.prototype;
    let nth = 0;
    IDBObjectStore.prototype.put = function (...asked) {
      const store = IDBObjectStore.prototype as { how?: { held?: boolean } };
      if ((nth += 1) > 1) store.how = { held: true };
      return put.apply(this, asked);
    };
  });
  await page.keyboard.insertText("记下了的字");
  await expect.poll(() => puts(page)).toBe(2);
  const next = await crash(page);
  await expect.poll(() => saved(next, 0, 1)).toMatch(/^记下了的字/);
  await quietly(next);
});

test.describe("等着选的那一处", () => {
  /** 服务那边的同一段换过了，重开以后要选。那一处已经记在本机。 */
  test.beforeEach(async ({ page }) => {
    await caret(page, 1);
    await away(page);
    await page.keyboard.insertText("我的");
    await written(page, "我的");
    await page.evaluate(() =>
      window.library.restored(0, { 1: "恢复回来的一段。" }),
    );
    await settledAs(page, "stored");
  });

  test("本来就记着，再写一遍的途中没了：不说", async ({ page }) => {
    await disk(page, { held: true });
    await order(page, "comeBack");
    await expect(button(page, "用我的草稿")).toBeVisible();
    const next = await crash(page);
    await button(next, "用已保存的").click();
    await quietly(next);
  });

  test("没记成，编辑选了用已保存的：手里没有要记的了，不说", async ({
    page,
  }) => {
    await disk(page, { fail: "" });
    await order(page, "comeBack");
    await expect(button(page, "用我的草稿")).toBeVisible();
    await settledAs(page, "lost");
    await button(page, "用已保存的").click();
    await settledAs(page, "stored");
    await expect.poll(() => drafts(page)).toBe(0);
    const next = await crash(page);
    await quietly(next);
  });
});

test.describe("真的摆出来了才算说过", () => {
  /** 乙书上次突然没了。再去打开它，稿件先扣着不给。 */
  test.beforeEach(async ({ page }) => {
    await page.evaluate(() => {
      const { id } = window.library.books[1]!.summary;
      localStorage.setItem(`ai7-unrecorded ${id}`, "1");
      window.library.hold("manuscript.paragraphs");
    });
    await button(page, "书库").click();
    await button(page, "乙书").click();
    await expect(status(page)).not.toHaveText("已保存");
  });
  const arrive = (page: Page) =>
    page.evaluate(() => window.library.release("manuscript.paragraphs"));
  const loaded = (page: Page) =>
    expect
      .poll(() =>
        page.evaluate(
          () =>
            !!window.app.session(window.library.books[1]!.summary.id)?.editor,
        ),
      )
      .toBe(true);

  test("在后台装完，没看到就关了：下次还说", async ({ page }) => {
    await button(page, "书库").click();
    await arrive(page);
    await loaded(page);
    await painted(page);
    await reopen(page);
    await openBook(page, "乙书");
    await expect(notice(page)).toContainText(SAID);
    await reopen(page);
    await openBook(page, "乙书");
    await quietly(page);
  });

  test("在后台装完，再回到这本书：看到了，就只说这一次", async ({ page }) => {
    await button(page, "书库").click();
    await arrive(page);
    await loaded(page);
    await openBook(page, "乙书");
    await expect(notice(page)).toContainText(SAID);
    await painted(page);
    await reopen(page);
    await openBook(page, "乙书");
    await quietly(page);
  });

  test("给别的提示盖住了，没看到就关了：下次还说", async ({ page }) => {
    await page.evaluate(() => window.library.dropIn({ refused: "several" }));
    await arrive(page);
    await loaded(page);
    await expect(notice(page)).toContainText("一次只能拖一个");
    // 自己又打了字、又存好了，也不能把那一笔擦掉。
    await caret(page, 1);
    await page.keyboard.insertText("新打的");
    await expect.poll(() => saved(page, 1, 1)).toMatch(/^新打的/);
    await reopen(page);
    await openBook(page, "乙书");
    await expect(notice(page)).toContainText(SAID);
  });
});

test("答应了关，窗口没关掉，又打字：没记下来就没了，也说", async ({ page }) => {
  await close(page);
  await closed(page);
  await disk(page, { ms: 20_000 });
  await caret(page, 1);
  await page.keyboard.insertText("没来得及记的字");
  const next = await crash(page);
  await expect(notice(next)).toContainText(SAID);
});

test("只剩批注，清了 5 秒没清掉，又说先不关：重新记的途中没了，也说", async ({
  page,
}) => {
  await begin(page, "记下了的批注");
  await written(page, "记下了的批注");
  await close(page);
  await expect(button(page, "先关，下次接着写")).toBeVisible();
  await slowClear(page, 5600);
  await button(page, "不要这些字，直接关").click();
  await expect(notice(page)).toContainText("还没有清掉", { timeout: 9000 });
  // 迟到的删除真做完了，本机一条也没有。
  await expect.poll(() => drafts(page), { timeout: 8000 }).toBe(0);
  await disk(page, { held: true });
  await button(page, "先不关").click();
  await expect.poll(() => puts(page)).toBe(1);
  const next = await crash(page);
  await expect(notice(next)).toContainText(SAID);
});

test.describe("改稿的每一条路，没记下来就没了都要说", () => {
  const paste = (page: Page, words: string) =>
    page.evaluate((words) => {
      const data = new DataTransfer();
      data.setData("text/plain", words);
      document.querySelector(".ai7-editor")!.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        }),
      );
    }, words);
  const WAYS: Record<string, (page: Page) => Promise<unknown>> = {
    打字: (page) => page.keyboard.insertText("新的"),
    粘贴一段: (page) => paste(page, "粘的一段"),
    粘贴几段: (page) => paste(page, "粘的一段\n粘的又一段"),
    回车分段: (page) => page.keyboard.press("Enter"),
    删掉选中的: async (page) => {
      await page.keyboard.press("Shift+ArrowRight");
      await page.keyboard.press("Backspace");
    },
    改标题级别: (page) =>
      page.evaluate(() => window.app.current!.editor!.setLevel(1)),
    替换一处: (page) =>
      page.evaluate(() => {
        const editor = window.app.current!.editor!;
        const { id: paragraph } = editor.paragraphs()[1]!;
        editor.replace({ paragraph, start: 0, end: 2 }, "换的");
      }),
    输入法上屏: async (page) => {
      const { write, choose } = await composing(page);
      await write("guihua");
      await choose("桂花");
    },
    撤销: (page) => button(page, "撤销").click(),
    重做: (page) => button(page, "重做").click(),
    采纳建议: (page) => button(page, "接受").first().click(),
    全部替换: async (page) => {
      await button(page, "全部替换").click();
      await button(page, "换掉这 1 处").click();
    },
  };

  for (const [way, act] of Object.entries(WAYS)) {
    test(`答应了关，窗口没关掉，${way}`, async ({ page }) => {
      if (way === "采纳建议") {
        await page.evaluate(() => window.library.suggest(0, 1, "改成这样"));
        await rail(page);
        await expect(button(page, "接受").first()).toBeVisible();
      }
      if (way === "全部替换") {
        await button(page, "查找替换").click();
        await page.getByLabel("查找内容").fill("甲书第3段");
        await page.getByLabel("替换成").fill("换成的");
        await expect(button(page, "全部替换")).toBeEnabled();
      }
      await close(page);
      await closed(page);
      await caret(page, 1);
      await order(page, "stop");
      await expect(status(page)).toHaveText("后台服务已停下");
      await disk(page, { held: true });
      await act(page);
      // 改动到了手里，或者那一步排上了队。
      await expect
        .poll(() => page.evaluate(() => window.app.current!.unsaved))
        .toBe(true);
      const next = await crash(page);
      await expect(notice(next)).toContainText(SAID);
    });
  }

  test("拖放不收，稿件没有变：不用说", async ({ page }) => {
    await close(page);
    await closed(page);
    const before = await line(page, 1).textContent();
    await caret(page, 1);
    await page.evaluate(() => {
      const data = new DataTransfer();
      data.setData("text/plain", "拖来的字");
      const at = document.querySelectorAll(".ai7-editor p")[1]!;
      const { x, y } = at.getBoundingClientRect();
      at.dispatchEvent(
        new DragEvent("drop", {
          dataTransfer: data,
          clientX: x + 5,
          clientY: y + 5,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await expect(line(page, 1)).toHaveText(before!);
    const next = await crash(page);
    await expect(status(next)).toHaveText("已保存");
    await expect(notice(next)).toBeHidden();
  });
});

test("正存着一版就没了：没有改稿件，不用说", async ({ page }) => {
  await page.evaluate(() => {
    window.library.hold("versions.save");
    void window.app.current!.perform(async () => ({
      name: "versions.save",
      params: {} as never,
    }));
  });
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.library.calls.some(({ op }) => op.name === "versions.save"),
      ),
    )
    .toBe(true);
  await quietly(await crash(page));
});

test("批注本机记着、点了“记下”没等到回音就没了：不用说，批注还在", async ({
  page,
}) => {
  await begin(page, "记着的批注");
  await written(page, "记着的批注");
  await page.evaluate(() => window.library.hold("marks.add"));
  await button(page, "记下").click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.library.calls.some(({ op }) => op.name === "marks.add"),
      ),
    )
    .toBe(true);
  const next = await crash(page);
  await expect(box(next)).toHaveValue("记着的批注");
  await quietly(next);
});

test.describe("只有批注没有记下来，要放掉这本书", () => {
  test.beforeEach(async ({ page }) => {
    await disk(page, { fail: "" });
    await begin(page, "记不下的批注");
    await settledAs(page, "lost");
  });
  const first = (page: Page, how: "release" | "discard") =>
    page.evaluate(
      (how) => window.app[how](window.library.books[0]!.summary.id),
      how,
    );

  test("不放，批注还在；记下来了才放", async ({ page }) => {
    expect(await first(page, "release")).toBe(false);
    await expect(box(page)).toHaveValue("记不下的批注");
    await disk(page, {});
    await box(page).fill("记得下的批注");
    await written(page, "记得下的批注");
    await expect.poll(() => first(page, "release")).toBe(true);
    await openBook(page, "甲书");
    await expect(box(page)).toHaveValue("记得下的批注");
  });

  test("编辑只说了正文不要，批注跟着没了：再打开时说", async ({ page }) => {
    expect(await first(page, "discard")).toBe(true);
    await openBook(page, "甲书");
    await expect(notice(page)).toContainText(SAID);
  });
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
