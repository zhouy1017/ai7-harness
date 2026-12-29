// 书库几组测试共用的：打开整个界面到书库页，假服务里摆好书目、备份包和合并结果。
import { expect, type Page } from "@playwright/test";
import { disk } from "../keepalive/support";

export const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
/** 看完新换上来的话再点：鼠标先挪开。同一处紧跟着的第二下算连点，页面不理。 */
export const lookFirst = (page: Page) => page.mouse.move(0, 0);
export const shelfOf = (page: Page) => page.locator(".ai7-library");

/** 发给服务的请求，只看名字是 `name` 的。 */
export const sent = (page: Page, name: string) =>
  page.evaluate(
    (name) =>
      window.fake.calls
        .filter((call) => call.op.name === name)
        .map((call) => (call.op as { params?: unknown }).params),
    name,
  );

/** 打开整个界面，到书库页。`before` 在页面里、假服务接上以前做。 */
export async function openLibrary(page: Page, before?: () => void) {
  if (before) {
    await page.addInitScript(`window.prepare = ${before.toString()};`);
  }
  await page.addInitScript(() => {
    window.beforeOpen = (fake) => {
      const none = () => ({ items: [], unreadable: [], next: null });
      fake.on("library.series", none);
      fake.on("library.credits", none);
      fake.on("library.people", none);
      fake.on("legacy.find", () => ({ found: null, unfinished: null }));
      (window as { prepare?: () => void }).prepare?.();
    };
  });
  await page.goto("/tests/support/app.html");
  await expect(page.getByRole("button", { name: "书库" })).toBeVisible();
  await button(page, "书库").click();
}

/** 眼前这本书手里只有一样没落定：排着的一步，或者本机没记下来的批注。没存的字一个也没有。 */
export const ONLY: Record<string, (page: Page) => Promise<void>> = {
  排着的一步: async (page) => {
    await page.evaluate(() => {
      window.fake.on("manuscript.history", () => ({ undo: null, redo: null }));
      window.fake.hold("manuscript.history");
    });
    await button(page, "撤销").click();
    await expect
      .poll(() =>
        page.evaluate(() => window.app.current!.unsettled.steps.length),
      )
      .toBe(1);
  },
  没记下来的批注: async (page) => {
    await disk(page, { fail: "写到一半的批注" });
    await button(page, "批注").click();
    await page.locator(".ai7-editor:visible p").nth(1).click();
    await button(page, "加批注").click();
    await page
      .getByRole("textbox", { name: "批注内容" })
      .fill("写到一半的批注");
    await expect
      .poll(() => page.evaluate(() => window.app.current!.unsettled.cards))
      .toBe("lost");
    expect(await page.evaluate(() => window.app.current!.unsaved)).toBe(false);
  },
};

/** 恢复、合并、导入、删书以前拦下来，说的都是这几样。 */
export const HELD = "还有没存好的文字、批注或还没做完的一步";

/**
 * 渡口的书目和删掉、找回、改名都照真服务的样子应。不发变了的通知：这几条测的是服务写完就没了，
 * 通知也送不到；页面办成以后自己会重读。
 */
export function writable() {
  const removed = new Set<string>();
  const people = [{ person: "p1" as never, name: "周安", role: "author" }];
  window.fake.on("library.books", ({ shelf }) => ({
    items: window.fake.books
      .map(({ summary }) => summary)
      .filter(({ id }) => removed.has(id) === (shelf === "removed")),
    unreadable: [],
    next: null,
  }));
  window.fake.on("library.book", ({ book }) => ({
    summary: window.fake.books.find(({ summary }) => summary.id === book)!
      .summary,
    people: people as never,
    credits: null,
    created_at: 0,
  }));
  window.fake.on("library.removal", () => ({
    rounds: 1,
    versions: 1,
    marks: 0,
    open_marks: 0,
    series_name: null,
  }));
  window.fake.on("library.change_book", ({ book, info }) => {
    window.fake.books.find(({ summary }) => summary.id === book)!.summary.info =
      info;
    window.fake.change("catalog", null, false);
  });
  window.fake.on("library.rename_person", ({ name }) => {
    people[0]!.name = name;
    window.fake.change("catalog", null, false);
  });
  window.fake.on("library.shelve_book", ({ book, shelf }) => {
    if (shelf === "removed") removed.add(book);
    else removed.delete(book);
    window.fake.change("catalog", null, false);
  });
}

export type Written =
  "library.change_book" | "library.rename_person" | "library.shelve_book";

/** 写下了（`landed`）或者没写，回话没送到，服务没了、又起一个新的。 */
export async function cutOff(
  page: Page,
  name: Written,
  start: () => Promise<void>,
  { landed = true } = {},
): Promise<void> {
  await page.evaluate(
    ([name, landed]) => window.fake.hold(name, { answered: landed }),
    [name, landed] as const,
  );
  const asked = (await sent(page, name)).length;
  await start();
  await expect
    .poll(async () => (await sent(page, name)).length)
    .toBe(asked + 1);
  const before = (await sent(page, "system.status")).length;
  await page.evaluate(() => window.fake.disconnect());
  await expect
    .poll(async () => (await sent(page, "system.status")).length)
    .toBeGreaterThan(before);
  await page.evaluate((name) => window.fake.release(name), name);
}

export const notice = (page: Page) => page.locator(".ai7-notice");

/** 发过的几次写入各用的什么号。 */
export const writeIds = (page: Page, name: Written) =>
  page.evaluate(
    (name) =>
      window.fake.calls.flatMap((call) =>
        call.mode === "write" && call.op.name === name ? [call.write_id] : [],
      ),
    name,
  );

export async function remove(page: Page) {
  await button(page, "《渡口》的书目").click();
  await button(page, "删掉这本书").click();
  await expect(button(page, "确认删掉")).toBeVisible();
}

export const DETAILS = "《渡口》的书目资料还没有存好";
export const close = (page: Page) =>
  page.evaluate(() => window.fake.askToClose());
export const answers = (page: Page, all: boolean[]) =>
  expect
    .poll(() => page.evaluate(() => window.fake.closeAnswers), {
      timeout: 9000,
    })
    .toEqual(all);

export async function retitleUnsaved(page: Page): Promise<void> {
  await openLibrary(page, writable);
  await button(page, "《渡口》的书目").click();
  await page.getByLabel("书名").fill("渡口故人");
}

export const infoOf = (page: Page, nth: number) =>
  page.evaluate((nth) => window.fake.books[nth]!.summary.info, nth);
