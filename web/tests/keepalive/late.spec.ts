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
  disk,
  drafts,
  kept,
  line,
  linked,
  notice,
  open,
  openBook,
  order,
  puts,
  reopen,
  reply,
  saved,
  status,
  stored,
  written,
} from "./support";

// 本机写得慢、写不成的时候：页面说的要和本机实际记着的一样。

const SAFE = "这台电脑上记着";
const LOST = "没有记下来";
/** 光等着写完就要二十来秒的那几条，忙的电脑上 30 秒不够整条用例跑完。 */
const LONG_MS = 60_000;

/** 点到第 `nth` 段开头打几个字。 */
async function type(page: Page, nth: number, words: string): Promise<void> {
  await caret(page, nth);
  await page.keyboard.type(words);
}

const close = (page: Page) => page.evaluate(() => window.library.askToClose());

/** 本机记着的带这几个字的那一份，依据哪一版。0 是说不准。 */
const baseOf = async (page: Page, words: string) =>
  (await stored(page))
    .filter((one) => JSON.stringify(one).includes(words))
    .map((one) => (one as { edit: { base: number } }).edit.base);

/** 等手头这一笔写完。软件是写完一笔才开下一笔的。 */
const finished = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const asked = indexedDB.open("ai7-drafts", 1);
        asked.onsuccess = () => {
          const done = asked.result.transaction("drafts", "readwrite");
          done.oncomplete = () => {
            asked.result.close();
            resolve();
          };
        };
      }),
  );

/** 排着的写都做完了：连着一小会儿没有新的开始。先装 `disk`。 */
async function idle(page: Page): Promise<void> {
  for (;;) {
    const before = await puts(page);
    await finished(page);
    await page.waitForTimeout(500);
    if ((await puts(page)) === before) return;
  }
}

test.beforeEach(async ({ page }) => {
  await open(page);
});

test("批注：头一次写本机用了 1.7 秒，写成以后照样能先关，下次还在", async ({
  page,
}) => {
  await disk(page, { ms: 1700 });
  await begin(page, "写到一半");
  await written(page, "写到一半");
  await idle(page);
  await close(page);
  await expect(notice(page)).toContainText(SAFE);
  await button(page, "先关，下次接着写").click();
  await reopen(page);
  await expect(box(page)).toHaveValue("写到一半");
  expect(await added(page)).toHaveLength(0);
  await button(page, "记下").click();
  await expect.poll(() => added(page)).toHaveLength(1);
});

test("批注：旧的写成了、又接着写的没写成，不能说记着", async ({ page }) => {
  await disk(page, { ms: 1700 });
  await begin(page, "头一遍");
  // 头一次正在写；下一次带着这几个字的写不成。
  await expect
    .poll(() => page.evaluate(() => window.writing))
    .toContain("头一遍");
  await disk(page, { ms: 1700, fail: "又接着写的" });
  await box(page).fill("头一遍，又接着写的");
  await idle(page);
  await close(page);
  await expect(notice(page)).toContainText(LOST);
  await expect(button(page, "先关，下次接着写")).toBeHidden();
  await reopen(page);
  await expect(box(page)).toHaveValue("头一遍");
});

test("批注：写成的消息到的时候已经交给服务了，只交一次，本机清掉", async ({
  page,
}) => {
  await disk(page, { ms: 1700 });
  await begin(page, "交出去的");
  await button(page, "记下").click();
  await expect.poll(() => added(page)).toHaveLength(1);
  await idle(page);
  await expect.poll(() => drafts(page)).toBe(0);
  await expect(box(page)).toBeHidden();
  await close(page);
  await expect
    .poll(() => page.evaluate(() => window.library.closeAnswers))
    .toEqual([true]);
});

/** 只有头一笔慢 1.7 秒：等它开始写了，后面的就不慢了。 */
async function firstSlow(page: Page, words: string): Promise<void> {
  await expect.poll(() => page.evaluate(() => window.writing)).toContain(words);
  await disk(page, {});
}

test("批注：头一次写得慢，交了又接着写，记着的不能说没有", async ({ page }) => {
  await disk(page, { ms: 1700 });
  await begin(page, "头一条");
  await firstSlow(page, "头一条");
  await button(page, "记下").click();
  // 交给服务要等头一笔先答，约 1 秒。过一会儿再改写：让位的那一份到清掉以后才答没记成。
  await page.waitForTimeout(300);
  await box(page).fill("第二条，还没写完");
  await expect.poll(() => added(page)).toHaveLength(1);
  await written(page, "第二条，还没写完");
  await idle(page);
  await close(page);
  await expect(notice(page)).toContainText(SAFE);
  expect(await added(page)).toHaveLength(1);
  await button(page, "先关，下次接着写").click();
  await reopen(page);
  await expect(box(page)).toHaveValue("第二条，还没写完");
});

test("批注：头一次写得慢就取消了，后来在别处写的照样说记着", async ({
  page,
}) => {
  await disk(page, { ms: 1700 });
  await begin(page, "不写了");
  await firstSlow(page, "不写了");
  await button(page, "取消").click();
  await idle(page);
  await beginReply(page, "别处写的");
  await written(page, "别处写的");
  await idle(page);
  await close(page);
  await expect(notice(page)).toContainText(SAFE);
  await button(page, "先关，下次接着写").click();
  await reopen(page);
  await expect(reply(page)).toHaveValue("别处写的");
  expect(await added(page)).toHaveLength(0);
});

test("批注：一直写不成，不给先关，重开就没有了", async ({ page }) => {
  // 过了 1 秒先答了，后来才知道没写成：不能改口。
  await disk(page, { ms: 1700, fail: "" });
  await begin(page, "记不下的");
  await idle(page);
  await close(page);
  await expect(notice(page)).toContainText(LOST);
  await expect(button(page, "先关，下次接着写")).toBeHidden();
  await reopen(page);
  await expect(status(page)).toHaveText("已保存");
  await expect(box(page)).toBeHidden();
  expect(await added(page)).toHaveLength(0);
});

test("批注：说了不要又先不关，旧的那次这时才写完，不能说记着", async ({
  page,
}) => {
  test.setTimeout(LONG_MS);
  // 写得比关窗口等清的 5 秒还久。
  await disk(page, { ms: 9000 });
  await begin(page, "写到一半");
  await close(page);
  await button(page, "不要这些字，直接关").click();
  await expect(notice(page)).toContainText("还没有清掉", { timeout: 10_000 });
  await button(page, "先不关").click();
  await disk(page, { ms: 4000 });
  // 旧的写完了、清掉了，刚开始重记：这时本机没有。
  await expect.poll(() => puts(page), { timeout: 10_000 }).toBe(2);
  await close(page);
  await expect(notice(page)).toContainText(LOST);
  await expect(button(page, "先关，下次接着写")).toBeHidden();
  // 重记的写成了才算。
  await idle(page);
  await button(page, "回去接着写").click();
  await close(page);
  await expect(notice(page)).toContainText(SAFE);
  await button(page, "先关，下次接着写").click();
  await reopen(page);
  await expect(box(page)).toHaveValue("写到一半");
});

test("正文：说了不要又先不关，旧的那次这时才写完，不能改口说记着", async ({
  page,
}) => {
  test.setTimeout(LONG_MS);
  await away(page);
  // 断着时关窗口要先等 3 秒，再等清 5 秒，到那时前两笔都要还没写完。
  await disk(page, { ms: 11_000 });
  await caret(page, 1);
  // 一次放进去，等说了没记下才关：先是还在打的那一笔，再是交出来的那一笔，电脑再忙也是这两笔。
  await page.keyboard.insertText("说不要的字");
  await expect.poll(() => puts(page)).toBe(1);
  await disk(page, { ms: 4000 });
  await expect(notice(page)).toContainText(LOST);
  await close(page);
  await button(page, "不保存，直接关").click();
  await expect(notice(page)).toContainText("还没有清掉", { timeout: 10_000 });
  await button(page, "先不关").click();
  // 旧的都写完了、清掉了，刚开始重记：这时本机没有。
  await expect.poll(() => puts(page), { timeout: 20_000 }).toBe(3);
  await expect(notice(page)).toContainText(LOST);
  // 重记的写成了，才改口。
  await expect(notice(page)).toContainText(SAFE, { timeout: 10_000 });
  await idle(page);
  await reopen(page);
  await expect.poll(() => saved(page, 0, 1)).toMatch(/^说不要的字甲书/);
});

test("正文：说了不要又先不关，重记的马上就写成了，提示也跟着改口", async ({
  page,
}) => {
  test.setTimeout(LONG_MS);
  await away(page);
  // 说完“还没有清掉”，旧的才写完、清掉。
  await disk(page, { ms: 11_000 });
  await type(page, 1, "说不要的字");
  await close(page);
  await button(page, "不保存，直接关").click();
  await expect(notice(page)).toContainText("还没有清掉", { timeout: 10_000 });
  await disk(page, {});
  await idle(page);
  await expect.poll(() => drafts(page)).toBe(0);
  // 重记的不用排队，不到 1 秒就写成。
  await button(page, "先不关").click();
  await written(page, "说不要的字");
  await expect(notice(page)).toContainText(SAFE);
  await reopen(page);
  await expect.poll(() => saved(page, 0, 1)).toMatch(/^说不要的字甲书/);
  expect(await commits(page)).toHaveLength(1);
});

test("正文：断着时头一次写本机用了 1.7 秒，写成了提示跟着改口", async ({
  page,
}) => {
  await away(page);
  await disk(page, { ms: 1700 });
  await type(page, 1, "慢慢存的字");
  await expect(notice(page)).toContainText(LOST);
  await expect(notice(page)).toContainText(SAFE, { timeout: 15_000 });
  await idle(page);
  await reopen(page);
  await expect.poll(() => saved(page, 0, 1)).toMatch(/^慢慢存的字甲书/);
  expect(await commits(page)).toHaveLength(1);
});

test("正文：写得慢的那一份写成以后，后面的照先后接得上", async ({ page }) => {
  await away(page);
  await disk(page, { ms: 1700 });
  await type(page, 1, "慢的那份");
  await expect(notice(page)).toContainText(LOST);
  await expect(notice(page)).toContainText(SAFE, { timeout: 15_000 });
  await disk(page, {});
  await type(page, 3, "后面这份");
  await written(page, "后面这份");
  await idle(page);
  expect(await baseOf(page, "后面这份")).not.toContain(0);
  await reopen(page);
  await expect.poll(() => saved(page, 0, 3)).toMatch(/^后面这份甲书/);
  expect(await saved(page, 0, 1)).toMatch(/^慢的那份甲书/);
  expect(await commits(page)).toHaveLength(2);
});

test("正文：第一份没写成、第二份写成，重开按段合，只少没记下的那一份", async ({
  page,
}) => {
  await away(page);
  await disk(page, { fail: "头一份" });
  await type(page, 1, "头一份");
  await expect(notice(page)).toContainText(LOST);
  await type(page, 3, "第二份");
  await written(page, "第二份");
  await idle(page);
  // 排在前面的那份真的缺了，它才算接不上。
  expect(await baseOf(page, "第二份")).toEqual([0]);
  await expect(notice(page)).toContainText(LOST);
  await reopen(page);
  await expect.poll(() => saved(page, 0, 3)).toMatch(/^第二份甲书/);
  expect(await saved(page, 0, 1)).toMatch(/^甲书/);
  expect(await commits(page)).toHaveLength(1);
});

test("正文：没写成的那一份交进服务以后，后面的不再算接不上", async ({
  page,
}) => {
  await away(page);
  await disk(page, { fail: "头一份" });
  await type(page, 1, "头一份");
  await expect(notice(page)).toContainText(LOST);
  await order(page, "comeBack");
  await linked(page);
  await expect(status(page)).toHaveText("已保存");
  expect(await commits(page)).toHaveLength(1);
  await away(page);
  await type(page, 3, "第三份");
  await written(page, "第三份");
  await idle(page);
  await expect(notice(page)).toContainText(SAFE);
  expect(await baseOf(page, "第三份")).not.toContain(0);
});

test("正文：又接着写的那一份没写成，旧的写成了也不能说记着", async ({
  page,
}) => {
  await away(page);
  await disk(page, { ms: 1700, fail: "后写的" });
  await type(page, 1, "先写的");
  await page.waitForTimeout(600);
  await type(page, 3, "后写的");
  await idle(page);
  await expect(notice(page)).toContainText(LOST);
  await reopen(page);
  await expect.poll(() => saved(page, 0, 1)).toMatch(/^先写的甲书/);
  expect(await saved(page, 0, 3)).toMatch(/^甲书/);
});

/** 页面自己报的错。 */
function errors(page: Page): string[] {
  const all: string[] = [];
  page.on("pageerror", (error) => all.push(error.message));
  return all;
}

test("正文：写成的消息到的时候已经交给服务、书也放掉了，只交一次", async ({
  page,
}) => {
  const wrong = errors(page);
  await disk(page, { ms: 2000 });
  await type(page, 1, "先交出去的");
  await expect.poll(() => commits(page), { timeout: 15_000 }).toHaveLength(1);
  await expect(status(page)).toHaveText("已保存");
  await button(page, "书库").click();
  expect(await page.evaluate(() => window.app.release("book-0" as never))).toBe(
    true,
  );
  expect(await kept(page)).not.toContain("甲书");
  await idle(page);
  await expect.poll(() => drafts(page)).toBe(0);
  await expect(notice(page)).toBeHidden();
  await openBook(page, "甲书");
  await expect(line(page, 1)).toContainText("先交出去的甲书");
  expect(await commits(page)).toHaveLength(1);
  expect(wrong).toEqual([]);
});

test("正文：一直写不成，说没有记下来，重开就没有了", async ({ page }) => {
  await away(page);
  await disk(page, { ms: 1700, fail: "" });
  await type(page, 1, "记不下的字");
  await expect(notice(page)).toContainText(LOST);
  await idle(page);
  await expect(notice(page)).toContainText(LOST);
  await reopen(page);
  await expect(status(page)).toHaveText("已保存");
  await expect(line(page, 1)).not.toContainText("记不下的字");
  expect(await commits(page)).toHaveLength(0);
});
