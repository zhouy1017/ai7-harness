import { expect, type Page, test } from "@playwright/test";
import {
  button,
  kept,
  linked,
  notice,
  open,
  openBook,
  status,
} from "./support";

// 一部稿件分好几页读，几页同时要。中间不管出什么事，装上来的都要和服务里的一字不差。

/** 眼前这本书的字，和服务里乙书的字。 */
const both = (page: Page) =>
  page.evaluate(() => ({
    here: window.app
      .current!.editor!.paragraphs()
      .map(({ id, text }) => `${id} ${text}`),
    there: window.library.books[1]!.paragraphs.map(
      ({ id, text }) => `${id} ${text}`,
    ),
  }));

/** 每页给得不一样多，路上走得有快有慢，后要的可能先到。 */
const uneven = (page: Page) =>
  page.evaluate(() => {
    window.library.pages.length = 0;
    window.library.together = 0;
    window.library.page = (skip) => ({
      count: 4 + ((skip * 7) % 11),
      ms: 5 + ((skip * 13) % 60),
    });
  });

test.beforeEach(async ({ page }) => {
  await open(page);
  await uneven(page);
});

test("几页同时要，到得有先有后、有多有少，拼出来一字不差", async ({ page }) => {
  await openBook(page, "乙书");
  const { here, there } = await both(page);
  expect(here).toEqual(there);
  const { together, pages } = await page.evaluate(() => ({
    together: window.library.together,
    pages: window.library.pages.length,
  }));
  expect(together).toBeGreaterThan(1);
  // 给得少的只补要差的那几段，不会一段一段地要。
  expect(pages).toBeLessThan(40);
});

test("剩下的一页装得下，就一次要完，不为猜得保守多要一趟", async ({ page }) => {
  await page.evaluate(() => (window.library.page = () => ({ count: 60 })));
  await openBook(page, "乙书");
  const { here, there } = await both(page);
  expect(here).toEqual(there);
  expect(await page.evaluate(() => window.library.pages)).toEqual([0, 60]);
});

test("读到一半别处改了，从头再读，不把新旧拼在一起", async ({ page }) => {
  await page.evaluate(() => {
    const { library } = window;
    library.onPage = (skip) => {
      if (skip < 50) return;
      library.onPage = () => {};
      // 前面读过的和后面没读的各改一段：拼在一起就是哪一版都没有的稿子。
      library.elsewhere(1, 2, "改过的前面一段");
      library.elsewhere(1, 110, "改过的后面一段");
    };
  });
  await openBook(page, "乙书");
  const { here, there } = await both(page);
  expect(there[2]).toContain("改过的前面一段");
  expect(here).toEqual(there);
});

test("读到一半断了，重连上的库字不一样、版本号碰巧一样，从头再读", async ({
  page,
}) => {
  await page.evaluate(() => {
    const { library } = window;
    library.onPage = (skip) => {
      if (skip < 50) return;
      library.onPage = () => {};
      library.page = () => ({ count: 9 });
      library.hold("manuscript.paragraphs");
      setTimeout(() => {
        library.goAway();
        library.restored(1, { 2: "备份里的前面一段" }, (all) =>
          all.splice(90, 5),
        );
        library.release("manuscript.paragraphs");
        setTimeout(() => library.comeBack(), 100);
      }, 100);
    };
  });
  await button(page, "书库").click();
  await button(page, "乙书").click();
  await linked(page);
  await expect(status(page)).toHaveText("已保存");
  const { here, there } = await both(page);
  expect(there).toHaveLength(115);
  expect(here).toEqual(there);
  await expect(notice(page)).toBeHidden();
});

test("读到一半书放掉了，不再接着要，也不报错；再打开是完整的", async ({
  page,
}) => {
  const wrong: string[] = [];
  page.on("pageerror", ({ message }) => wrong.push(message));
  await page.evaluate(() => {
    const { library } = window;
    library.onPage = (skip) => {
      if (skip < 50) return;
      library.onPage = () => {};
      library.hold("manuscript.paragraphs", { answered: true });
    };
  });
  await button(page, "书库").click();
  await button(page, "乙书").click();
  // 等还在路上的都到了，剩下的扣着。
  await expect
    .poll(() => page.evaluate(() => Math.max(...window.library.pages)))
    .toBeGreaterThanOrEqual(50);
  await page.waitForTimeout(200);
  await button(page, "书库").click();
  await page.evaluate(() => window.app.session("book-1" as never)!.destroy());
  const before = await page.evaluate(() => window.library.pages.length);
  await page.evaluate(() => window.library.release("manuscript.paragraphs"));
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.library.pages.length)).toBe(before);
  expect(await page.evaluate(() => window.app.release("book-1" as never))).toBe(
    true,
  );
  expect(await kept(page)).not.toContain("乙书");
  await openBook(page, "乙书");
  const { here, there } = await both(page);
  expect(here).toEqual(there);
  expect(wrong).toEqual([]);
});
