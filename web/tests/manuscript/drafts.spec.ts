import { expect, type Page, test } from "@playwright/test";
import {
  button,
  caret,
  commits,
  compose,
  drafts,
  line,
  notice,
  open,
  reads,
  same,
  status,
} from "./support";

// 窗口没了又打开：本机留下的草稿一条一条处理，字不丢，也不写两遍，不写错地方。

/** 窗口没了，再打开。服务那边的还在。 */
async function reopen(page: Page, before?: string): Promise<void> {
  if (before) await page.addInitScript(before);
  await page.reload();
}

const elsewhere = (page: Page, nth: number, text: string) =>
  page.evaluate(
    ([nth, text]) => {
      const { id } = window.service.kept.all[nth]!;
      const start = 0;
      window.service.elsewhere([
        {
          kind: "text",
          paragraph: id,
          start,
          end: start,
          text,
          before_anchors: false,
        },
      ]);
    },
    [nth, text] as const,
  );

/** 和 `same` 一样，只是还有几处等编辑选：不能说成“已保存”。 */
async function sameWhileAsking(page: Page): Promise<string[]> {
  await expect(status(page)).toHaveText("有几处要你选，选好才算存好");
  await expect
    .poll(() => page.evaluate(() => window.app.current!.unsaved))
    .toBe(false);
  const { shown, saved } = await page.evaluate(() => ({
    shown: window.app.current!.editor!.paragraphs(),
    saved: window.service.kept.all,
  }));
  expect(shown).toEqual(saved);
  return saved.map(({ text }) => text);
}

const hold = (page: Page, answered = false) =>
  page.evaluate(
    (answered) => window.service.hold("manuscript.commit_edit", { answered }),
    answered,
  );

test.beforeEach(async ({ page }) => {
  await open(page);
});

test("没有草稿时，打开不多问服务一句", async ({ page }) => {
  // 标记是稿件摆出来以后才读的，比“已保存”晚一点。
  await expect
    .poll(() => reads(page))
    .toEqual([
      "system.status",
      "library.books",
      // 正文、脚注、尾注各一页。
      "manuscript.paragraphs",
      "manuscript.paragraphs",
      "manuscript.paragraphs",
      // 标记的计数，和眼前这几段的标记。
      "marks.counts",
      "marks.page",
    ]);
});

test("还没交出去窗口就没了，字找得回来", async ({ page }) => {
  await hold(page);
  await caret(page, 1, "end");
  await page.keyboard.type("刚打的");
  await expect.poll(() => drafts(page)).toHaveLength(1);
  await reopen(page);
  await expect(line(page, 1)).toHaveText("院子里的桂花开了一半。刚打的");
  expect((await same(page))[1]).toBe("院子里的桂花开了一半。刚打的");
  await expect.poll(() => drafts(page)).toEqual([]);
});

test("服务收过、回执丢了的，用原来的写号认出来，不写第二遍", async ({
  page,
}) => {
  await hold(page, true);
  await caret(page, 1, "end");
  await page.keyboard.type("只此一次");
  await expect(status(page)).toHaveText("正在保存…");
  await expect.poll(() => commits(page)).toHaveLength(1);
  const [first] = await commits(page);
  // 收过以后别处又改了同一段，也认得出。
  await elsewhere(page, 1, "别处");
  await reopen(page);
  await expect(line(page, 1)).toHaveText("别处院子里的桂花开了一半。只此一次");
  expect((await same(page))[1]).toBe("别处院子里的桂花开了一半。只此一次");
  const again = await commits(page);
  expect(again).toEqual([first]);
  await expect(notice(page)).toBeHidden();
  await expect.poll(() => drafts(page)).toEqual([]);
});

test("没收过、稿件没变的，几份按先后用原来的写号补交", async ({ page }) => {
  await hold(page);
  await caret(page, 1, "end");
  await page.keyboard.type("一");
  await expect.poll(() => commits(page)).toHaveLength(1);
  const [first] = await commits(page);
  await page.keyboard.press("Enter");
  await page.keyboard.type("二");
  await caret(page, 0, "end");
  await page.keyboard.type("三");
  await expect.poll(() => drafts(page)).toHaveLength(4);
  const kept = (await drafts(page)).sort((one, other) => one.at - other.at);
  expect(kept[0]!.write_id).toBe(first!.id);

  await reopen(page);
  await expect(line(page, 0)).toHaveText("头一章三");
  const texts = await same(page);
  expect(texts.slice(0, 3)).toEqual([
    "头一章三",
    "院子里的桂花开了一半。一",
    "二",
  ]);
  const sent = await commits(page);
  expect(sent.map(({ id }) => id)).toEqual(kept.map((one) => one.write_id));
  await expect.poll(() => drafts(page)).toEqual([]);
});

test("别处改了别的段，自己合上", async ({ page }) => {
  await hold(page);
  await caret(page, 1, "end");
  await page.keyboard.type("我的");
  await expect.poll(() => drafts(page)).toHaveLength(1);
  await elsewhere(page, 2, "别处");
  await reopen(page);
  await expect(line(page, 1)).toHaveText("院子里的桂花开了一半。我的");
  const texts = await same(page);
  expect(texts[1]).toBe("院子里的桂花开了一半。我的");
  expect(texts[2]).toBe("别处他把信又看了一遍。");
  await expect(notice(page)).toBeHidden();
  await expect.poll(() => drafts(page)).toEqual([]);
});

test("头一份过期了，后一份版本碰巧对得上也不直接交", async ({ page }) => {
  await hold(page);
  await caret(page, 1, "start");
  await page.keyboard.type("开头");
  await expect.poll(() => commits(page)).toHaveLength(1);
  // 后一份的位置算上了前一份打的字。
  await caret(page, 1, "end");
  await page.keyboard.type("末尾");
  await expect.poll(() => drafts(page)).toHaveLength(2);
  await elsewhere(page, 2, "别处");
  await reopen(page);
  await expect(line(page, 1)).toHaveText("开头院子里的桂花开了一半。末尾");
  const texts = await same(page);
  expect(texts[1]).toBe("开头院子里的桂花开了一半。末尾");
  expect(texts[2]).toBe("别处他把信又看了一遍。");
  await expect.poll(() => drafts(page)).toEqual([]);
});

test.describe("同一段两边都改了", () => {
  const conflict = async (page: Page) => {
    await hold(page);
    for (const nth of [1, 2, 3]) {
      await caret(page, nth, "end");
      await page.keyboard.type(`我的${nth}`);
    }
    await expect.poll(() => drafts(page)).toHaveLength(3);
    await elsewhere(page, 1, "别处");
    await elsewhere(page, 2, "别处");
    await reopen(page);
  };
  const both = (page: Page) => notice(page).locator("dd");

  test("一处一处问，选了哪份就是哪份", async ({ page }) => {
    await conflict(page);
    await expect(notice(page)).toContainText("一共 2 处，这是第 1 处");
    await expect(both(page)).toHaveText([
      "别处院子里的桂花开了一半。",
      "院子里的桂花开了一半。我的1",
    ]);
    // 问的时候稿件是已保存的，没有替编辑选；合得了的那一段已经合好。
    await expect(line(page, 1)).toHaveText("别处院子里的桂花开了一半。");
    await expect(line(page, 3)).toHaveText("明天还来吗？我的3");
    await button(page, "用我的草稿").click();
    await expect(notice(page)).toContainText("这是第 2 处");
    await button(page, "用已保存的").click();
    await expect(notice(page)).toBeHidden();
    const texts = await same(page);
    expect(texts.slice(1, 4)).toEqual([
      "院子里的桂花开了一半。我的1",
      "别处他把信又看了一遍。",
      "明天还来吗？我的3",
    ]);
    await expect.poll(() => drafts(page)).toEqual([]);
  });

  test("问到一半窗口又没了，没选的再问，选过的不再做", async ({ page }) => {
    await conflict(page);
    await button(page, "用我的草稿").click();
    await expect(notice(page)).toContainText("这是第 2 处");
    await sameWhileAsking(page);
    await reopen(page);
    await expect(both(page)).toHaveText([
      "别处他把信又看了一遍。",
      "他把信又看了一遍。我的2",
    ]);
    const texts = await sameWhileAsking(page);
    expect(texts.slice(1, 4)).toEqual([
      "院子里的桂花开了一半。我的1",
      "别处他把信又看了一遍。",
      "明天还来吗？我的3",
    ]);
    await button(page, "用我的草稿").click();
    await expect(notice(page)).toBeHidden();
    expect((await same(page))[2]).toBe("他把信又看了一遍。我的2");
    await expect.poll(() => drafts(page)).toEqual([]);
  });

  test("问着的时候照样能改别处，字都存下", async ({ page }) => {
    await conflict(page);
    await caret(page, 0, "end");
    await page.keyboard.type("，新打的");
    await page.waitForTimeout(700);
    expect((await sameWhileAsking(page))[0]).toBe("头一章，新打的");
    await expect(notice(page)).toContainText("这是第 1 处");
  });
});

test("拆开的段在别处改过，两份都给编辑看", async ({ page }) => {
  await hold(page);
  await caret(page, 2, "start");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await expect.poll(() => drafts(page)).toHaveLength(1);
  await elsewhere(page, 2, "别处");
  await reopen(page);
  await expect(notice(page).locator("dd")).toHaveText([
    "别处他把信又看了一遍。",
    /^他\s+把信又看了一遍。$/,
  ]);
  await button(page, "把草稿也留下").click();
  await expect(notice(page)).toBeHidden();
  expect((await same(page)).slice(2, 6)).toEqual([
    "别处他把信又看了一遍。",
    "他",
    "把信又看了一遍。",
    "明天还来吗？",
  ]);
});

/** 同一段两边都改了，正打着字撞上。 */
async function clash(page: Page): Promise<void> {
  await caret(page, 1, "end");
  await page.keyboard.type("我的");
  await elsewhere(page, 1, "别处");
  await expect(status(page)).toHaveText("没有存进去，草稿还在");
}

test("丢掉草稿，只丢点的时候有的，重读途中又打的都在", async ({ page }) => {
  await clash(page);
  await page.evaluate(() => window.service.hold("manuscript.paragraphs"));
  await button(page, "丢掉草稿，用已保存的").click();
  await caret(page, 2, "end");
  await page.keyboard.type("后来打的");
  await caret(page, 1, "end");
  await page.keyboard.type("也是");
  await page.waitForTimeout(500);
  await page.evaluate(() => window.service.release("manuscript.paragraphs"));
  await expect(line(page, 1)).toHaveText("别处院子里的桂花开了一半。也是");
  await expect(notice(page)).toBeHidden();
  expect((await same(page)).slice(1, 3)).toEqual([
    "别处院子里的桂花开了一半。也是",
    "他把信又看了一遍。后来打的",
  ]);
  await expect.poll(() => drafts(page)).toEqual([]);
});

test("丢掉草稿时读断了，接上再丢，还是只丢那几份", async ({ page }) => {
  await clash(page);
  await page.evaluate(() => window.service.hold("manuscript.paragraphs"));
  await button(page, "丢掉草稿，用已保存的").click();
  await caret(page, 2, "end");
  await page.keyboard.type("后来打的");
  await page.evaluate(() => {
    window.service.disconnect();
    window.service.release("manuscript.paragraphs");
  });
  await expect(status(page)).toHaveText("没有存进去，草稿还在");
  expect(await line(page, 2).textContent()).toBe("他把信又看了一遍。后来打的");
  await button(page, "一处一处选").click();
  await button(page, "用已保存的").click();
  expect((await same(page)).slice(1, 3)).toEqual([
    "别处院子里的桂花开了一半。",
    "他把信又看了一遍。后来打的",
  ]);
});

test("点了一处一处选，读的途中开始组字，不打断", async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  for (const name of ["一处一处选", "丢掉草稿，用已保存的"]) {
    await clash(page);
    await page.evaluate(() => window.service.hold("manuscript.paragraphs"));
    await button(page, name).click();
    await caret(page, 2, "end");
    const before = (await line(page, 2).textContent())!;
    await compose(cdp, "qiu");
    await page.evaluate(() => window.service.release("manuscript.paragraphs"));
    await page.waitForTimeout(300);
    await expect(line(page, 2)).toHaveText(`${before}qiu`);
    await compose(cdp, "qiuye");
    await expect(line(page, 2)).toHaveText(`${before}qiuye`);
    await cdp.send("Input.insertText", { text: "秋夜" });
    if (name === "一处一处选") {
      await button(page, "用已保存的").click();
    }
    await expect(notice(page)).toBeHidden();
    const texts = await same(page);
    expect(texts[1]).toMatch(/^(别处)+院子里的桂花开了一半。$/);
    expect(texts[2]).toBe(`${before}秋夜`);
  }
});

test.describe("本机的草稿库出毛病", () => {
  /** 打了字、没交上去，窗口就没了。 */
  const lost = async (page: Page) => {
    await hold(page);
    await caret(page, 1, "end");
    await page.keyboard.type("上次的");
    await expect.poll(() => drafts(page)).toHaveLength(1);
  };
  const text = "院子里的桂花开了一半。上次的";

  test("打开得慢就多等，不当成没有", async ({ page }) => {
    await lost(page);
    await page.addInitScript(() => {
      const { open } = IDBFactory.prototype;
      IDBFactory.prototype.open = function (...asked) {
        const slow = {} as IDBOpenDBRequest;
        setTimeout(() => {
          const real = open.apply(this, asked);
          for (const name of ["onsuccess", "onerror"] as const) {
            real[name] = (event) => {
              Object.defineProperty(slow, "result", { value: real.result });
              slow[name]!(event as never);
            };
          }
        }, 1500);
        return slow;
      };
    });
    await reopen(page);
    await expect(status(page)).toHaveText("正在找上次没存的字…");
    await expect(line(page, 1)).toHaveText(text);
    expect((await same(page))[1]).toBe(text);
  });

  test("读不出就明说，再试读到了，途中打的也都在", async ({ page }) => {
    await lost(page);
    await reopen(
      page,
      `const { getAll } = IDBObjectStore.prototype;
       window.mended = false;
       IDBObjectStore.prototype.getAll = function () {
         if (!window.mended) throw new Error("读不出");
         return getAll.apply(this);
       };`,
    );
    await expect(notice(page)).toContainText("上次可能有没存的字");
    await expect(line(page, 1)).toHaveText("院子里的桂花开了一半。");
    await button(page, "再试一次").click();
    await expect(notice(page)).toContainText("上次可能有没存的字");

    await caret(page, 2, "end");
    await page.keyboard.type("这次的");
    await page.evaluate(() => Object.assign(window, { mended: true }));
    await button(page, "再试一次").click();
    await expect(line(page, 1)).toHaveText(text);
    await expect(notice(page)).toBeHidden();
    expect((await same(page)).slice(1, 3)).toEqual([
      text,
      "他把信又看了一遍。这次的",
    ]);
    await expect.poll(() => drafts(page)).toEqual([]);
  });

  test("没管它、同一段又打了别的，读出来以后两份都给编辑看", async ({
    page,
  }) => {
    await lost(page);
    await reopen(
      page,
      `const { getAll } = IDBObjectStore.prototype;
       IDBObjectStore.prototype.getAll = function () {
         if (!window.mended) throw new Error("读不出");
         return getAll.apply(this);
       };`,
    );
    await expect(notice(page)).toContainText("上次可能有没存的字");
    await caret(page, 1, "start");
    await page.keyboard.type("重打");
    await expect(status(page)).toHaveText("已保存");
    await page.evaluate(() => Object.assign(window, { mended: true }));
    await button(page, "再试一次").click();
    await expect(notice(page).locator("dd")).toHaveText([
      "重打院子里的桂花开了一半。",
      text,
    ]);
    await button(page, "用我的草稿").click();
    expect((await same(page))[1]).toBe(text);
    await expect.poll(() => drafts(page)).toEqual([]);
  });

  test("存不下，又正问着留哪一份：关窗口先拦住，另存的也有我的那份", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      IDBFactory.prototype.open = () => {
        throw new Error("存不了");
      };
    });
    await page.reload();
    await button(page, "先不管").click();
    await clash(page);
    await button(page, "一处一处选").click();
    await expect(notice(page)).toContainText("选一下留哪一份");
    const asked = () =>
      page.evaluate(() => {
        window.service.askToClose();
        return new Promise((resolve) =>
          setTimeout(() => resolve(window.service.closeAnswers), 1500),
        );
      });
    expect(await asked()).toEqual([false]);
    await button(page, "把文字另存成文件").click();
    const copy = await page.evaluate(() => window.service.copies[0]);
    expect(copy).toContain("别处院子里的桂花开了一半。\n");
    expect(copy).toContain("院子里的桂花开了一半。我的\n");
    await button(page, "先不关").click();
    await button(page, "用我的草稿").click();
    expect((await same(page))[1]).toBe("院子里的桂花开了一半。我的");
    expect(await asked()).toEqual([false, true]);
  });
});

test("版本碰巧一样、字不一样的库，不直接交", async ({ page }) => {
  await hold(page);
  await caret(page, 1, "end");
  await page.keyboard.type("我的");
  await expect.poll(() => drafts(page)).toHaveLength(1);
  // 从备份恢复过：版本号没变，那一段的字变了。
  await page.evaluate(() => {
    const { kept } = window.service;
    kept.all = kept.all.map((one, nth) =>
      nth === 1 ? { ...one, text: "恢复回来的。" } : one,
    );
    sessionStorage.setItem("service", JSON.stringify(kept));
  });
  await reopen(page);
  await expect(notice(page).locator("dd")).toHaveText([
    "恢复回来的。",
    "院子里的桂花开了一半。我的",
  ]);
  expect((await sameWhileAsking(page))[1]).toBe("恢复回来的。");
});

test("以后的版本留下的草稿，不认识就不动它", async ({ page }) => {
  await hold(page);
  await caret(page, 1, "end");
  await page.keyboard.type("我的");
  await expect.poll(() => drafts(page)).toHaveLength(1);
  await page.waitForTimeout(500);
  const changed = await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const asked = indexedDB.open("ai7-drafts", 1);
        asked.onsuccess = () => {
          const transaction = asked.result.transaction("drafts", "readwrite");
          const store = transaction.objectStore("drafts");
          const all = store.getAll();
          all.onsuccess = () =>
            all.result.forEach((one) => store.put({ ...one, format: 9 }));
          transaction.oncomplete = () => resolve();
        };
      }),
  );
  expect(changed).toBeUndefined();
  await reopen(page);
  await expect(line(page, 1)).toHaveText("院子里的桂花开了一半。");
  await same(page);
  expect((await drafts(page)).map(({ format }) => format)).toEqual([9]);
});

test("本机存不了草稿，照样交给服务", async ({ page }) => {
  await page.addInitScript(() => {
    IDBFactory.prototype.open = () => {
      throw new Error("存不了");
    };
  });
  await page.reload();
  // 说不准上次有没有，要让编辑知道。
  await expect(notice(page)).toContainText("上次可能有没存的字");
  await button(page, "先不管").click();
  await expect(notice(page)).toBeHidden();
  await expect(status(page)).toHaveText("已保存");
  await caret(page, 1, "end");
  await page.keyboard.type("照样");
  await expect.poll(() => commits(page)).toHaveLength(1);
  expect((await same(page))[1]).toBe("院子里的桂花开了一半。照样");
});

test("编辑说了不保存，下次打开不再提", async ({ page }) => {
  await hold(page);
  await caret(page, 1, "end");
  await page.keyboard.type("不要的");
  await expect(status(page)).toHaveText("正在保存…");
  await page.evaluate(() => window.service.askToClose());
  await button(page, "不保存，直接关").click();
  await expect
    .poll(() => page.evaluate(() => window.service.closeAnswers))
    .toEqual([false, true]);
  await reopen(page);
  await expect(line(page, 1)).toHaveText("院子里的桂花开了一半。");
  expect(await drafts(page)).toEqual([]);
});
