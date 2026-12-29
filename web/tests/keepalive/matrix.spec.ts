import { expect, type Page, test } from "@playwright/test";
import {
  away,
  begin,
  box,
  button,
  caret,
  crash,
  disk,
  drafts,
  gone,
  line,
  linked,
  notice,
  open,
  order,
  puts,
  settledAs,
  slowClear,
  status,
  written,
} from "./support";

// 关窗口的一张表：手里的正文、批注、待选稿，在本机记得怎么样，碰上编辑的每一种选法，字在哪里、
// 下次打开看到什么。一格一条，预期都写在表里。

const SAID = "最后打的几个字可能没有记下来";
const close = (page: Page) => page.evaluate(() => window.library.askToClose());
const answers = (page: Page) =>
  page.evaluate(() => window.library.closeAnswers);

/** 手里的一样东西：怎么来的，还在不在手里，再写几个字。 */
interface Kind {
  mark: string;
  write(page: Page, before: () => Promise<void>): Promise<void>;
  here(page: Page, held: boolean): Promise<void>;
  more(page: Page): Promise<void>;
}

const mine = (page: Page) => button(page, "用我的草稿");
const type = async (page: Page, nth: number, words: string) => {
  await caret(page, nth);
  await page.keyboard.insertText(words);
};

const KINDS = {
  正文: {
    mark: "新打的",
    write: async (page, before) => {
      await before();
      await type(page, 3, "新打的");
    },
    here: (page, held) => {
      const text = expect(line(page, 3));
      return held
        ? text.toContainText("新打的")
        : text.not.toContainText("新打的");
    },
    more: (page) => type(page, 4, "后写的"),
  },
  批注: {
    mark: "新写的批注",
    write: async (page, before) => {
      await before();
      await begin(page, "新写的批注");
    },
    here: (page, held) =>
      held
        ? expect(box(page)).toHaveValue(/新写的批注/)
        : expect(box(page)).toBeHidden(),
    more: (page) => box(page).fill("新写的批注，后写的"),
  },
  待选稿: {
    mark: "我的",
    write: async (page, before) => {
      await type(page, 1, "我的");
      await written(page, "我的");
      await page.evaluate(() =>
        window.library.restored(0, { 1: "恢复回来的一段。" }),
      );
      await settledAs(page, "stored");
      await before();
      await order(page, "comeBack");
      await linked(page);
      await expect(mine(page)).toBeVisible();
      await away(page);
    },
    // 断着的时候不摆出来，接上了才好选，所以看手里还有几处。
    here: (page, held) =>
      expect
        .poll(() => page.evaluate(() => window.app.current?.choices))
        .toBe(held ? 1 : 0),
    more: (page) => type(page, 4, "后写的"),
  },
} satisfies Record<string, Kind>;
type What = keyof typeof KINDS;

/** 本机写得怎么样。 */
const STATES = {
  写成: async () => {},
  正在写: (page: Page) => disk(page, { held: true }),
  写失败: (page: Page) => disk(page, { fail: "" }),
} satisfies Record<string, (page: Page) => Promise<void>>;
type State = keyof typeof STATES;

/** 写好这一样，点了关闭，正问着。另有几个字交不上去，三样都有全部的按钮。 */
async function asking(page: Page, what: What, state: State): Promise<void> {
  await open(page);
  await away(page);
  const { mark, write } = KINDS[what];
  await write(page, () => STATES[state](page));
  if (state === "写成") await written(page, mark);
  // 写不成的，等它有了结果；一直拖着的过了 1 秒也算没记下。
  else await settledAs(page, "lost");
  await type(page, 5, "垫底的");
  await close(page);
  await expect(button(page, "另存后关闭")).toBeVisible({ timeout: 8000 });
}

/** 再打开以后：字在不在，说没说可能丢了字。 */
async function found(
  page: Page,
  what: What,
  { here, said }: { here: boolean; said: boolean },
): Promise<void> {
  await expect(line(page, 1)).toBeVisible();
  await KINDS[what].here(page, here);
  if (what === "待选稿" && here) {
    // 要选的先摆出来，选好了才轮到说那一句。
    await expect(notice(page)).toContainText("你的草稿我的甲书第1段");
    await button(page, "用已保存的").click();
  }
  if (said) await expect(notice(page)).toContainText(SAID);
  await expect(status(page)).toHaveText("已保存");
  if (!said) {
    await page.waitForTimeout(300);
    await expect(page.getByText(SAID)).toBeHidden();
    if (!here) await KINDS[what].here(page, false);
  }
}

const answered = (page: Page, all: boolean[]) =>
  expect.poll(() => answers(page), { timeout: 9000 }).toEqual(all);

/** 再打开以后字在，不用说；字在，也说一句；字没了，说一声；编辑定了的，没了也不说。 */
const THERE = { here: true, said: false };
const THERE_AND_SAID = { here: true, said: true };
const LOST_AND_SAID = { here: false, said: true };
const DROPPED = { here: false, said: false };

/** 正问着的时候。`copy` 是点了另存后关闭；空着是不答应关，照实改口。 */
const ASKING: Record<
  What,
  Record<
    State,
    {
      crash: typeof THERE;
      stay: typeof THERE;
      copy: typeof THERE | undefined;
      notClosed: typeof THERE | undefined;
    }
  >
> = {
  正文: {
    写成: { crash: THERE, stay: THERE, copy: THERE, notClosed: THERE },
    正在写: {
      crash: LOST_AND_SAID,
      stay: LOST_AND_SAID,
      copy: DROPPED,
      notClosed: LOST_AND_SAID,
    },
    写失败: {
      crash: LOST_AND_SAID,
      stay: LOST_AND_SAID,
      copy: DROPPED,
      notClosed: LOST_AND_SAID,
    },
  },
  批注: {
    写成: { crash: THERE, stay: THERE, copy: THERE, notClosed: THERE },
    正在写: {
      crash: LOST_AND_SAID,
      stay: LOST_AND_SAID,
      copy: undefined,
      notClosed: undefined,
    },
    写失败: {
      crash: LOST_AND_SAID,
      stay: LOST_AND_SAID,
      copy: undefined,
      notClosed: undefined,
    },
  },
  // 盘上还有原来那一份，所以字都在；第二遍没写成的，照没记下来说。
  待选稿: {
    写成: { crash: THERE, stay: THERE, copy: THERE, notClosed: THERE },
    正在写: {
      crash: THERE_AND_SAID,
      stay: THERE_AND_SAID,
      copy: THERE,
      notClosed: THERE_AND_SAID,
    },
    写失败: {
      crash: THERE_AND_SAID,
      stay: THERE_AND_SAID,
      copy: THERE,
      notClosed: THERE_AND_SAID,
    },
  },
};

// 批注一写就开始记，待选的一摆出来就开始记，没有“没写”这一格。
test.describe("正文，没写：问着的时候刚打，马上点", () => {
  /** 打了字马上就点，和真的一样隔着一次事件，本机还没有开始记。 */
  const typeAndClick = (page: Page, name: string) =>
    page.evaluate(async (name) => {
      const before = window.puts ?? 0;
      document.execCommand("insertText", false, "新打的");
      await new Promise((next) => setTimeout(next));
      const all = [...document.querySelectorAll("[role=alert] button")];
      const one = all.find(({ textContent }) => textContent === name);
      if ((window.puts ?? 0) !== before) throw new Error("已经开始记了");
      (one as HTMLElement).click();
    }, name);
  test.beforeEach(async ({ page }) => {
    await open(page);
    await caret(page, 5);
    await away(page);
    await page.keyboard.insertText("垫底的");
    await close(page);
    await expect(button(page, "另存后关闭")).toBeVisible({ timeout: 8000 });
    await disk(page, {});
    await caret(page, 3);
  });

  test("点先不关：接着记，记下了再被杀也还在", async ({ page }) => {
    await typeAndClick(page, "先不关");
    await written(page, "新打的");
    await settledAs(page, "stored");
    await answered(page, [false]);
    await found(await crash(page), "正文", THERE);
  });

  test("点先不关，记下以前被杀：说", async ({ page }) => {
    await disk(page, { held: true });
    await typeAndClick(page, "先不关");
    await found(await crash(page), "正文", LOST_AND_SAID);
  });

  test("点另存后关闭：等它记下来才关", async ({ page }) => {
    const next = await gone(page, () => typeAndClick(page, "另存后关闭"));
    await found(next, "正文", THERE);
  });

  test("点不保存：也不要了", async ({ page }) => {
    const next = await gone(page, () => typeAndClick(page, "不保存，直接关"));
    await found(next, "正文", DROPPED);
  });
});

for (const what of Object.keys(KINDS) as What[]) {
  const kind = KINDS[what];
  for (const state of Object.keys(STATES) as State[]) {
    test.describe(`${what}，${state}`, () => {
      const cell = ASKING[what][state];
      test.beforeEach(({ page }) => asking(page, what, state));

      test("突然被杀", async ({ page }) => {
        await found(await crash(page), what, cell.crash);
      });

      test("点先不关：窗口接着用，这时被杀", async ({ page }) => {
        await button(page, "先不关").click();
        await expect(button(page, "另存后关闭")).toBeHidden();
        await answered(page, [false]);
        await kind.here(page, true);
        await found(await crash(page), what, cell.stay);
      });

      test("点不保存：清掉了才关，不要的不再摆出来", async ({ page }) => {
        const next = await gone(page, async () => {
          await button(page, "不保存，直接关").click();
          if (state === "正在写") await disk(page, {});
        });
        await found(next, what, DROPPED);
        expect(await drafts(next)).toBe(0);
      });

      const { copy, notClosed } = cell;
      if (copy) {
        test("点另存后关闭", async ({ page }) => {
          const next = await gone(page, () =>
            button(page, "另存后关闭").click(),
          );
          await found(next, what, copy);
        });
      } else {
        test("点另存后关闭：不关，照实说", async ({ page }) => {
          await button(page, "另存后关闭").click();
          await expect(notice(page)).toContainText("文字已经另存成文件了");
          await expect(notice(page)).toContainText("没有记下来");
          await answered(page, [false]);
          await kind.here(page, true);
        });
      }
      if (notClosed) {
        test("答应了没关成，又点先不关，这时被杀", async ({ page }) => {
          await button(page, "另存后关闭").click();
          await answered(page, [false, true]);
          await kind.here(page, true);
          await button(page, "先不关").click();
          await found(await crash(page), what, notClosed);
        });
      }
    });
  }

  test.describe(`${what}，说了不保存`, () => {
    test.beforeEach(({ page }) => asking(page, what, "写成"));
    const drop = (page: Page) => button(page, "不保存，直接关").click();

    /** 清了 5 秒没清掉，正问着；迟到的删除后来做完了，本机一样也没有。 */
    const late = async (page: Page) => {
      await slowClear(page, 5600);
      await drop(page);
      await expect(notice(page)).toContainText("还没有清掉", { timeout: 9000 });
      await expect.poll(() => drafts(page), { timeout: 8000 }).toBe(0);
    };

    test("正在清，突然被杀：没清掉的还摆出来，不说丢了字", async ({ page }) => {
      await slowClear(page, 20_000);
      await drop(page);
      await expect(notice(page)).toContainText("正在清掉");
      // 这时没有哪个按钮可以点，再点关闭也不答应。
      await expect(notice(page).getByRole("button")).toHaveCount(0);
      await close(page);
      await answered(page, [false, false]);
      await found(await crash(page), what, THERE);
    });

    test("没清掉，就这样关却没关成，这时被杀：还摆出来", async ({ page }) => {
      await slowClear(page, 20_000);
      await drop(page);
      await expect(notice(page)).toContainText("还没有清掉", { timeout: 9000 });
      await button(page, "就这样关").click();
      await answered(page, [false, true]);
      await kind.here(page, true);
      await found(await crash(page), what, THERE);
    });

    test("清掉了，点先不关：重新记下，再被杀也还在", async ({ page }) => {
      await late(page);
      await button(page, "先不关").click();
      await kind.here(page, true);
      await written(page, kind.mark);
      await settledAs(page, "stored");
      await found(await crash(page), what, THERE);
    });

    test("清掉了，点先不关，重新记的途中被杀：说", async ({ page }) => {
      await late(page);
      await disk(page, { held: true });
      await button(page, "先不关").click();
      await expect.poll(() => puts(page)).toBeGreaterThan(0);
      await found(await crash(page), what, LOST_AND_SAID);
    });

    test("清掉了，就这样关却没关成，又接着写：都重新记下", async ({ page }) => {
      await late(page);
      await button(page, "就这样关").click();
      await answered(page, [false, true]);
      await kind.more(page);
      await expect(notice(page)).toContainText("窗口先不关了");
      await written(page, kind.mark);
      await written(page, "后写的");
      await settledAs(page, "stored");
      await found(await crash(page), what, THERE);
    });

    test("清掉了，答应了没关成，没有再写就被杀：不要的没了，不说", async ({
      page,
    }) => {
      await drop(page);
      await answered(page, [false, true]);
      await kind.here(page, true);
      await found(await crash(page), what, DROPPED);
    });

    test("清掉了，答应了没关成，又接着写，记下以前被杀：说", async ({
      page,
    }) => {
      await drop(page);
      await answered(page, [false, true]);
      await disk(page, { held: true });
      await kind.more(page);
      await kind.here(page, true);
      await found(await crash(page), what, LOST_AND_SAID);
    });
  });
}
