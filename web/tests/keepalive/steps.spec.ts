import { expect, type Page, test } from "@playwright/test";
import {
  away,
  begin,
  box,
  button,
  caret,
  crash,
  disk,
  gone,
  line,
  notice,
  open,
  order,
  puts,
  rail,
  slowClear,
  status,
  written,
} from "./support";

// 点了、排着队还没有做的改稿，本机不记，窗口一关就不做了。编辑决定关窗以后又点的，他没有说不要；
// 决定以前就点了的，关以前要说清是哪一步。

const SAID = "最后打的几个字可能没有记下来";
const close = (page: Page) => page.evaluate(() => window.library.askToClose());
const answered = (page: Page, all: boolean[]) =>
  expect
    .poll(() => page.evaluate(() => window.library.closeAnswers), {
      timeout: 9000,
    })
    .toEqual(all);
const queued = (page: Page) =>
  expect.poll(() => page.evaluate(() => window.app.current!.unsaved), {
    timeout: 9000,
  });

interface Way {
  /** 问话里怎么叫它。 */
  name: string;
  /** 服务还在的时候先弄好的。 */
  before?(page: Page): Promise<void>;
  act(page: Page): Promise<void>;
  /** 服务收下的是哪一种。 */
  op: string;
  /** 没做成就没了，下次说不说。批注写的字本机另记着，不说。 */
  said: boolean;
}

const WAYS: Record<string, Way> = {
  全部替换: {
    name: "全部替换",
    before: async (page) => {
      await button(page, "查找替换").click();
      await page.getByLabel("查找内容").fill("甲书第3段");
      await expect(button(page, "全部替换")).toBeEnabled();
    },
    act: async (page) => {
      await page.getByLabel("替换成").fill("换成的");
      await button(page, "全部替换").click();
      await button(page, "换掉这 1 处").click();
    },
    op: "manuscript.replace_all",
    said: true,
  },
  撤销: {
    name: "撤销",
    act: (page) => button(page, "撤销").click(),
    op: "manuscript.undo",
    said: true,
  },
  重做: {
    name: "重做",
    act: (page) => button(page, "重做").click(),
    op: "manuscript.undo",
    said: true,
  },
  采纳建议: {
    name: "接受建议",
    before: async (page) => {
      await page.evaluate(() => window.library.suggest(0, 1, "改成这样"));
      await rail(page);
      await expect(button(page, "接受").first()).toBeVisible();
    },
    act: (page) => button(page, "接受").first().click(),
    op: "marks.change",
    said: true,
  },
  记下批注: {
    name: "记下批注",
    before: async (page) => {
      await begin(page, "写好的批注");
      await written(page, "写好的批注");
    },
    act: (page) => button(page, "记下").click(),
    op: "marks.add",
    said: false,
  },
};

const undone = ({ name }: Way) => `“${name}”那一步还没有做完`;
const drop = (page: Page) =>
  page.getByRole("button", { name: /^(不保存|不要这些字)，直接关$/ }).click();

for (const [what, way] of Object.entries(WAYS)) {
  test.describe(`${what}，决定关窗以后才点的`, () => {
    /** 服务停着，第 5 段有没存的字，正问着关不关。 */
    const asking = async (page: Page, how: "stop" | "goAway") => {
      await open(page);
      await way.before?.(page);
      await caret(page, 5);
      if (how === "stop") {
        await order(page, "stop");
        await expect(status(page)).toHaveText("后台服务已停下");
      } else await away(page);
      await page.keyboard.insertText("另一段的字");
      await written(page, "另一段的字");
      await close(page);
      await expect(notice(page)).toContainText("窗口先没有关", {
        timeout: 8000,
      });
    };

    test("说了不保存，正在清：不关，说清哪一步；再说不要就关", async ({
      page,
    }) => {
      await asking(page, "stop");
      await slowClear(page, 2500);
      await drop(page);
      await expect(notice(page)).toContainText("正在清掉");
      await way.act(page);
      await page.waitForTimeout(3000);
      await answered(page, [false]);
      await expect(notice(page)).toContainText(undone(way), { timeout: 9000 });
      // 混着正文时两样都说，字也都还在。
      await expect(notice(page)).toContainText("有 1 段还没保存");
      await expect(line(page, 5)).toContainText("另一段的字");
      const next = await gone(page, () => drop(page));
      await expect(line(next, 5)).not.toContainText("另一段的字");
      await expect(status(next)).toHaveText("已保存");
      await expect(next.getByText(SAID)).toBeHidden();
    });

    test("说了不保存，正在清：留住以后服务接上，做完了就能关", async ({
      page,
    }) => {
      await asking(page, "goAway");
      await slowClear(page, 2500);
      await drop(page);
      await expect(notice(page)).toContainText("正在清掉");
      await way.act(page);
      await expect(notice(page)).toContainText(undone(way), { timeout: 9000 });
      await order(page, "comeBack");
      await queued(page).toBe(false);
      await expect(status(page)).toHaveText(/已保存|全部换好/);
      // 批注没有等到做成的，还问着批注；别的都办完了。
      await expect(notice(page)).not.toContainText("那一步还没有做完");
      await answered(page, [false]);
      await page
        .getByRole("button", { name: /^(关闭窗口|先关，下次接着写)$/ })
        .click();
      await answered(page, [false, true]);
    });

    test("另存后关闭，正等批注记下来：不关，说清哪一步；再点就关", async ({
      page,
    }) => {
      await open(page);
      await way.before?.(page);
      if (what !== "记下批注") await begin(page, "写好的批注");
      await written(page, "写好的批注");
      await order(page, "stop");
      await caret(page, 5);
      await page.keyboard.insertText("另一段的字");
      await written(page, "另一段的字");
      await close(page);
      await expect(button(page, "另存后关闭")).toBeVisible();
      await disk(page, { held: true });
      await box(page).fill("写好的批注，又写了");
      await expect.poll(() => puts(page)).toBeGreaterThan(0);
      await button(page, "另存后关闭").click();
      await expect
        .poll(() => page.evaluate(() => window.library.saved.length))
        .toBe(1);
      await way.act(page);
      await disk(page, {});
      // 等批注最多等 1.5 秒，过了还没有关才算数。
      await page.waitForTimeout(1800);
      await answered(page, [false]);
      await expect(notice(page)).toContainText(undone(way));
      await expect(notice(page)).toContainText("窗口先没有关");
      await button(page, "另存后关闭").click();
      await answered(page, [false, true]);
    });
  });

  test.describe(`${what}，正在做，还没有回音`, () => {
    test.beforeEach(async ({ page }) => {
      await open(page);
      await way.before?.(page);
      await caret(page, 5);
      await page.evaluate((op) => window.library.hold(op as never), way.op);
      await way.act(page);
      await queued(page).toBe(true);
      await close(page);
    });
    const release = (page: Page) =>
      page.evaluate((op) => window.library.release(op as never), way.op);

    test("点关闭：做完了直接关", async ({ page }) => {
      await page.waitForTimeout(500);
      await answered(page, []);
      await release(page);
      await answered(page, [true]);
    });

    test("点关闭：等久了就问，说清哪一步；做完了再点就关", async ({ page }) => {
      await expect(notice(page)).toContainText(undone(way), { timeout: 8000 });
      await answered(page, [false]);
      await release(page);
      await expect(notice(page)).toContainText("都存好了");
      await button(page, "关闭窗口").click();
      await answered(page, [false, true]);
    });
  });

  test.describe(`${what}，只排着这一步`, () => {
    test.beforeEach(async ({ page }) => {
      await open(page);
      await way.before?.(page);
      await caret(page, 5);
      await away(page);
      await way.act(page);
      await queued(page).toBe(true);
    });
    const ask = async (page: Page) => {
      await close(page);
      await expect(notice(page)).toContainText("窗口先没有关", {
        timeout: 8000,
      });
    };
    /** 再打开以后说没说。批注写的字还在框里。 */
    const after = async (next: Page, said: boolean) => {
      await expect(status(next)).toHaveText("已保存");
      if (said) await expect(notice(next)).toContainText(SAID);
      else {
        await next.waitForTimeout(300);
        await expect(next.getByText(SAID)).toBeHidden();
      }
      if (what === "记下批注") {
        await expect(box(next)).toHaveValue("写好的批注");
      }
    };

    test("点关闭：说清是哪一步", async ({ page }) => {
      await ask(page);
      await expect(notice(page)).toContainText(
        `《甲书》刚才点的${undone(way)}，关了窗口就不做了`,
      );
    });

    test("突然被杀", async ({ page }) => {
      await after(await crash(page), way.said);
    });

    test("点关闭，说先不关，这时被杀", async ({ page }) => {
      await ask(page);
      await button(page, "先不关").click();
      await answered(page, [false]);
      await after(await crash(page), way.said);
    });

    test("另存后关闭：关，编辑定了的，不说", async ({ page }) => {
      await ask(page);
      const next = await gone(page, () => button(page, "另存后关闭").click());
      await after(next, false);
    });

    test("说了不保存：关，不说", async ({ page }) => {
      await ask(page);
      const next = await gone(page, () => drop(page));
      await expect(status(next)).toHaveText("已保存");
      await expect(next.getByText(SAID)).toBeHidden();
      if (what === "记下批注") await expect(box(next)).toBeHidden();
    });

    test("答应了没关成，又点先不关，这时被杀", async ({ page }) => {
      await ask(page);
      await button(page, "另存后关闭").click();
      await answered(page, [false, true]);
      await button(page, "先不关").click();
      await after(await crash(page), way.said);
    });

    test("答应了没关成，又点先不关，服务接上做完了，这时被杀：不说", async ({
      page,
    }) => {
      await ask(page);
      await button(page, "另存后关闭").click();
      await answered(page, [false, true]);
      await button(page, "先不关").click();
      await order(page, "comeBack");
      await expect
        .poll(
          () =>
            page.evaluate(
              (name) => window.library.calls.some(({ op }) => op.name === name),
              way.op,
            ),
          { timeout: 9000 },
        )
        .toBe(true);
      await queued(page).toBe(false);
      await expect(status(page)).toHaveText(/已保存|没有可以|全部换好/);
      const next = await crash(page);
      await expect(status(next)).toHaveText("已保存");
      await next.waitForTimeout(300);
      await expect(next.getByText(SAID)).toBeHidden();
    });

    test("另存以后书顶说清哪一步不在文件里", async ({ page }) => {
      await ask(page);
      await button(page, "把文字另存成文件").click();
      await expect(status(page)).toHaveText(
        `已另存成文件，刚才点的${undone(way)}，不在里面`,
      );
    });
  });
}

test("几步一起排着：说有几步", async ({ page }) => {
  await open(page);
  await caret(page, 5);
  await away(page);
  await button(page, "撤销").click();
  await button(page, "撤销").click();
  await button(page, "重做").click();
  await close(page);
  await expect(notice(page)).toContainText(
    "“撤销”、“重做”那 3 步还没有做完，关了窗口就不做了",
    { timeout: 8000 },
  );
});

test("另存好了又点的一步，书顶也改口", async ({ page }) => {
  await open(page);
  await caret(page, 5);
  await away(page);
  await page.keyboard.insertText("另一段的字");
  await close(page);
  await button(page, "把文字另存成文件").click({ timeout: 8000 });
  await expect(status(page)).toHaveText("已另存成文件");
  await button(page, "撤销").click();
  await expect(status(page)).toHaveText(
    "已另存成文件，刚才点的“撤销”那一步还没有做完，不在里面",
  );
});

test("改标题级别本机记得下：清的时候改的，记下了照样关，下次还在", async ({
  page,
}) => {
  await open(page);
  await caret(page, 5);
  await away(page);
  await page.keyboard.insertText("另一段的字");
  await written(page, "另一段的字");
  await close(page);
  await expect(button(page, "不保存，直接关")).toBeVisible({ timeout: 8000 });
  await slowClear(page, 2500);
  const next = await gone(page, async () => {
    await drop(page);
    await expect(notice(page)).toContainText("正在清掉");
    await page.evaluate(() => {
      const editor = window.app.current!.editor!;
      editor.reveal({
        paragraph: editor.paragraphs()[2]!.id,
        start: 0,
        end: 0,
      });
      editor.setLevel(1);
    });
  });
  await expect(status(next)).toHaveText("已保存");
  await expect
    .poll(() =>
      next.evaluate(() => window.library.books[0]!.paragraphs[2]!.level),
    )
    .toBe(1);
});

const failing = {
  没送成: { code: "STORAGE_FAILED", reason: { kind: "nothing_written" } },
  号早就用过: {
    code: "WRITE_ID_REUSED",
    reason: { kind: "different_params" },
  },
} as const;
for (const [what, why] of Object.entries(failing)) {
  test(`正问着关不关，批注头一次${what}、又点一次成了：不许还说它没做完`, async ({
    page,
  }) => {
    await open(page);
    await begin(page, "写好的批注");
    await written(page, "写好的批注");
    await page.evaluate((why) => {
      window.library.on("marks.add", () => {
        throw window.failure(why as never);
      });
      window.library.hold("marks.add");
    }, why);
    await button(page, "记下").click();
    await close(page);
    await expect(notice(page)).toContainText("“记下批注”那一步还没有做完", {
      timeout: 8000,
    });
    await page.evaluate(() => window.library.release("marks.add"));
    await expect
      .poll(() =>
        page.evaluate(
          () => window.app.current!.engaged && !window.app.current!.unsaved,
        ),
      )
      .toBe(true);
    // 没做成的那句话给盖着，问话里还算没做完的。
    await expect(notice(page)).toContainText("“记下批注”那一步还没有做完");
    // 再试一次还是没成的，说的仍是一步。
    await button(page, "记下").click();
    await page.waitForTimeout(300);
    await expect(notice(page)).toContainText("“记下批注”那一步还没有做完");
    await page.evaluate(() => window.library.on("marks.add", () => {}));
    await button(page, "记下").click();
    await expect(box(page)).toBeHidden();
    await expect(notice(page)).toContainText("都存好了");
    await expect(notice(page)).not.toContainText("还没有做完");
    await button(page, "关闭窗口").click();
    await answered(page, [false, true]);
  });
}
