import { expect, type Page } from "@playwright/test";

export const status = (page: Page) => page.getByRole("status");
export const notice = (page: Page) => page.getByRole("alert");
export const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
export const editor = (page: Page) => page.locator(".ai7-editor:visible");
/** 眼前这本书的第几段。 */
export const line = (page: Page, nth: number) =>
  editor(page).locator("p").nth(nth);
export const title = (page: Page) => page.locator(".ai7-bar h1");

export async function open(page: Page, query = ""): Promise<void> {
  await page.goto(`/tests/keepalive/page.html${query}`);
  await expect(status(page)).toHaveText("已保存");
  await page.evaluate(() => document.fonts.ready);
}

/** 窗口没了，再打开一个。不用刷新：刷新时浏览器自己会滚回原处，新开的窗口不会。 */
export async function reopen(page: Page): Promise<void> {
  const here = page.url();
  await page.goto("about:blank");
  await page.goto(here);
}

/** 从书库打开这一本，等它装好。 */
export async function openBook(page: Page, name: string): Promise<void> {
  await button(page, "书库").click();
  await button(page, name).click();
  await expect(title(page)).toHaveText(name);
  await expect(editor(page)).toBeVisible();
}

/** 点到这一段的开头，接着能打字。 */
export async function caret(page: Page, nth: number): Promise<void> {
  // 刚聚焦的 200 毫秒里光标跑到全文开头，编辑器会当成浏览器的毛病改回去。
  await editor(page).focus();
  await page.waitForTimeout(220);
  await line(page, nth).click({ position: { x: 1, y: 12 } });
  await expect
    .poll(() => page.evaluate(() => getSelection()?.anchorOffset))
    .toBe(0);
}

/** 从第几次请求起，读了哪些。 */
export const reads = (page: Page, from: number) =>
  page.evaluate(
    (from) =>
      window.library.calls
        .slice(from)
        .filter(({ mode }) => mode === "read")
        .map(({ op }) => op.name),
    from,
  );
export const asked = (page: Page) =>
  page.evaluate(() => window.library.calls.length);

/** 打开一本书以后，标记的计数和眼前的标记比“已保存”晚一点才去读。等它们都问过了，再取数请求的起点。 */
export async function quiet(page: Page): Promise<void> {
  const manuscript = await page.evaluate(
    () => window.app.current!.book.value.manuscript,
  );
  await expect
    .poll(() =>
      page.evaluate(
        (manuscript) =>
          window.library.calls.some(
            ({ op }) =>
              op.name === "marks.page" && op.params.manuscript === manuscript,
          ),
        manuscript,
      ),
    )
    .toBe(true);
  await painted(page);
}

/** 等整整一帧画完。 */
export const painted = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      ),
  );

/** 服务里这本书这一段的字。 */
export const saved = (page: Page, book: number, nth: number) =>
  page.evaluate(([book, nth]) => window.library.textOf(book, nth), [
    book,
    nth,
  ] as const);

/** 服务收下的改字，按先后。认出是收过的，不在里面。 */
export const commits = (page: Page) =>
  page.evaluate(() => window.library.commits);

/** 交过的写号，按先后，补交的也在。 */
export const sent = (page: Page) =>
  page.evaluate(() =>
    window.library.calls.flatMap((call) =>
      call.mode === "write" ? [call.write_id] : [],
    ),
  );

/** 本机现在存着几份草稿。 */
export const stored = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<unknown[]>((resolve) => {
        const asked = indexedDB.open("ai7-drafts", 1);
        asked.onsuccess = () => {
          const read = asked.result
            .transaction("drafts")
            .objectStore("drafts")
            .getAll();
          read.onsuccess = () => {
            asked.result.close();
            resolve(read.result);
          };
        };
      }),
  );
export const drafts = async (page: Page) => (await stored(page)).length;
/** 等到这几个字真的记在本机了。只数有几份不够：份数先到，后打的字还没有写进去。 */
export const written = (page: Page, words: string) =>
  expect.poll(async () => JSON.stringify(await stored(page))).toContain(words);

/** 哪几本书的页面还留着。 */
export const kept = (page: Page) =>
  page.evaluate(() =>
    window.library.books
      .filter(({ summary }) => window.app.session(summary.id))
      .map(({ summary }) => summary.info.title),
  );

/** 往后本机每存一次都慢这么久，和真的慢盘一样，事务拖着不完。`window.storedAt` 记最近一次存完的时候。 */
export const slowDisk = (page: Page, ms: number) =>
  page.evaluate((ms) => {
    const { put } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.put = function (...asked) {
      const until = performance.now() + ms;
      const wait = (): void => {
        if (performance.now() >= until) return;
        this.count().onsuccess = wait;
      };
      wait();
      this.transaction.addEventListener("complete", () => {
        window.storedAt = performance.now();
      });
      return put.apply(this, asked);
    };
  }, ms);

/**
 * 往后本机每写一样，拖 `ms` 这么久；记的东西里带着 `fail` 这几个字的，拖完了写不进去。
 * 轮到写的时候看的是最近一次的吩咐；`fail` 是空串就什么都写不进去。`held` 是一直拖着，等到再吩咐一次
 * 才写完：要看“写了 1 秒还没有结果”那一段时用它，不靠掐时间。
 */
export const disk = (
  page: Page,
  how: { ms?: number; fail?: string; held?: boolean },
) =>
  page.evaluate((how) => {
    type Patched = typeof IDBObjectStore.prototype & {
      real?: IDBObjectStore["put"];
      how?: typeof how;
    };
    const store = IDBObjectStore.prototype as Patched;
    store.how = how;
    if (store.real) return;
    const real = (store.real = store.put);
    store.put = function (...asked) {
      const mine = store.how!;
      const { ms = 0, fail, held } = mine;
      const failing =
        fail !== undefined && JSON.stringify(asked[0]).includes(fail);
      const until = performance.now() + ms;
      window.writing = JSON.stringify(asked[0]);
      window.puts = (window.puts ?? 0) + 1;
      const done = real.apply(this, asked);
      const wait = (): void => {
        if (held ? store.how === mine : performance.now() < until) {
          this.count().onsuccess = wait;
        } else if (failing) this.transaction.abort();
      };
      wait();
      return done;
    };
  }, how);

/** 本机清的时候慢这么久，做成了才算完。 */
export const slowClear = (page: Page, ms: number) =>
  page.evaluate((ms) => {
    const real = IDBObjectStore.prototype.delete;
    IDBObjectStore.prototype.delete = function (key) {
      IDBObjectStore.prototype.delete = real;
      const until = performance.now() + ms;
      const wait = (): void => {
        if (performance.now() < until) this.count().onsuccess = wait;
      };
      wait();
      return real.call(this, key);
    };
  }, ms);
/** 等到手头打的都收下了，这本书的字和批注在本机是这个样子。 */
export const settledAs = (page: Page, kept: "stored" | "lost") =>
  expect
    .poll(() =>
      page.evaluate(() => {
        const { editor, kept } = window.app.current!;
        return editor!.hasPending ? "pending" : kept;
      }),
    )
    .toBe(kept);

/** 装了 `disk` 以后，本机开始写过几样。 */
export const puts = (page: Page) => page.evaluate(() => window.puts ?? 0);

/** 用输入法打字：`write` 是还没选定的，`choose` 是选定了。 */
export async function composing(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  return {
    write: (text: string) =>
      cdp.send("Input.imeSetComposition", {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      }),
    choose: (text: string) => cdp.send("Input.insertText", { text }),
  };
}

export const order = (page: Page, what: "goAway" | "comeBack" | "stop") =>
  page.evaluate((what) => window.library[what](), what);
/** 断开了，页面也知道了。 */
export const away = async (page: Page) => {
  await order(page, "goAway");
  await expect
    .poll(() => page.evaluate(() => window.app.link.value.state))
    .toBe("interrupted");
};
export const linked = (page: Page) =>
  expect
    .poll(() => page.evaluate(() => window.app.link.value.state))
    .toBe("ready");

/** 页面进程没了，换一个新的窗口。 */
export async function crash(page: Page): Promise<Page> {
  const context = page.context();
  // 不用 Page.crash：它要先写崩溃记录，机器忙时十几秒才算崩。
  const crashed = page.waitForEvent("crash");
  void page.goto("chrome://kill").catch(() => {});
  await crashed;
  await page.close();
  const next = await context.newPage();
  await next.goto("/tests/keepalive/page.html");
  return next;
}

/** 做完 `act` 等到答应关窗口，页面就停在那一刻没了，再打开一个。没有答应就等不到。 */
export async function gone(
  page: Page,
  act: () => Promise<unknown>,
): Promise<Page> {
  await page.evaluate(() => (window.library.endsOnClose = true));
  const ended = page.waitForEvent("console", {
    predicate: (one) => one.text() === "窗口没了",
    timeout: 15_000,
  });
  // 页面停住以后，点它的那一下也等不到回音。
  void act().catch(() => {});
  await ended;
  // 停住的页面不理会 `crash` 的办法。直接关掉，它没来得及做的也都没有了。
  const context = page.context();
  await page.close();
  const next = await context.newPage();
  await next.goto("/tests/keepalive/page.html");
  return next;
}

/** 另存出来的文件，最近的那一份在最后。 */
export const files = (page: Page) => page.evaluate(() => window.library.saved);

export const box = (page: Page) =>
  page.getByRole("textbox", { name: "批注内容" });
export const reply = (page: Page) =>
  page.getByRole("textbox", { name: "回复内容" });
/** 服务收下的新批注，和对批注做的事。 */
export const added = (page: Page) => page.evaluate(() => window.library.added);
export const handled = (page: Page) =>
  page.evaluate(() => window.library.handled);

/** 右栏没开就打开。 */
export async function rail(page: Page): Promise<void> {
  const add = button(page, "加批注");
  if (!(await add.isVisible())) await button(page, "批注").click();
  await expect(add).toBeVisible();
}

/** 选中这一段开头几个字。`count` 是 0 就只点一下。 */
export async function pick(page: Page, nth: number, count = 2): Promise<void> {
  await line(page, nth).click({ position: { x: 1, y: 12 } });
  for (let at = 0; at < count; at += 1) {
    await page.keyboard.press("Shift+ArrowRight");
  }
  await painted(page);
}

/** 选中第 2 段开头两个字，写一条没写完的批注。 */
export async function begin(page: Page, text = "这里要再查"): Promise<void> {
  await rail(page);
  await pick(page, 2);
  await button(page, "加批注").click();
  await box(page).fill(text);
}

/** 在作者的那条批注上写一句没写完的回复。 */
export async function beginReply(page: Page, text = "已经核过"): Promise<void> {
  await page.evaluate(() => window.library.comment(0, 1, "这里对吗"));
  await rail(page);
  await button(page, "回复").click();
  await reply(page).fill(text);
}
