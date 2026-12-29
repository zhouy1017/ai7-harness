import { expect, type Page, test } from "@playwright/test";
import {
  added,
  away,
  begin,
  beginReply,
  box,
  button,
  caret,
  commits,
  crash,
  disk,
  drafts,
  editor,
  gone,
  line,
  linked,
  notice,
  open,
  openBook,
  order,
  painted,
  pick,
  rail,
  reopen,
  reply,
  saved,
  settledAs,
  slowClear,
  slowDisk,
  status,
  written,
} from "./support";

// 说了“不保存，直接关”，本机却没清掉，又说“先不关”：当什么都没丢。正在清的时候再点关闭，等同一次。

const close = (page: Page) => page.evaluate(() => window.library.askToClose());
const answers = (page: Page) =>
  page.evaluate(() => window.library.closeAnswers);
const release = (page: Page) =>
  page.evaluate(() => window.library.release("manuscript.commit_edit"));

/** 下一次清本机清不掉。 */
const failClear = (page: Page) =>
  page.evaluate(() => {
    const real = IDBObjectStore.prototype.delete;
    IDBObjectStore.prototype.delete = () => {
      IDBObjectStore.prototype.delete = real;
      throw new Error("清不掉");
    };
  });

const WAYS = {
  清不掉: failClear,
  "拖过 5 秒才清掉": (page: Page) => slowClear(page, 5600),
};

/** 眼前、服务一个字不差，本机不剩。 */
async function same(page: Page): Promise<void> {
  await expect(status(page)).toHaveText("已保存", { timeout: 15_000 });
  const shown = await editor(page).locator("p").allTextContents();
  const there = await page.evaluate(() =>
    window.library.books[0]!.paragraphs.map(({ text }) => text),
  );
  expect(shown).toEqual(there);
  await expect.poll(() => drafts(page), { timeout: 15_000 }).toBe(0);
}

/** 点关闭，说不保存，本机没清掉。 */
async function refuse(page: Page, way: keyof typeof WAYS): Promise<void> {
  await close(page);
  await expect(button(page, "不保存，直接关")).toBeVisible({ timeout: 8000 });
  await WAYS[way](page);
  await button(page, "不保存，直接关").click();
  await expect(notice(page)).toContainText("还没有清掉，窗口先没有关", {
    timeout: 9000,
  });
  expect(await answers(page)).toEqual([false]);
}

/** 在第 3 段“甲”字后面接着写。 */
async function goOn(page: Page): Promise<void> {
  const text = (await line(page, 3).textContent())!;
  await caret(page, 3);
  const at = text.indexOf("甲") + 1;
  for (let nth = 0; nth < at; nth += 1) {
    await page.keyboard.press("ArrowRight");
  }
  await page.keyboard.type("后写");
}

/** 分两次打，头一次交了，后一次排着队。 */
async function twice(page: Page): Promise<void> {
  await caret(page, 3);
  await page.keyboard.type("一二");
  await page.waitForTimeout(700);
  await page.keyboard.type("三四");
}

/** 各种正在交的样子：先弄成那样，点了“先不关”以后再放开。 */
const CASES: Record<
  string,
  { before(page: Page): Promise<void>; after(page: Page): Promise<void> }
> = {
  "正交着一份，还排着一份": {
    before: async (page) => {
      await page.evaluate(() => window.library.hold("manuscript.commit_edit"));
      await twice(page);
    },
    after: release,
  },
  "服务收下了，答复还在路上": {
    before: async (page) => {
      await page.evaluate(() =>
        window.library.hold("manuscript.commit_edit", { answered: true }),
      );
      await twice(page);
    },
    after: release,
  },
  断开着: {
    before: async (page) => {
      await caret(page, 3);
      await away(page);
      await page.keyboard.type("一二");
      await page.waitForTimeout(700);
      await page.keyboard.type("三四");
    },
    after: async (page) => {
      await order(page, "comeBack");
      await linked(page);
    },
  },
  "写不进去，等着再试": {
    before: async (page) => {
      await page.evaluate(() => {
        const { library } = window;
        const send = library.send.bind(library);
        let bad = true;
        window.go = () => (bad = false);
        library.send = async (frame) => {
          const text = new TextDecoder().decode(frame);
          if (bad && text.includes("manuscript.commit_edit")) {
            throw window.failure(
              { code: "STORAGE_FAILED", reason: { kind: "nothing_written" } },
              { next: "retry", retryable: true },
            );
          }
          return send(frame);
        };
      });
      await twice(page);
      await expect(status(page)).toHaveText("还没存好");
    },
    after: async (page) => {
      await page.evaluate(() => window.go!());
      await button(page, "再试一次").click();
    },
  },
  正往别处改过的稿件上合: {
    before: async (page) => {
      await page.evaluate(() => {
        window.library.elsewhere(0, 5, "别处改过的一段。");
        window.library.hold("manuscript.paragraphs");
      });
      await twice(page);
    },
    after: (page) =>
      page.evaluate(() => window.library.release("manuscript.paragraphs")),
  },
};

for (const way of Object.keys(WAYS) as (keyof typeof WAYS)[]) {
  test.describe(`${way}，又说先不关`, () => {
    test.beforeEach(({ page }) => open(page));

    for (const [what, { before, after }] of Object.entries(CASES)) {
      for (const first of ["先不关了再放开", "放开了才说先不关"] as const) {
        // “再试一次”那条在这句下面，要先不关才点得到。
        if (first !== "先不关了再放开" && what.startsWith("写不进")) continue;
        test(`${what}，${first}：字都在，接着写也写对地方`, async ({
          page,
        }) => {
          await before(page);
          await refuse(page, way);
          if (first === "先不关了再放开") {
            await button(page, "先不关").click();
            await after(page);
          } else {
            await after(page);
            await painted(page);
            // 还没有说先不关，不要的字不往下交。
            await page.waitForTimeout(200);
            expect(await saved(page, 0, 3)).not.toContain("三四");
            await button(page, "先不关").click();
          }
          await expect(notice(page)).toBeHidden({ timeout: 8000 });
          await expect(line(page, 3)).toHaveText(/^一二三四甲书第3段/);
          await expect.poll(() => saved(page, 0, 3)).toMatch(/^一二三四甲书/);
          await goOn(page);
          await expect.poll(() => saved(page, 0, 3)).toContain("甲后写书第3段");
          await expect(line(page, 3)).toHaveText(/^一二三四甲后写书第3段/);
          await same(page);
        });
      }
    }

    test("没放开窗口就没了：重新记在本机的，回来还在", async ({ page }) => {
      await CASES["断开着"]!.before(page);
      await refuse(page, way);
      await button(page, "先不关").click();
      await expect.poll(() => drafts(page), { timeout: 8000 }).toBe(2);
      const next = await crash(page);
      await expect(status(next)).toHaveText("已保存");
      await expect(line(next, 3)).toHaveText(/^一二三四甲书第3段/);
      await same(next);
    });

    test("写到一半的批注也一样都还在", async ({ page }) => {
      // 一条是上次留下、找回来的，一条是这次写的。
      await begin(page, "找回来的");
      await expect.poll(() => drafts(page)).toBe(1);
      await reopen(page);
      await expect(box(page)).toHaveValue("找回来的");
      await beginReply(page, "回一句");
      await expect.poll(() => drafts(page)).toBe(2);
      await close(page);
      await WAYS[way](page);
      await button(page, "不要这些字，直接关").click();
      await expect(notice(page)).toContainText("还没有清掉", { timeout: 9000 });
      await button(page, "先不关").click();
      await expect(box(page)).toHaveValue("找回来的");
      await expect(reply(page)).toHaveValue("回一句");
      await expect.poll(() => drafts(page), { timeout: 8000 }).toBe(2);
      const next = await crash(page);
      await expect(box(next)).toHaveValue("找回来的");
      await expect(reply(next)).toHaveValue("回一句");
      await button(next, "记下").click();
      await expect.poll(() => added(next)).toHaveLength(1);
    });
  });
}

test.describe("清不掉、正问着的时候又改了稿件：就是不关了", () => {
  const EDITS: Record<string, (page: Page) => Promise<unknown>> = {
    打字: async (page) => {
      await caret(page, 5);
      await page.keyboard.type("后来要的");
    },
    删字: async (page) => {
      await caret(page, 5);
      await page.keyboard.press("Delete");
    },
    替换一处: (page) =>
      page.evaluate(() => {
        const { editor } = window.app.current!;
        const { id: paragraph } = editor!.paragraphs()[5]!;
        editor!.replace({ paragraph, start: 0, end: 2 }, "换过的");
      }),
    撤销: async (page) => {
      await page.evaluate(() => {
        const undo = { intent: "a", label: "" } as never;
        window.library.on("manuscript.history", () => ({ undo, redo: null }));
        window.library.on("manuscript.undo", () => {});
      });
      await button(page, "撤销").click();
    },
    加批注: async (page) => {
      await pick(page, 5);
      await button(page, "加批注").click();
    },
    高亮: async (page) => {
      await pick(page, 5);
      await button(page, "高亮").click();
    },
    在回复框里写字: (page) => reply(page).fill("写到一半，再写"),
    在批注框里写字: (page) => box(page).fill("写到一半，再写"),
  };

  for (const [what, edit] of Object.entries(EDITS)) {
    test(`${what}：字都接着存，也说一声`, async ({ page }) => {
      await open(page);
      await rail(page);
      if (what === "在批注框里写字") await begin(page, "写到一半");
      if (what === "在回复框里写字") await beginReply(page, "写到一半");
      await page.evaluate(() =>
        window.library.hold("manuscript.commit_edit", { answered: true }),
      );
      await twice(page);
      await refuse(page, "清不掉");
      // 前面那份收下了，手里还有一份压着。
      await release(page);
      await painted(page);
      await edit(page);
      // 一动就换，不等停手：晚一步，编辑还点得到“再清一次”。
      expect(
        await page.evaluate(() => window.app.notice.value?.text),
      ).toContain("窗口先不关了");
      await expect(notice(page)).toContainText("窗口先不关了");
      await expect(button(page, "再清一次")).toBeHidden();
      await expect(button(page, "就这样关")).toBeHidden();
      await expect.poll(() => saved(page, 0, 3)).toMatch(/^一二三四甲书/);
      if (what.endsWith("框里写字")) {
        const field = what === "在批注框里写字" ? box(page) : reply(page);
        await expect(field).toHaveValue("写到一半，再写");
        await expect.poll(() => drafts(page)).toBe(1);
        await button(page, "取消").click();
      }
      await same(page);
      await button(page, "知道了").click();
      await expect(notice(page)).toBeHidden();
    });
  }

  test("点不保存以前刚打的，不算又改了：清不掉照样问", async ({ page }) => {
    await open(page);
    await caret(page, 3);
    await away(page);
    await page.keyboard.type("一二");
    await close(page);
    const no = button(page, "不保存，直接关");
    await expect(no).toBeVisible({ timeout: 8000 });
    await failClear(page);
    const found = await no.elementHandle();
    await caret(page, 5);
    await page.keyboard.type("三四");
    await found!.evaluate((one) => (one as HTMLElement).click());
    await expect(notice(page)).toContainText("还没有清掉，窗口先没有关");
    await page.waitForTimeout(600);
    await expect(notice(page)).toContainText("还没有清掉，窗口先没有关");
  });

  test("只说了批注不要：在稿件里打字，批注也还在", async ({ page }) => {
    await open(page);
    await begin(page, "写到一半");
    await expect.poll(() => drafts(page)).toBe(1);
    await close(page);
    await failClear(page);
    await button(page, "不要这些字，直接关").click();
    await expect(notice(page)).toContainText("还没有清掉");
    await caret(page, 5);
    await page.keyboard.type("后来要的");
    await expect(notice(page)).toContainText("窗口先不关了");
    await expect.poll(() => saved(page, 0, 5)).toMatch(/^后来要的/);
    await expect(box(page)).toHaveValue("写到一半");
    await expect.poll(() => drafts(page)).toBe(1);
  });

  test("正在清的时候打的，结果没清掉：不再问要不要再清", async ({ page }) => {
    await open(page);
    await CASES["正交着一份，还排着一份"]!.before(page);
    await close(page);
    await expect(button(page, "不保存，直接关")).toBeVisible({
      timeout: 8000,
    });
    await slowClear(page, 5600);
    await button(page, "不保存，直接关").click();
    await release(page);
    await caret(page, 5);
    await page.keyboard.type("后来要的");
    // 眼前有没存的字，就不能说已保存。
    await page.waitForTimeout(1000);
    await expect(notice(page)).toContainText("正在清掉");
    await expect(status(page)).not.toHaveText("已保存");
    await expect(notice(page)).toContainText("窗口先不关了", {
      timeout: 9000,
    });
    await expect(button(page, "再清一次")).toBeHidden();
    await same(page);
    expect(await saved(page, 0, 3)).toMatch(/^一二三四甲书/);
    expect(await saved(page, 0, 5)).toMatch(/^后来要的甲书/);
    expect(await answers(page)).toEqual([false]);
  });

  test("前面的都收下了，正在清的时候又打了字：不说已保存", async ({ page }) => {
    await open(page);
    await page.evaluate(() =>
      window.library.hold("manuscript.commit_edit", { answered: true }),
    );
    await caret(page, 3);
    await page.keyboard.type("不要");
    await close(page);
    await expect(button(page, "不保存，直接关")).toBeVisible({
      timeout: 8000,
    });
    await slowClear(page, 4000);
    await button(page, "不保存，直接关").click();
    await release(page);
    await expect(status(page)).toHaveText("已保存");
    await caret(page, 5);
    await page.keyboard.type("后来要的");
    await expect
      .poll(() =>
        page.evaluate(() => {
          const { editor, unsaved } = window.app.current!;
          return unsaved && !editor!.hasPending;
        }),
      )
      .toBe(true);
    await expect(notice(page)).toContainText("正在清掉");
    expect(await status(page).textContent()).not.toBe("已保存");
    // 清掉了照样关，后打的留在本机。
    await expect.poll(() => answers(page), { timeout: 9000 }).toContain(true);
    expect(await drafts(page)).toBe(1);
  });
});

test.describe("清不掉以后", () => {
  test.beforeEach(({ page }) => open(page));

  test("合不了的那几处照样等编辑来定", async ({ page }) => {
    await page.evaluate(() =>
      window.library.elsewhere(0, 3, "别处整个换掉了。"),
    );
    await caret(page, 3);
    await page.keyboard.type("我写的");
    await expect(status(page)).toHaveText("没有存进去，草稿还在");
    await refuse(page, "清不掉");
    await button(page, "先不关").click();
    await expect(status(page)).toHaveText("没有存进去，草稿还在");
    await expect(notice(page)).toContainText("一处一处选");
    await button(page, "丢掉草稿，用已保存的").click();
    await expect(line(page, 3)).toHaveText("别处整个换掉了。");
    await same(page);
  });

  test("原来写不进去、等着再试的，不关了就自己再试", async ({ page }) => {
    await CASES["写不进去，等着再试"]!.before(page);
    await refuse(page, "清不掉");
    await page.evaluate(() => window.go!());
    await button(page, "先不关").click();
    await expect.poll(() => saved(page, 0, 3)).toMatch(/^一二三四甲书/);
    await same(page);
    await expect(notice(page)).toBeHidden();
  });

  test("排着的撤销没有丢，先不关了接着做", async ({ page }) => {
    await page.evaluate(() => window.library.hold("manuscript.commit_edit"));
    await twice(page);
    await page.evaluate(() => {
      const params = { manuscript: window.app.current!.book.value.manuscript };
      void window.app.current!.perform(async () => ({
        name: "manuscript.undo",
        params: {
          ...params,
          base: 1 as never,
          intent: "a" as never,
          undoes: "b" as never,
        },
      }));
    });
    const undone = () =>
      page.evaluate(
        () =>
          window.library.calls.filter(({ op }) => op.name === "manuscript.undo")
            .length,
      );
    await refuse(page, "清不掉");
    await release(page);
    await painted(page);
    expect(await undone()).toBe(0);
    await button(page, "先不关").click();
    await expect.poll(undone).toBe(1);
    await expect(line(page, 3)).toHaveText(/^一二三四甲书第3段/);
    await same(page);
  });

  test("交上去的恢复旧版这时做成了：接着打的字跟着挪，不拿来问", async ({
    page,
  }) => {
    await caret(page, 3);
    await page.keyboard.type("一二");
    await expect.poll(() => saved(page, 0, 3)).toMatch(/^一二甲书/);
    await expect(status(page)).toHaveText("已保存");
    await page.evaluate(() => {
      const { library, app } = window;
      library.oldVersion = { 3: "旧版的这一段。" };
      library.hold("versions.restore", { answered: true });
      const { manuscript } = app.current!.book.value;
      const params = { manuscript } as never;
      void app.current!.perform(async () => ({
        name: "versions.restore",
        params,
      }));
    });
    await page.keyboard.type("三四");
    await refuse(page, "清不掉");
    await page.evaluate(() => window.library.release("versions.restore"));
    await page.waitForTimeout(300);
    await button(page, "先不关").click();
    await expect(line(page, 3)).toContainText("三四");
    await same(page);
    await expect(notice(page)).toBeHidden();
  });

  test("接上时正核对到一半，库又换过：不关了再核对，字不写错地方", async ({
    page,
  }) => {
    await CASES["断开着"]!.before(page);
    await page.evaluate(() => {
      window.library.restored(0, { 3: "从备份回来的，整段不一样。" });
      window.library.late = "body";
    });
    await order(page, "comeBack");
    await linked(page);
    await expect
      .poll(() => page.evaluate(() => window.library.answeredLate))
      .toBe(true);
    await refuse(page, "清不掉");
    await page.evaluate(() => window.library.arrive());
    await page.waitForTimeout(300);
    await button(page, "先不关").click();
    await expect(notice(page)).toContainText("合不到一起");
    expect(await saved(page, 0, 3)).toBe("从备份回来的，整段不一样。");
    expect(await commits(page)).toEqual([]);
  });

  test("那句话给别的盖掉了，也接着存", async ({ page }) => {
    await CASES["正交着一份，还排着一份"]!.before(page);
    await refuse(page, "清不掉");
    await release(page);
    await page.evaluate(() => window.library.dropIn({ refused: "several" }));
    await expect(notice(page)).toContainText("一次只能拖一个");
    await expect(notice(page)).toContainText("窗口先不关了");
    await expect.poll(() => saved(page, 0, 3)).toMatch(/^一二三四甲书/);
    await same(page);
  });

  test("批注还排着没有记进本机就说不要，又说先不关：记得下来", async ({
    page,
  }) => {
    await begin(page, "一");
    await expect.poll(() => drafts(page)).toBe(1);
    // 头一次存拖很久，后面的都排着。
    await page.evaluate(() => {
      const { put } = IDBObjectStore.prototype;
      IDBObjectStore.prototype.put = function (...asked) {
        IDBObjectStore.prototype.put = put;
        const until = performance.now() + 10_000;
        const wait = (): void => {
          if (performance.now() < until) this.count().onsuccess = wait;
        };
        wait();
        return put.apply(this, asked);
      };
    });
    await box(page).fill("一二");
    await page.waitForTimeout(100);
    await box(page).fill("一二三");
    await close(page);
    await button(page, "不要这些字，直接关").click();
    await expect(notice(page)).toContainText("还没有清掉", { timeout: 9000 });
    await button(page, "先不关").click();
    await page.waitForTimeout(4500);
    expect(await drafts(page)).toBe(1);
    const next = await crash(page);
    await expect(box(next)).toHaveValue("一二三");
  });

  test("再点关闭，还是问这一句", async ({ page }) => {
    await CASES["断开着"]!.before(page);
    await refuse(page, "清不掉");
    await close(page);
    await expect.poll(() => answers(page)).toEqual([false, false]);
    await expect(notice(page)).toContainText("还没有清掉，窗口先没有关");
    await button(page, "再清一次").click();
    await expect.poll(() => answers(page)).toEqual([false, false, true]);
    expect(await drafts(page)).toBe(0);
  });

  test("服务回来了再清一次：不要的字没有存进去", async ({ page }) => {
    await CASES["断开着"]!.before(page);
    await refuse(page, "清不掉");
    await order(page, "comeBack");
    await linked(page);
    await painted(page);
    await expect(notice(page)).toContainText("还没有清掉，窗口先没有关");
    await button(page, "再清一次").click();
    await expect.poll(() => answers(page)).toEqual([false, true]);
    expect(await commits(page)).toEqual([]);
    expect(await drafts(page)).toBe(0);
    await reopen(page);
    await expect(line(page, 3)).toHaveText(/^甲书第3段/);
  });
});

test.describe("清掉以后", () => {
  /** 清掉的那一刻，又打进去几个字。 */
  const typeOnClear = (page: Page) =>
    page.evaluate(() => {
      const session = window.app.current!;
      const real = session.leave.bind(session);
      session.leave = async () => {
        const cleared = await real();
        session.focus();
        document.execCommand("insertText", false, "刚打的");
        return cleared;
      };
    });

  /** 清掉的那一刻，编辑到乙书里打了几个字。 */
  const typeElsewhereOnClear = (page: Page) =>
    page.evaluate(() => {
      const { app, library } = window;
      const session = app.current!;
      const real = session.leave.bind(session);
      session.leave = async () => {
        const cleared = await real();
        app.open(library.books[1]!.summary, "manuscript");
        await new Promise((done) => setTimeout(done, 100));
        app.current!.focus();
        document.execCommand("insertText", false, "刚打的");
        return cleared;
      };
    });

  /** 第 3 段有不要的字，光标在第 5 段，关窗口正问着。 */
  const asked = async (page: Page) => {
    await open(page);
    await caret(page, 3);
    await away(page);
    await page.keyboard.type("一二");
    await close(page);
    await expect(button(page, "不保存，直接关")).toBeVisible({ timeout: 8000 });
    await caret(page, 5);
    await typeOnClear(page);
  };

  test("清完以前刚打的字还没有记：等它记下来才关", async ({ page }) => {
    await asked(page);
    const next = await gone(page, () => button(page, "不保存，直接关").click());
    await expect.poll(() => saved(next, 0, 5)).toMatch(/^刚打的甲书/);
    expect(await saved(next, 0, 3)).toMatch(/^甲书/);
  });

  test("清完以前刚打的字记不下来：不关，字都在", async ({ page }) => {
    await asked(page);
    await disk(page, { fail: "刚打的" });
    await page.evaluate(() => (window.library.endsOnClose = true));
    // 答应了关的话，页面当场就停住，下面一句也等不到。
    await button(page, "不保存，直接关").click();
    await expect(notice(page)).toContainText("窗口先不关了");
    expect(await answers(page)).toEqual([false]);
    await order(page, "comeBack");
    await linked(page);
    await expect.poll(() => saved(page, 0, 5)).toMatch(/^刚打的甲书/);
    expect(await saved(page, 0, 3)).toMatch(/^一二甲书/);
  });

  test("清的时候在另一本书里打的，记不下来：也不关", async ({ page }) => {
    await open(page);
    await openBook(page, "乙书");
    await caret(page, 1);
    await openBook(page, "甲书");
    await caret(page, 3);
    await away(page);
    await page.keyboard.type("一二");
    await close(page);
    await expect(button(page, "不保存，直接关")).toBeVisible({ timeout: 8000 });
    await disk(page, { fail: "刚打的" });
    await typeElsewhereOnClear(page);
    await button(page, "不保存，直接关").click();
    await expect(line(page, 1)).toContainText("刚打的");
    await expect(notice(page)).toContainText("窗口先不关了");
    expect(await answers(page)).toEqual([false]);
  });

  /** 停手以前页面就没了，也不能靠它来记。 */
  test("清的时候又打的，本机记下了：答应关的当刻没了，再开还在", async ({
    page,
  }) => {
    await asked(page);
    await page.evaluate(() => {
      // 清掉的那一刻没有停手，字还没有交给本机。
      window.library.endsOnClose = true;
    });
    const next = await gone(page, () => button(page, "不保存，直接关").click());
    await expect.poll(() => saved(next, 0, 5)).toMatch(/^刚打的甲书/);
    await expect(notice(next)).toBeHidden();
  });

  test("清的时候在另一本书里打的，本机记下了：答应关的当刻没了，再开还在", async ({
    page,
  }) => {
    await open(page);
    await openBook(page, "乙书");
    await openBook(page, "甲书");
    await caret(page, 3);
    await away(page);
    await page.keyboard.type("一二");
    await close(page);
    await expect(button(page, "不保存，直接关")).toBeVisible({ timeout: 8000 });
    await typeElsewhereOnClear(page);
    const next = await gone(page, () => button(page, "不保存，直接关").click());
    await openBook(next, "乙书");
    await expect(line(next, 0)).toContainText("刚打的");
    await expect(status(next)).toHaveText("已保存");
    expect(await saved(next, 0, 3)).toMatch(/^甲书/);
  });

  test("答应了关，窗口没关掉，又打了字：接着存，再点关闭也不丢", async ({
    page,
  }) => {
    await open(page);
    await caret(page, 3);
    await away(page);
    await page.keyboard.type("一二");
    await close(page);
    await button(page, "不保存，直接关").click();
    await expect.poll(() => answers(page), { timeout: 9000 }).toContain(true);
    await caret(page, 3);
    await page.keyboard.type("后写的");
    await expect(notice(page)).toContainText("窗口先不关了");
    await close(page);
    await expect(notice(page)).toContainText("还有文字没有保存", {
      timeout: 8000,
    });
    expect((await answers(page)).at(-1)).toBe(false);
    await order(page, "comeBack");
    await linked(page);
    await expect.poll(() => saved(page, 0, 3)).toContain("后写的");
  });
});

test.describe("等编辑选的那一处，说了不保存", () => {
  test.beforeEach(async ({ page }) => {
    await open(page);
    await caret(page, 1);
    await away(page);
    await page.keyboard.type("我的");
    await page.evaluate(() =>
      window.library.restored(0, { 1: "恢复回来的一段。" }),
    );
    await settledAs(page, "stored");
    await order(page, "comeBack");
    await linked(page);
    await expect(button(page, "用我的草稿")).toBeVisible();
    // 另有一处交不上去的字，关窗口就要问。
    await order(page, "goAway");
    await caret(page, 3);
    await page.keyboard.type("别的字");
    await close(page);
    await expect(button(page, "不保存，直接关")).toBeVisible({ timeout: 8000 });
  });

  test("关了再打开，不再问同一处", async ({ page }) => {
    const next = await gone(page, () => button(page, "不保存，直接关").click());
    await expect(status(next)).toHaveText("已保存");
    await expect(button(next, "用我的草稿")).toBeHidden();
    expect(await drafts(next)).toBe(0);
  });

  test("没清掉，又说先不关：那一处重新记下，再打开接着选", async ({ page }) => {
    await slowClear(page, 5600);
    await button(page, "不保存，直接关").click();
    await expect(notice(page)).toContainText("还没有清掉", { timeout: 9000 });
    await button(page, "先不关").click();
    // 迟到的清掉做完以后，才轮到重新记的这一份。
    await settledAs(page, "stored");
    await written(page, "我的");
    const next = await crash(page);
    await expect(button(next, "用我的草稿")).toBeVisible();
  });
});

test.describe("正在清的时候再点关闭", () => {
  const cleared = async (page: Page) => {
    const [last, left] = [(await answers(page)).at(-1), await drafts(page)];
    return { last, left };
  };
  /** 没清掉以前不答“可以关”，清掉了就答，重开以后什么也不剩。 */
  const waits = async (page: Page) => {
    await page.waitForTimeout(300);
    await close(page);
    await page.waitForTimeout(300);
    await close(page);
    await page.waitForTimeout(500);
    expect((await answers(page)).includes(true)).toBe(false);
    await expect(notice(page)).toContainText("正在清掉");
    await expect
      .poll(() => cleared(page), { timeout: 9000 })
      .toEqual({
        last: true,
        left: 0,
      });
    await reopen(page);
    await expect(status(page)).toHaveText("已保存");
  };

  test("没存的字：等同一次清完，重开不写回稿件", async ({ page }) => {
    await open(page);
    await caret(page, 3);
    await away(page);
    await page.keyboard.type("不要的字");
    await close(page);
    await expect(button(page, "不保存，直接关")).toBeVisible({
      timeout: 8000,
    });
    await slowClear(page, 3000);
    await button(page, "不保存，直接关").click();
    await waits(page);
    await expect(line(page, 3)).toHaveText(/^甲书第3段/);
    expect(await saved(page, 0, 3)).toMatch(/^甲书第3段/);
  });

  test("写到一半的批注：等同一次清完，重开不再摆出来", async ({ page }) => {
    await open(page);
    await begin(page, "不要的批注");
    await expect.poll(() => drafts(page)).toBe(1);
    await close(page);
    await slowClear(page, 3000);
    await button(page, "不要这些字，直接关").click();
    await waits(page);
    await expect(box(page)).toBeHidden();
  });

  test("又点了关闭、还在等保存，这时才说不保存", async ({ page }) => {
    await open(page);
    await caret(page, 3);
    await away(page);
    await page.keyboard.type("不要的字");
    await close(page);
    await expect(button(page, "不保存，直接关")).toBeVisible({
      timeout: 8000,
    });
    await slowClear(page, 4500);
    await close(page);
    await button(page, "不保存，直接关").click();
    // 等保存的那一次先到头，不能再问一遍，也不能就关。
    await expect
      .poll(() => answers(page), { timeout: 5000 })
      .toEqual([false, false]);
    await expect(notice(page)).toContainText("正在清掉");
    await expect.poll(() => answers(page), { timeout: 9000 }).toContain(true);
    expect(await drafts(page)).toBe(0);
  });

  /** 问出来以后，清得慢的那几秒里。 */
  const asked = async (page: Page) => {
    await close(page);
    await expect(page.getByRole("button", { name: /，直接关$/ })).toBeVisible({
      timeout: 8000,
    });
    await slowClear(page, 1500);
  };
  /** 清完就关，本机一份不剩，要的话再等一会儿也没有添回去。 */
  const nothingLeft = async (page: Page) => {
    await expect.poll(() => answers(page), { timeout: 9000 }).toContain(true);
    await page.waitForTimeout(300);
    expect(await drafts(page)).toBe(0);
  };

  test("清的途中合到了新的稿件上：不又记回本机", async ({ page }) => {
    await open(page);
    await CASES["正往别处改过的稿件上合"]!.before(page);
    await asked(page);
    await button(page, "不保存，直接关").click();
    await page.evaluate(() => window.library.release("manuscript.paragraphs"));
    await nothingLeft(page);
    expect(await saved(page, 0, 3)).toMatch(/^甲书第3段/);
  });

  test("问的时候又打了字，马上说不保存：也不要了", async ({ page }) => {
    await open(page);
    await caret(page, 3);
    await away(page);
    await page.keyboard.type("一二");
    await asked(page);
    await caret(page, 3);
    // 打完马上就点，等不到停手，也等不到先记进本机。
    const no = await button(page, "不保存，直接关").elementHandle();
    await page.keyboard.type("三四");
    await no!.evaluate((one) => (one as HTMLElement).click());
    expect(
      await page.evaluate(() => window.app.current!.editor!.hasPending),
    ).toBe(false);
    await nothingLeft(page);
  });

  test("正等着记进本机、马上要交的那一份，说了不保存就不交", async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(() => window.library.hold("manuscript.commit_edit"));
    await caret(page, 3);
    await page.keyboard.type("一二");
    await asked(page);
    await slowDisk(page, 1500);
    await caret(page, 3);
    await page.keyboard.type("三四");
    await page.evaluate(() => {
      const session = window.app.current!;
      session.editor!.flush();
      window.library.release("manuscript.commit_edit");
      const [no] = [...document.querySelectorAll("button")].filter(
        ({ textContent }) => textContent === "不保存，直接关",
      );
      setTimeout(() => no!.click(), 100);
    });
    await expect.poll(() => answers(page), { timeout: 12_000 }).toContain(true);
    expect(await saved(page, 0, 3)).toMatch(/^一二甲书/);
    expect(await commits(page)).toHaveLength(1);
  });

  test("在稿件里另选了几个字：不要的批注不又记回本机", async ({ page }) => {
    await open(page);
    await begin(page, "不要的批注");
    await expect.poll(() => drafts(page)).toBe(1);
    await asked(page);
    await button(page, "不要这些字，直接关").click();
    await pick(page, 4);
    await nothingLeft(page);
  });

  test("答了可以关，窗口却没关掉：再点还答可以关", async ({ page }) => {
    await open(page);
    await caret(page, 3);
    await away(page);
    await page.keyboard.type("不要的字");
    await asked(page);
    await button(page, "不保存，直接关").click();
    await nothingLeft(page);
    await close(page);
    await expect
      .poll(() => answers(page), { timeout: 8000 })
      .toEqual([false, true, true]);
  });

  test("清的途中服务回来了：照样清完就关，不要的字不存", async ({ page }) => {
    await open(page);
    await caret(page, 3);
    await away(page);
    await page.keyboard.type("不要的字");
    await close(page);
    await expect(button(page, "不保存，直接关")).toBeVisible({
      timeout: 8000,
    });
    await slowClear(page, 2000);
    await button(page, "不保存，直接关").click();
    await order(page, "comeBack");
    await linked(page);
    await expect(notice(page)).toContainText("正在清掉");
    await expect.poll(() => answers(page), { timeout: 9000 }).toContain(true);
    expect(await commits(page)).toEqual([]);
    expect(await drafts(page)).toBe(0);
  });
});
