import { expect, type Page, test } from "@playwright/test";
import {
  added,
  begin,
  beginReply,
  box,
  handled,
  rail,
  reply,
  away,
  button,
  caret,
  crash,
  drafts,
  editor,
  kept,
  line,
  linked,
  notice,
  open,
  openBook,
  order,
  painted,
  pick,
  reopen,
  slowDisk,
  status,
  written,
} from "./support";

// 写到一半的批注：换书、断线、页面没了、强行结束，回来都还在原处；交出去、不要了才清掉。

/** 眼前这本书的第 1 段上写一条备注。 */
async function beginNote(page: Page): Promise<void> {
  await rail(page);
  await pick(page, 1);
  await button(page, "加备注").click();
  await page.getByRole("textbox", { name: "备注内容" }).fill("乙书的");
}

const PLACE = { paragraph: "book-0-p2", start: 0, end: 2 };

test.beforeEach(async ({ page }) => {
  await open(page);
});

test("开了三本别的书再回来，字还在，加得上", async ({ page }) => {
  await begin(page);
  for (const name of ["乙书", "丙书", "丁书", "戊书"]) {
    await openBook(page, name);
  }
  expect(await kept(page)).toContain("甲书");
  await openBook(page, "甲书");
  await expect(box(page)).toHaveValue("这里要再查");
  await button(page, "记下").click();
  await expect.poll(() => added(page)).toHaveLength(1);
  const [one] = await added(page);
  expect(one).toMatchObject({ body: "这里要再查", position: PLACE });
  await expect(box(page)).toBeHidden();
  await expect.poll(() => drafts(page)).toBe(0);
});

test("在书库时服务断了又接上，回来字还在", async ({ page }) => {
  await begin(page);
  await button(page, "书库").click();
  await away(page);
  await order(page, "comeBack");
  await linked(page);
  await painted(page);
  await button(page, "甲书").click();
  await expect(box(page)).toHaveValue("这里要再查");
});

test("强行结束以后，新加的那条还在，照原来选的地方加", async ({ page }) => {
  await begin(page);
  await expect.poll(() => drafts(page)).toBe(1);
  const next = await crash(page);
  await expect(status(next)).toHaveText("已保存");
  await expect(box(next)).toHaveValue("这里要再查");
  await expect(next.getByRole("complementary")).toContainText(
    "加在第 3 段“甲书”",
  );
  await button(next, "记下").click();
  await expect.poll(() => added(next)).toHaveLength(1);
  const [one] = await added(next);
  expect(one).toMatchObject({ body: "这里要再查", position: PLACE });
  await expect.poll(() => drafts(next)).toBe(0);
});

test("回来以后原来那几个字变了，不往别处加，等编辑重新选", async ({ page }) => {
  await begin(page);
  await expect.poll(() => drafts(page)).toBe(1);
  await page.evaluate(() => window.library.elsewhere(0, 2, "别处改过的一段。"));
  const next = await crash(page);
  await expect(status(next)).toHaveText("已保存");
  await button(next, "记下").click();
  await expect(notice(next)).toContainText("重新选");
  expect(await added(next)).toEqual([]);
  await expect(box(next)).toHaveValue("这里要再查");
  await line(next, 4).click({ position: { x: 1, y: 12 } });
  await next.keyboard.press("Shift+ArrowRight");
  await painted(next);
  await button(next, "记下").click();
  await expect.poll(() => added(next)).toHaveLength(1);
  const [one] = await added(next);
  expect(one!.position).toEqual({ paragraph: "book-0-p4", start: 0, end: 1 });
});

test("强行结束以后，卡片里的回复还在那张卡片上", async ({ page }) => {
  await beginReply(page);
  await expect.poll(() => drafts(page)).toBe(1);
  const next = await crash(page);
  await expect(status(next)).toHaveText("已保存");
  await expect(reply(next)).toHaveValue("已经核过");
  await next.locator(".ai7-card form button.primary").click();
  await expect.poll(() => handled(next)).toHaveLength(1);
  expect((await handled(next))[0]).toMatchObject({
    kind: "reply",
    mark: "mark-0-1",
    body: "已经核过",
  });
  await expect.poll(() => drafts(next)).toBe(0);
});

test.describe("服务收下了，本机那份还没清掉就强行结束", () => {
  const sent = (page: Page, name: "marks.add" | "marks.change") =>
    page.evaluate(
      (name) => window.library.hold(name, { answered: true }),
      name,
    );

  test("新加的那条已经在稿件里，不再摆出来叫人加第二遍", async ({ page }) => {
    await begin(page, "第一个想法");
    // 写完以后又改选了别处，记下的是最后选的那里。
    await line(page, 4).click({ position: { x: 1, y: 12 } });
    await page.keyboard.press("Shift+ArrowRight");
    await painted(page);
    await sent(page, "marks.add");
    await button(page, "记下").click();
    await expect.poll(() => added(page)).toHaveLength(1);
    expect(await drafts(page)).toBe(1);
    const next = await crash(page);
    await expect(status(next)).toHaveText("已保存");
    await expect.poll(() => drafts(next)).toBe(0);
    await rail(next);
    await expect(next.locator(".ai7-card")).toContainText("第一个想法");
    await expect(box(next)).toBeHidden();
  });

  test("交了以后又去选别处，也认得出已经收下", async ({ page }) => {
    await begin(page, "第一个想法");
    await sent(page, "marks.add");
    await button(page, "记下").click();
    await expect.poll(() => added(page)).toHaveLength(1);
    await pick(page, 110, 1);
    const next = await crash(page);
    await expect(status(next)).toHaveText("已保存");
    await expect.poll(() => drafts(next)).toBe(0);
    await rail(next);
    await expect(box(next)).toBeHidden();
  });

  test("回复也一样", async ({ page }) => {
    await beginReply(page);
    await sent(page, "marks.change");
    await page.locator(".ai7-card form button.primary").click();
    await expect.poll(() => handled(page)).toHaveLength(1);
    expect(await drafts(page)).toBe(1);
    const next = await crash(page);
    await expect(status(next)).toHaveText("已保存");
    await expect.poll(() => drafts(next)).toBe(0);
    await rail(next);
    await expect(button(next, "回复")).toBeVisible();
    await expect(reply(next)).toBeHidden();
  });
});

test.describe("交出去的途中接着写", () => {
  const send = (page: Page) =>
    page.locator(".ai7-card form button.primary").click();
  const answered = (page: Page, name: "marks.add" | "marks.change") =>
    page.evaluate((name) => window.library.release(name), name);
  const held = (page: Page, name: "marks.add" | "marks.change") =>
    page.evaluate(
      (name) => window.library.hold(name, { answered: true }),
      name,
    );

  test("回复：答复到了，后写的还在，再交是另一条", async ({ page }) => {
    await beginReply(page, "第一句");
    await held(page, "marks.change");
    await send(page);
    await expect.poll(() => handled(page)).toHaveLength(1);
    await reply(page).fill("第一句，又补的第二句");
    await answered(page, "marks.change");
    await expect(page.locator(".ai7-marks-list")).toHaveAttribute(
      "aria-busy",
      "false",
    );
    await expect(reply(page)).toHaveValue("第一句，又补的第二句");
    await send(page);
    await expect.poll(() => handled(page)).toHaveLength(2);
    const [one, other] = await handled(page);
    expect(one).toMatchObject({ kind: "reply", body: "第一句" });
    expect(other).toMatchObject({ body: "第一句，又补的第二句" });
    expect("reply" in one! && one.reply).not.toBe(
      "reply" in other! && other.reply,
    );
    await expect(reply(page)).toBeHidden();
    await expect.poll(() => drafts(page)).toBe(0);
  });

  test("改一改再接受：办完了，后写的摆出来，不跟着卡片没了", async ({
    page,
  }) => {
    await page.evaluate(() => {
      window.library.comment(0, 1, "");
      const [one] = window.library.kept.marks["book-0"]!;
      Object.assign(one!, { kind: "suggestion", replacement: "乙书" });
    });
    await rail(page);
    await button(page, "改一改再接受").click();
    const words = page.getByRole("textbox", { name: "改后的文字" });
    await words.fill("丙书");
    await held(page, "marks.change");
    await send(page);
    await expect.poll(() => handled(page)).toHaveLength(1);
    await words.fill("丁书更好");
    await answered(page, "marks.change");
    await expect(stray(page)).toContainText("丁书更好");
    expect((await handled(page))[0]).toMatchObject({ applied: "丙书" });
  });

  test("新加的批注：答复到了，后写的还在；这时强行结束也还在", async ({
    page,
  }) => {
    await begin(page, "第一句");
    await held(page, "marks.add");
    await button(page, "记下").click();
    await expect.poll(() => added(page)).toHaveLength(1);
    await box(page).fill("第一句，又补的第二句");
    await expect.poll(() => drafts(page)).toBe(2);
    await written(page, "第一句，又补的第二句");
    const next = await crash(page);
    await expect(status(next)).toHaveText("已保存");
    await expect(box(next)).toHaveValue("第一句，又补的第二句");
    await expect.poll(() => drafts(next)).toBe(1);
    await held(next, "marks.add");
    await button(next, "记下").click();
    await expect.poll(() => added(next)).toHaveLength(1);
    await box(next).fill("再来一条");
    await answered(next, "marks.add");
    await expect(next.locator(".ai7-marks-list")).toHaveAttribute(
      "aria-busy",
      "false",
    );
    await expect(box(next)).toHaveValue("再来一条");
    await expect.poll(() => drafts(next)).toBe(1);
  });

  test("还没交成就换了别的字，强行结束：头一条也找得回来", async ({ page }) => {
    await begin(page, "头一条");
    await away(page);
    await button(page, "记下").click();
    await box(page).fill("另一条");
    await expect.poll(() => drafts(page)).toBe(2);
    await written(page, "另一条");
    const next = await crash(page);
    await expect(status(next)).toHaveText("已保存");
    await expect(box(next)).toHaveValue("另一条");
    await expect(stray(next)).toContainText("头一条");
  });

  test("断开时连点两下“记下”，再接着写：还是各记一条", async ({ page }) => {
    await begin(page, "头一条");
    await away(page);
    await button(page, "记下").click();
    await button(page, "记下").click();
    await expect(notice(page)).toContainText("还没有做完");
    await box(page).fill("另一条");
    await order(page, "comeBack");
    await expect.poll(() => added(page)).toHaveLength(1);
    await expect(page.locator(".ai7-marks-list")).toHaveAttribute(
      "aria-busy",
      "false",
    );
    await button(page, "记下").click();
    await expect.poll(() => added(page)).toHaveLength(2);
    const [one, other] = await added(page);
    expect([one!.body, other!.body]).toEqual(["头一条", "另一条"]);
    expect(one!.id).not.toBe(other!.id);
  });

  test("还没交成就关窗口：两条都说到，不说成“有 0 段”", async ({ page }) => {
    await begin(page, "头一条");
    await away(page);
    await button(page, "记下").click();
    await box(page).fill("另一条");
    await page.evaluate(() => window.library.askToClose());
    await expect(notice(page)).toContainText("一步还没有做完", {
      timeout: 8000,
    });
    await expect(notice(page)).toContainText("“另一条”、“头一条”");
    await expect(notice(page)).not.toContainText("0 段");
    await button(page, "不保存，直接关").click();
    await expect.poll(() => drafts(page)).toBe(0);
  });

  test("没交成的，头一条摆出来，后写的还在框里", async ({ page }) => {
    await begin(page, "头一条");
    await held(page, "marks.add");
    await page.evaluate(() =>
      window.library.on("marks.add", () => {
        throw window.failure({
          code: "STORAGE_FAILED",
          reason: { kind: "nothing_written" },
        });
      }),
    );
    await button(page, "记下").click();
    await box(page).fill("另一条");
    await answered(page, "marks.add");
    await expect(stray(page)).toContainText("头一条");
    await expect(box(page)).toHaveValue("另一条");
  });
});

/** 卡片找不到了的字，全文摆在这里。 */
const stray = (page: Page) => page.getByRole("region", { name: "没处放的字" });

test.describe("回复写到一半，那条批注在别处没了", () => {
  const LONG = `回复写了很长的一句，${"后面还有要紧的内容，".repeat(6)}完。`;
  const goneWith = async (page: Page, how: "done" | "removed") => {
    await beginReply(page, LONG);
    await expect.poll(() => drafts(page)).toBe(1);
    await page.evaluate((how) => window.library.settled(0, 1, how), how);
  };

  for (const how of ["done", "removed"] as const) {
    const what = how === "done" ? "办完了" : "删掉了";
    test(`${what}：全文摆出来，丢掉以后窗口关得掉、书放得掉`, async ({
      page,
    }) => {
      await goneWith(page, how);
      await expect(stray(page)).toContainText(LONG);
      await page.evaluate(() => window.library.askToClose());
      await button(page, "回去接着写").click();
      await expect(stray(page).getByRole("button").first()).toBeFocused();
      await expect(stray(page)).toBeInViewport();
      await stray(page).getByRole("button", { name: "丢掉" }).click();
      await expect(stray(page)).toBeHidden();
      await expect.poll(() => drafts(page)).toBe(0);
      for (const name of ["乙书", "丙书", "丁书", "戊书"]) {
        await openBook(page, name);
      }
      await expect.poll(() => kept(page)).not.toContain("甲书");
      await page.evaluate(() => window.library.askToClose());
      await expect
        .poll(() => page.evaluate(() => window.library.closeAnswers))
        .toEqual([false, true]);
    });
  }

  test("强行结束以后也还摆着，复制得走", async ({ page }) => {
    await goneWith(page, "removed");
    const next = await crash(page);
    await expect(status(next)).toHaveText("已保存");
    await expect(stray(next)).toContainText(LONG);
    await next.evaluate(() =>
      document.addEventListener("copy", () => {
        (window as { copied?: string }).copied = getSelection()!.toString();
      }),
    );
    await stray(next).getByRole("button", { name: "复制" }).click();
    await expect(stray(next)).toContainText("已复制");
    expect(
      await next.evaluate(() => (window as { copied?: string }).copied),
    ).toBe(LONG);
  });

  test("点开了没写字的不留着，书照样放得掉", async ({ page }) => {
    await beginReply(page, "");
    await page.evaluate(() => window.library.settled(0, 1, "removed"));
    await expect(reply(page)).toBeHidden();
    await expect(stray(page)).toBeHidden();
    for (const name of ["乙书", "丙书", "丁书", "戊书"]) {
      await openBook(page, name);
    }
    await expect.poll(() => kept(page)).not.toContain("甲书");
  });

  test("卡片只是滚远了、筛掉了的，不算没了；回去还在那张卡片上", async ({
    page,
  }) => {
    await beginReply(page);
    await page.getByRole("combobox", { name: "类别" }).selectOption("note");
    await expect(reply(page)).toBeHidden();
    await expect(stray(page)).toBeHidden();
    await line(page, 110).scrollIntoViewIfNeeded();
    await painted(page);
    await expect(stray(page)).toBeHidden();
    await page.evaluate(() => window.library.askToClose());
    await button(page, "回去接着写").click();
    await expect(reply(page)).toBeFocused();
    await expect(reply(page)).toHaveValue("已经核过");
    await expect(reply(page)).toBeInViewport();
  });
});

test("书删掉以后，写到一半的批注也清掉，找回来不再摆出来", async ({ page }) => {
  await beginReply(page);
  await begin(page);
  await expect.poll(() => drafts(page)).toBe(2);
  await openBook(page, "乙书");
  await beginNote(page);
  await expect.poll(() => drafts(page)).toBe(3);
  await button(page, "书库").click();
  const shelve = (shelf: "removed" | "active") =>
    page.evaluate(async (shelf) => {
      const book = window.library.books[0]!.summary.id;
      window.app.release(book);
      const params = { base: 1 as never, book, shelf } as never;
      const op = { name: "library.shelve_book" as const, params };
      await window.app.client.write(op, crypto.randomUUID() as never);
    }, shelf);
  await shelve("removed");
  // 别的书的不动。
  await expect.poll(() => drafts(page)).toBe(1);
  await shelve("active");
  await openBook(page, "甲书");
  await rail(page);
  await expect(box(page)).toBeHidden();
  await expect(reply(page)).toBeHidden();
});

test("取消了、删空了，就不留着", async ({ page }) => {
  await begin(page);
  await expect.poll(() => drafts(page)).toBe(1);
  await button(page, "取消").click();
  await expect.poll(() => drafts(page)).toBe(0);
  await beginReply(page);
  await expect.poll(() => drafts(page)).toBe(1);
  await reply(page).fill("");
  await expect.poll(() => drafts(page)).toBe(0);
  await reopen(page);
  await expect(status(page)).toHaveText("已保存");
  await rail(page);
  await expect(box(page)).toBeHidden();
  await expect(reply(page)).toBeHidden();
});

test("写着批注，换成加备注，写的字还在", async ({ page }) => {
  await begin(page);
  await button(page, "加备注").click();
  await expect(page.getByRole("textbox", { name: "备注内容" })).toHaveValue(
    "这里要再查",
  );
});

test.describe("关窗口", () => {
  const close = (page: Page) =>
    page.evaluate(() => window.library.askToClose());
  const answers = (page: Page) =>
    page.evaluate(() => window.library.closeAnswers);

  test("新加的、卡片里的都提一声；先关的话，下次还在", async ({ page }) => {
    await begin(page);
    await beginReply(page);
    await expect.poll(() => drafts(page)).toBe(2);
    await close(page);
    await expect(notice(page)).toContainText("2 处写到一半");
    await expect(notice(page)).toContainText("这里要再查");
    await expect(notice(page)).toContainText("这台电脑上记着");
    expect(await answers(page)).toEqual([false]);
    await button(page, "先关，下次接着写").click();
    await expect.poll(() => answers(page)).toEqual([false, true]);
    await reopen(page);
    await expect(status(page)).toHaveText("已保存");
    await expect(box(page)).toHaveValue("这里要再查");
    await expect(reply(page)).toHaveValue("已经核过");
  });

  test("说了不要，下次就没有了", async ({ page }) => {
    await begin(page);
    await beginReply(page);
    await expect.poll(() => drafts(page)).toBe(2);
    await close(page);
    await button(page, "不要这些字，直接关").click();
    await expect.poll(() => answers(page)).toEqual([false, true]);
    expect(await drafts(page)).toBe(0);
  });

  test("“回去接着写”回到新加的那条", async ({ page }) => {
    await begin(page);
    await button(page, "设置").click();
    await close(page);
    await button(page, "回去接着写").click();
    await expect(box(page)).toHaveValue("这里要再查");
    await expect(box(page)).toBeFocused();
  });

  test("“回去接着写”回到卡片：接着打的字进框里，不进稿件", async ({ page }) => {
    await beginReply(page);
    await line(page, 3).click();
    const before = await editor(page).textContent();
    await close(page);
    await button(page, "回去接着写").click();
    await expect(reply(page)).toBeFocused();
    await page.keyboard.type("，没有错");
    await expect(reply(page)).toHaveValue("已经核过，没有错");
    expect(await editor(page).textContent()).toBe(before);
  });

  test("稿件也没存上：说清楚哪一种关法字还在，做的和说的一样", async ({
    page,
  }) => {
    for (const again of [false, true]) {
      if (again) await reopen(page);
      await expect(status(page)).toHaveText("已保存");
      await begin(page);
      await caret(page, 3);
      await away(page);
      await page.keyboard.type("没存");
      await close(page);
      await expect(notice(page)).toContainText("另存后关闭的，下次打开还在", {
        timeout: 8000,
      });
      await expect(notice(page)).toContainText("不保存直接关，就一起不要了");
      const how = again ? "不保存，直接关" : "另存后关闭";
      await button(page, how).click();
      await expect.poll(() => answers(page)).toEqual([false, true]);
      expect(await drafts(page)).toBe(again ? 0 : 2);
    }
  });

  test("不要这些字：本机很慢，也等清掉了才关", async ({ page }) => {
    await begin(page, "");
    await slowDisk(page, 2500);
    await box(page).pressSequentially("一二三四五六七八九十", { delay: 30 });
    await close(page);
    await button(page, "不要这些字，直接关").click();
    await expect
      .poll(() => answers(page), { timeout: 9000 })
      .toEqual([false, true]);
    expect(await drafts(page)).toBe(0);
    await reopen(page);
    await expect(status(page)).toHaveText("已保存");
    await rail(page);
    await expect(box(page)).toBeHidden();
  });

  test("不要这些字：本机清不掉，照实说，由编辑定", async ({ page }) => {
    await begin(page);
    await expect.poll(() => drafts(page)).toBe(1);
    await page.evaluate(() => {
      const real = IDBObjectStore.prototype.delete;
      IDBObjectStore.prototype.delete = () => {
        IDBObjectStore.prototype.delete = real;
        throw new Error("清不掉");
      };
    });
    await close(page);
    await button(page, "不要这些字，直接关").click();
    await expect(notice(page)).toContainText("还没有清掉，窗口先没有关");
    expect(await answers(page)).toEqual([false]);
    await button(page, "再清一次").click();
    await expect.poll(() => answers(page)).toEqual([false, true]);
    expect(await drafts(page)).toBe(0);
  });

  test("本机记不下来的，说清楚关了就没了", async ({ page }) => {
    await page.addInitScript(() => {
      IDBFactory.prototype.open = () => {
        throw new Error("存不了");
      };
    });
    await reopen(page);
    await button(page, "先不管").click();
    await begin(page);
    await close(page);
    await expect(notice(page)).toContainText("关了这些字就没了");
    await expect(button(page, "先关，下次接着写")).toBeHidden();
  });
});
