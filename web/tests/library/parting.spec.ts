// 稿件和书目都有没存的，关窗口（第 247 条）：“另存后关闭”“先关，下次接着写”只保得住稿件那边，还有没存的
// 书目、人名就不关，接着问那几样。

import { expect, type Page, test } from "@playwright/test";
import {
  answers,
  button,
  close,
  DETAILS,
  hold,
  lookFirst,
  newName,
  notice,
  openLibrary,
  release,
  settle,
  title,
  writable,
} from "./open";
import { disk } from "../keepalive/support";

const COPY = "另存后关闭";
const LATER = "先关，下次接着写";
const BACK = "回去接着填";
const DROP = "不要这些改动，直接关";
const NAME = "周安的新名字还没有存好";

const copies = (page: Page) => page.evaluate(() => window.fake.copies);
const para = (page: Page) => page.locator(".ai7-editor:visible p").nth(1);
const comment = (page: Page) => page.getByRole("textbox", { name: "批注内容" });

/** 打开渡口的稿件。 */
async function manuscript(page: Page): Promise<void> {
  await page.evaluate(() => window.app.open(window.fake.books[1]!.summary));
  await expect(page.locator(".ai7-bar").getByRole("status")).toHaveText(
    "已保存",
  );
}

/** 稿件里打几个字，服务一直不回话；本机记下了。 */
async function typed(page: Page, words = "没存的字"): Promise<void> {
  await hold(page, "manuscript.commit_edit");
  await para(page).click();
  await page.keyboard.insertText(words);
  await recorded(page);
}

async function commented(page: Page): Promise<void> {
  await button(page, "批注").click();
  await para(page).click();
  await button(page, "加批注").click();
  await comment(page).fill("写到一半");
  await recorded(page);
}

/** 点问话上的一个。话刚换过，先挪开鼠标再点，不然算连点。 */
async function press(page: Page, name: string): Promise<void> {
  await lookFirst(page);
  await button(page, name).click();
}

/** 到渡口的书目。先前填着的还摆着。 */
async function details(page: Page): Promise<void> {
  await button(page, "书库").click();
  const book = button(page, "《渡口》的书目");
  await expect(book.or(button(page, "存好修改"))).toBeVisible();
  if (await book.isVisible()) await book.click();
  await expect(button(page, "存好修改")).toBeVisible();
}

const recorded = (page: Page) =>
  expect
    .poll(() =>
      page.evaluate(() => {
        const { editor, kept } = window.app.current!;
        return editor!.hasPending ? "pending" : kept;
      }),
    )
    .toBe("stored");

const HELD: Record<string, { fill(page: Page): Promise<void>; says: string }> =
  {
    书目: { fill: (page) => title(page).fill("渡口故人"), says: DETAILS },
    人名: {
      fill: async (page) => {
        await button(page, "给周安改名").click();
        await newName(page).fill("周平");
      },
      says: NAME,
    },
  };
const SIDES = [
  { side: "没存的字", make: typed, by: COPY },
  { side: "写到一半的批注", make: commented, by: LATER },
] as const;

/** 稿件那边有 `make` 做出来的，书目页上有 `what` 没存，点了关闭。 */
async function asked(
  page: Page,
  what: string,
  make: (page: Page) => Promise<void>,
): Promise<void> {
  await openLibrary(page, writable);
  await manuscript(page);
  await make(page);
  await details(page);
  await HELD[what]!.fill(page);
  await close(page);
  await expect(notice(page)).toContainText(HELD[what]!.says);
}

for (const what of Object.keys(HELD)) {
  for (const { side, make, by } of SIDES) {
    test(`${side}和没存的${what}，点“${by}”：不关，接着问${what}`, async ({
      page,
    }) => {
      await asked(page, what, make);
      await press(page, by);
      await expect(button(page, BACK)).toBeVisible();
      await expect(button(page, DROP)).toBeVisible();
      await expect(button(page, by)).toHaveCount(0);
      await expect(notice(page)).toContainText(HELD[what]!.says);
      await expect(notice(page)).toContainText("稿件那边");
      expect(await copies(page)).toHaveLength(by === COPY ? 1 : 0);
      await answers(page, [false]);
      // 回去接着填：填的还在，窗口还开着。
      await press(page, BACK);
      await expect(notice(page)).toBeHidden();
      const box = what === "书目" ? title(page) : newName(page);
      await expect(box).toHaveValue(what === "书目" ? "渡口故人" : "周平");
      // 再关就从头问；这回说了不要才关。
      await close(page);
      await press(page, by);
      await press(page, DROP);
      await answers(page, [false, false, true]);
    });
  }
}

test("另存的时候又填了书目：存完不关，接着问书目", async ({ page }) => {
  await openLibrary(page, writable);
  await manuscript(page);
  await typed(page);
  await details(page);
  await page.evaluate(() => {
    const all = window as unknown as { saved: () => void };
    window.fake.saveCopy = () =>
      new Promise((done) => (all.saved = () => done(true)));
  });
  await close(page);
  await press(page, COPY);
  await expect.poll(() => page.evaluate(() => "saved" in window)).toBe(true);
  await details(page);
  await title(page).fill("渡口故人");
  await page.evaluate(() => (window as unknown as { saved(): void }).saved());
  await expect(button(page, DROP)).toBeVisible();
  await expect(notice(page)).toContainText(DETAILS);
  await answers(page, [false]);
});

for (const { side, make, by } of SIDES) {
  test(`${side}，接着问书目时书目存好了：不从头问，能直接关`, async ({
    page,
  }) => {
    await asked(page, "书目", make);
    await press(page, by);
    await expect(button(page, DROP)).toBeVisible();
    await details(page);
    await button(page, "存好修改").click();
    await expect(notice(page)).not.toContainText(DETAILS);
    await expect(notice(page)).toContainText("稿件那边已经照你选的留好了");
    await expect(notice(page)).not.toContainText("还有文字没有保存");
    await expect(button(page, by)).toHaveCount(0);
    await press(page, "关闭窗口");
    await answers(page, [false, true]);
    expect(await copies(page)).toHaveLength(by === COPY ? 1 : 0);
  });
}

test("另存以后又打了字，那份文件里没有：回到稿件的问话，再另存一份才关", async ({
  page,
}) => {
  await asked(page, "书目", typed);
  await press(page, COPY);
  await expect(button(page, DROP)).toBeVisible();
  await para(page).click();
  await page.keyboard.insertText("后补的新字");
  await recorded(page);
  await expect(button(page, COPY)).toBeVisible();
  await expect(button(page, DROP)).toHaveCount(0);
  await expect(notice(page)).toContainText("还有文字没有保存");
  await expect(notice(page)).not.toContainText("留好了");
  await press(page, COPY);
  await expect(button(page, DROP)).toBeVisible();
  const all = await copies(page);
  expect(all).toHaveLength(2);
  expect(all[1]).toContain("后补的新字");
  await press(page, DROP);
  await answers(page, [false, true]);
});

test("书目也存好了，另存以后又打了字：照样回到稿件的问话", async ({ page }) => {
  await asked(page, "书目", typed);
  await press(page, COPY);
  await details(page);
  await button(page, "存好修改").click();
  await expect(button(page, "关闭窗口")).toBeVisible();
  await page.evaluate(() => window.app.open(window.fake.books[1]!.summary));
  await para(page).click();
  await page.keyboard.insertText("后补的新字");
  await expect(button(page, COPY)).toBeVisible();
  await expect(button(page, "关闭窗口")).toHaveCount(0);
});

test("选了先关、又打了字，本机记下了：照旧接着问书目，说不要就关", async ({
  page,
}) => {
  await asked(page, "书目", commented);
  await press(page, LATER);
  await expect(button(page, DROP)).toBeVisible();
  await hold(page, "manuscript.commit_edit");
  await page.evaluate(() => window.app.open(window.fake.books[1]!.summary));
  await para(page).click();
  await page.keyboard.insertText("后补的新字");
  await recorded(page);
  await settle(page);
  await expect(button(page, DROP)).toBeVisible();
  await press(page, DROP);
  await answers(page, [false, true]);
});

for (const when of ["记完以后", "正在记的时候"]) {
  test(`选了先关、又写了字、本机没记下，${when}说不要书目：不关，说稿件`, async ({
    page,
  }) => {
    await asked(page, "书目", commented);
    await press(page, LATER);
    await hold(page, "manuscript.commit_edit");
    await expect(button(page, DROP)).toBeVisible();
    await disk(page, { ms: 800, fail: "后写的字" });
    await page.evaluate(() => window.app.open(window.fake.books[1]!.summary));
    await para(page).click();
    await page.keyboard.insertText("后写的字");
    if (when === "正在记的时候") {
      await expect
        .poll(() => page.evaluate(() => window.app.current!.kept))
        .toBe("storing");
      await press(page, DROP);
    }
    await expect(notice(page)).toContainText("没有记下来");
    await expect(button(page, COPY)).toBeVisible();
    await expect(button(page, DROP)).toHaveCount(0);
    await settle(page);
    await answers(page, [false]);
  });
}

test("接着问书目时又点了一步还没做成：说出来，不当场关", async ({ page }) => {
  await asked(page, "书目", typed);
  await press(page, COPY);
  await expect(button(page, DROP)).toBeVisible();
  await page.evaluate(() => {
    window.app.current!.begin("撤销", { rewrites: true });
  });
  await expect(notice(page)).toContainText("撤销");
  await expect(button(page, COPY)).toBeVisible();
  await answers(page, [false]);
});

test("接着问书目时又点一次关闭：还是问书目，不从头来", async ({ page }) => {
  await asked(page, "书目", typed);
  await press(page, COPY);
  await expect(button(page, DROP)).toBeVisible();
  await details(page);
  await close(page);
  await answers(page, [false, false]);
  await expect(title(page)).toBeVisible();
  await expect(button(page, DROP)).toBeVisible();
  await press(page, BACK);
  await expect(title(page)).toBeVisible();
  await expect(title(page)).toHaveValue("渡口故人");
});

test("书库打不开：接着问书目，不给“回去接着填”", async ({ page }) => {
  await asked(page, "书目", typed);
  await press(page, "先不关");
  await page.evaluate(async () => {
    const { app, fake } = window;
    fake.data = { data: "unavailable", unlisted: null };
    fake.disconnect();
    await new Promise((done) => setTimeout(done, 300));
    await app.operations.sync();
  });
  await close(page);
  await press(page, COPY);
  await expect(button(page, DROP)).toBeVisible();
  await expect(notice(page)).toContainText("书库现在打不开");
  await expect(button(page, BACK)).toHaveCount(0);
});

for (const [make, how] of [
  [typed, "不保存，直接关"],
  [commented, "不要这些字，直接关"],
] as const) {
  test(`“${how}”是都不要：书目没存也直接关`, async ({ page }) => {
    await asked(page, "书目", make);
    await press(page, how);
    await answers(page, [false, true]);
    expect(await copies(page)).toEqual([]);
  });
}

test("只有没存的字，书目没动：另存后照旧直接关", async ({ page }) => {
  await openLibrary(page, writable);
  await manuscript(page);
  await typed(page);
  await close(page);
  await press(page, COPY);
  await answers(page, [false, true]);
  await release(page, "manuscript.commit_edit");
});
