import { expect, type Page, test } from "@playwright/test";
import {
  asked,
  button,
  caret,
  composing,
  editor,
  kept,
  line,
  open,
  openBook,
  painted,
  quiet,
  reads,
  saved,
  status,
  title,
} from "./support";

// 换页、换书回来还是原来的页面；留得太多才放掉最久没用的，放掉以前先把字存好。

const top = async (page: Page, nth: number) =>
  Math.round((await line(page, nth).boundingBox())!.y);
/** 把这一段滚到看得见的地方，选中它开头的两个字。 */
const read = async (page: Page, nth: number) => {
  await line(page, nth).evaluate((one) =>
    one.scrollIntoView({ block: "center" }),
  );
  await painted(page);
  await line(page, nth).click({ position: { x: 1, y: 12 } });
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await painted(page);
};
const chosen = (page: Page) => page.evaluate(() => getSelection()!.toString());

test.beforeEach(async ({ page }) => {
  await open(page);
});

for (const [where, go, back] of [
  ["本书的交付", ["交付"], ["稿件"]],
  ["书库", ["书库"], ["甲书"]],
  ["设置", ["设置"], ["书库", "甲书"]],
  ["别的书", ["书库", "乙书"], ["书库", "甲书"]],
] satisfies [string, string[], string[]][]) {
  test(`去${where}再回来，是原来的编辑器，只核对一次`, async ({ page }) => {
    await button(page, "批注").click();
    await read(page, 80);
    await quiet(page);
    const root = await editor(page).elementHandle();
    const before = { top: await top(page, 80), chosen: await chosen(page) };
    for (const one of go) await button(page, one).click();
    await expect(root!.evaluate((one) => one.checkVisibility())).resolves.toBe(
      false,
    );
    if (where === "别的书") await quiet(page);
    for (const one of back.slice(0, -1)) await button(page, one).click();
    await expect(button(page, back.at(-1)!)).toBeVisible();
    await painted(page);
    const from = await asked(page);
    await button(page, back.at(-1)!).click();
    await expect(title(page)).toHaveText("甲书");
    expect(await root!.evaluate((one) => one.checkVisibility())).toBe(true);
    await expect(editor(page)).toBeFocused();
    await painted(page);
    expect({ top: await top(page, 80), chosen: await chosen(page) }).toEqual(
      before,
    );
    await expect(page.getByRole("complementary")).toBeVisible();
    await page.waitForTimeout(500);
    expect(await reads(page, from)).toEqual(["manuscript.paragraphs"]);
  });
}

test("收起来的时候别处改了，回来先看得见，只换变了的，正读的那一行不动", async ({
  page,
}) => {
  await read(page, 80);
  await quiet(page);
  const same = await line(page, 81).elementHandle();
  const before = await top(page, 80);
  await button(page, "书库").click();
  await page.evaluate(() => {
    window.library.elsewhere(0, 3, "别处把这一段改长了。".repeat(80));
    window.library.hold("manuscript.paragraphs");
  });
  const from = await asked(page);
  await button(page, "甲书").click();
  // 核对还没有回话，稿件已经在眼前。
  await expect(line(page, 80)).toBeInViewport();
  expect(await top(page, 80)).toBe(before);
  await page.evaluate(() => window.library.release("manuscript.paragraphs"));
  await expect(line(page, 3)).toContainText("别处把这一段改长了。");
  await painted(page);
  expect(Math.abs((await top(page, 80)) - before)).toBeLessThanOrEqual(1);
  expect(await same!.evaluate((one) => one.isConnected)).toBe(true);
  const names = await reads(page, from);
  expect(names.filter((name) => name.startsWith("manuscript."))).toEqual([
    "manuscript.paragraphs",
    "manuscript.changes",
  ]);
});

test("回来时窗口宽窄变过，还是原来在读的那一行", async ({ page }) => {
  await line(page, 80).evaluate((one) => {
    one.scrollIntoView();
    scrollBy(0, -120);
  });
  await painted(page);
  const before = await top(page, 80);
  await button(page, "书库").click();
  await page.setViewportSize({ width: 1030, height: 720 });
  await button(page, "甲书").click();
  await painted(page);
  await painted(page);
  // 最上面看得见的那一行不动；下面这一段因为折行可能差一两行。
  expect(Math.abs((await top(page, 80)) - before)).toBeLessThan(80);
});

test("第四本打开，放掉最久没用的；再打开回到原来读的地方", async ({ page }) => {
  await button(page, "目录").click();
  await line(page, 80).evaluate((one) => {
    one.scrollIntoView();
    scrollBy(0, -120);
  });
  await painted(page);
  const before = await top(page, 80);
  const root = await editor(page).elementHandle();
  await openBook(page, "乙书");
  await openBook(page, "丙书");
  expect(await kept(page)).toEqual(["甲书", "乙书", "丙书"]);
  // 甲书又看过，最久没用的就是乙书。
  await openBook(page, "甲书");
  await openBook(page, "丁书");
  await expect.poll(() => kept(page)).toEqual(["甲书", "丙书", "丁书"]);
  await openBook(page, "戊书");
  await expect.poll(() => kept(page)).toEqual(["甲书", "丁书", "戊书"]);
  await openBook(page, "乙书");
  await expect.poll(() => kept(page)).toEqual(["乙书", "丁书", "戊书"]);
  expect(await root!.evaluate((one) => one.isConnected)).toBe(false);
  await openBook(page, "甲书");
  await expect(status(page)).toHaveText("已保存");
  await painted(page);
  expect(Math.abs((await top(page, 80)) - before)).toBeLessThanOrEqual(1);
  await expect(page.getByRole("complementary")).toHaveAccessibleName("目录");
});

test("在书库里转悠，刚看过的那本不算停放太久", async ({ page }) => {
  await openBook(page, "乙书");
  await openBook(page, "丙书");
  await button(page, "设置").click();
  await button(page, "书库").click();
  await page.waitForTimeout(200);
  expect(await kept(page)).toEqual(["甲书", "乙书", "丙书"]);
});

test("刚打的字还没交就连着换书，放掉以前先存好", async ({ page }) => {
  await caret(page, 2);
  await page.keyboard.type("马上换书");
  for (const name of ["乙书", "丙书", "丁书", "戊书"]) {
    await openBook(page, name);
  }
  await expect.poll(() => kept(page)).toEqual(["丙书", "丁书", "戊书"]);
  expect(await saved(page, 0, 2)).toMatch(/^马上换书甲书第2段/);
});

test("字没存上的不放，存好以后再换书才放", async ({ page }) => {
  await page.evaluate(() => window.library.hold("manuscript.commit_edit"));
  await caret(page, 2);
  await page.keyboard.type("还没存上");
  await expect(status(page)).toHaveText("正在保存…");
  for (const name of ["乙书", "丙书", "丁书"]) await openBook(page, name);
  await page.waitForTimeout(3500);
  expect(await kept(page)).toContain("甲书");
  expect(await kept(page)).toContain("丁书");
  await page.evaluate(() => window.library.release("manuscript.commit_edit"));
  await expect.poll(() => saved(page, 0, 2)).toMatch(/^还没存上甲书第2段/);
  await openBook(page, "戊书");
  await expect.poll(() => kept(page)).toEqual(["丙书", "丁书", "戊书"]);
});

test("批注写到一半的不放", async ({ page }) => {
  await page.evaluate(async () => {
    const path = "/src/features/marks/model.ts";
    const { modelOf } = (await import(path)) as {
      modelOf(session: unknown): { drafts: Map<string, unknown> };
    };
    const draft = { form: "reply", value: "写到一半" };
    modelOf(window.app.current).drafts.set("mark", draft);
  });
  for (const name of ["乙书", "丙书", "丁书", "戊书"]) {
    await openBook(page, name);
  }
  await expect.poll(() => kept(page)).toEqual(["甲书", "丁书", "戊书"]);
});

test("书很大时，留几本按估的内存算", async ({ page }) => {
  await open(page, "?wide");
  for (const name of ["乙书", "丙书"]) await openBook(page, name);
  await expect(status(page)).toHaveText("已保存");
  await openBook(page, "丁书");
  await expect.poll(() => kept(page)).toEqual(["丙书", "丁书"]);
});

test("没存上的书，编辑先回来了，就不放", async ({ page }) => {
  await page.evaluate(() => window.library.hold("manuscript.commit_edit"));
  await caret(page, 2);
  await page.keyboard.type("回来");
  const root = await editor(page).elementHandle();
  for (const name of ["乙书", "丙书", "丁书"]) await openBook(page, name);
  // 这时正等着甲书存好，编辑先回来了。
  await openBook(page, "甲书");
  await page.evaluate(() => window.library.release("manuscript.commit_edit"));
  await expect(status(page)).toHaveText("已保存");
  await page.waitForTimeout(300);
  expect(await root!.evaluate((one) => one.isConnected)).toBe(true);
  await page.keyboard.type("接着打");
  await expect.poll(() => saved(page, 0, 2)).toMatch(/^回来接着打甲书第2段/);
});

test.describe("从稿件和右栏之间的空白拖进稿件，再打字", () => {
  /** 光标点在第 2 段，从第 `nth` 段右边的空白按下，拖到它中间。 */
  const drag = async (page: Page, nth: number) => {
    await button(page, "批注").click();
    await caret(page, 2);
    const { x, y, width } = (await line(page, nth).boundingBox())!;
    await page.mouse.move(x + width + 25, y + 8);
    await page.mouse.down();
    await page.mouse.move(x + width / 2, y + 8, { steps: 3 });
  };
  /** 选区的两头在不在编辑器里。 */
  const ends = (page: Page) =>
    page.evaluate(() => {
      const { anchorNode, focusNode } = getSelection()!;
      const root = document.activeElement!;
      return [anchorNode, focusNode].map((node) => root.contains(node));
    });
  const compose = async (page: Page) => {
    const input = await composing(page);
    for (const letters of ["q", "qi", "qiu"]) await input.write(letters);
    await input.choose("秋天");
  };
  const ways: [string, string, (page: Page) => Promise<void>][] = [
    ["直接打", "写在原处", (page) => page.keyboard.insertText("写在原处")],
    ["用输入法打", "秋天", compose],
  ];
  for (const [how, words, write] of ways) {
    for (const nth of [3, 5]) {
      test(`${how}：松开鼠标选区就收回来，写在原来的光标那里（第 ${nth} 段）`, async ({
        page,
      }) => {
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await drag(page, nth);
        // 选区有一头在编辑器外面，中间隔着后面的整部稿件。
        expect(await ends(page)).toEqual([false, true]);
        await page.mouse.up();
        expect(await ends(page)).toEqual([true, true]);
        const before = await editor(page).locator("p").allTextContents();
        await write(page);
        await page.keyboard.insertText("，接着写");
        before[2] = `${words}，接着写${before[2]}`;
        await expect(editor(page).locator("p")).toHaveText(before);
        await expect(status(page)).toHaveText("已保存");
        expect(await saved(page, 0, 2)).toBe(before[2]);
        expect(errors).toEqual([]);
      });
    }

    test(`${how}：鼠标还没松开，也写在原来的光标那里`, async ({ page }) => {
      await drag(page, 5);
      const before = await editor(page).locator("p").allTextContents();
      await write(page);
      before[2] = `${words}${before[2]}`;
      await expect(editor(page).locator("p")).toHaveText(before);
    });
  }
});
