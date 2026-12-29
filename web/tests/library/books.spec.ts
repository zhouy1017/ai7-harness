// 找书、书目、删掉和找回、新建。

import { expect, test } from "@playwright/test";
import { slowClear } from "../keepalive/support";
import { button, HELD, ONLY, openLibrary, sent, shelfOf } from "./open";

test("搜索和筛选一起交给服务，没找到时照实说", async ({ page }) => {
  await openLibrary(page, () => {
    const author = { by: "person", person: "p1" as never } as const;
    window.fake.on("library.credits", ({ role }) => ({
      items: role === "author" ? [{ who: author, name: "周安", books: 1 }] : [],
      unreadable: [],
      next: null,
    }));
    window.fake.on("library.books", ({ search }) => ({
      items: search ? [] : window.fake.books.map(({ summary }) => summary),
      unreadable: [],
      next: null,
    }));
  });
  const shelf = shelfOf(page);
  await expect(button(page, "渡口")).toBeVisible();
  await shelf.getByLabel("作者").selectOption({ label: "周安（1 本）" });
  await shelf.getByLabel("搜索").fill("没有这本");
  await expect(shelf.getByText("没有找到符合的书。")).toBeVisible();
  const asked = (await sent(page, "library.books")).at(-1);
  expect(asked).toMatchObject({
    search: "没有这本",
    filter: { author: { by: "person", person: "p1" } },
  });
});

test("书库的样式不碰稿件页的查找栏：勾选框还是勾选框那么大", async ({
  page,
}) => {
  await openLibrary(page);
  await expect(shelfOf(page)).toBeVisible();
  const width = await page.evaluate(() => {
    const bar = document.createElement("div");
    bar.className = "ai7-find";
    bar.innerHTML = '<label><input type="checkbox" />分大小写</label>';
    document.body.append(bar);
    return bar.querySelector("input")!.offsetWidth;
  });
  expect(width).toBeLessThan(30);
});

test("书多时一页一页接着看；读不出来的只说那几条", async ({ page }) => {
  await openLibrary(page, () => {
    const [first, second] = window.fake.books;
    window.fake.on("library.books", ({ after }) =>
      after
        ? { items: [second!.summary], unreadable: [], next: null }
        : {
            items: [first!.summary],
            unreadable: ["坏的"],
            next: "下一页" as never,
          },
    );
  });
  const shelf = shelfOf(page);
  await expect(shelf.getByText("有 1 条记录读不出来")).toBeVisible();
  await expect(button(page, "渡口")).toBeHidden();
  await button(page, "显示更多").click();
  await expect(button(page, "渡口")).toBeVisible();
  await expect(button(page, "桂花巷")).toBeVisible();
});

test("书库是空的时候，给出从旧版导入和从备份恢复", async ({ page }) => {
  await openLibrary(page, () => {
    window.fake.on("library.books", () => ({
      items: [],
      unreadable: [],
      next: null,
    }));
  });
  await expect(shelfOf(page).getByText("还没有书。")).toBeVisible();
  await expect(button(page, "从旧版导入")).toBeVisible();
  await expect(button(page, "从备份恢复或合并")).toBeVisible();
});

/** 两本书的书目详情。 */
function withDetails() {
  window.fake.on("library.book", ({ book }) => ({
    summary: window.fake.books.find(({ summary }) => summary.id === book)!
      .summary,
    people: [],
    credits: null,
    created_at: 0,
  }));
  window.fake.on("library.removal", () => ({
    rounds: 2,
    versions: 3,
    marks: 5,
    open_marks: 1,
    series_name: null,
  }));
}

test("添一个和名单里同名的人，要自己点是哪一种", async ({ page }) => {
  await openLibrary(page, withDetails);
  await page.evaluate(() => {
    window.fake.on("library.people", () => ({
      items: [{ id: "old" as never, name: "周安", former_names: [], books: 2 }],
      unreadable: [],
      next: null,
    }));
    window.fake.on("library.change_book", () => {});
  });
  await button(page, "《渡口》的书目").click();
  await page.getByLabel("姓名").fill("周安");
  await expect(button(page, "选周安")).toBeVisible();
  await button(page, "新添一位叫周安的人").click();
  await button(page, "存好修改").click();
  await expect
    .poll(async () => (await sent(page, "library.change_book")).length)
    .toBe(1);
  const [change] = await sent(page, "library.change_book");
  const { people } = change as { people: { person: string; role: string }[] };
  expect(people).toHaveLength(1);
  expect(people[0]!.person).not.toBe("old");
  expect(people[0]!.role).toBe("author");
});

test("删书以前说清影响，删掉的能找回来", async ({ page }) => {
  await openLibrary(page, withDetails);
  await page.evaluate(() => {
    const removed = new Set<string>();
    window.fake.on("library.books", ({ shelf }) => ({
      items: window.fake.books
        .map(({ summary }) => summary)
        .filter(({ id }) => removed.has(id) === (shelf === "removed")),
      unreadable: [],
      next: null,
    }));
    window.fake.on("library.shelve_book", ({ book, shelf }) => {
      if (shelf === "removed") removed.add(book);
      else removed.delete(book);
      window.fake.change("catalog", null);
    });
  });
  await button(page, "《渡口》的书目").click();
  await button(page, "删掉这本书").click();
  await expect(page.getByText("2 稿、3 个版本、5 条批注")).toBeVisible();
  await expect(page.getByText("可以找回来")).toBeVisible();
  expect(await sent(page, "library.shelve_book")).toHaveLength(0);
  await button(page, "确认删掉").click();
  await expect(button(page, "《渡口》的书目")).toBeHidden();
  await button(page, "看删掉的书").click();
  await button(page, "找回《渡口》").click();
  await expect(shelfOf(page).getByText("没有删掉的书。")).toBeVisible();
  await button(page, "回到在用的书").click();
  await expect(button(page, "《渡口》的书目")).toBeVisible();
});

test("新建的书只给导入稿件；刷新以后还记得要导进哪本", async ({ page }) => {
  await openLibrary(page, () => {
    const second = window.fake.books[1]!;
    second.summary.paragraphs = 0;
    window.fake.on("library.book", () => ({
      summary: second.summary,
      people: [],
      credits: null,
      created_at: 0,
    }));
  });
  await button(page, "导入稿件").click();
  await expect(page.getByText("要不要导进《渡口》")).toBeVisible();
  await page.reload();
  await button(page, "书库").click();
  await expect(page.getByText("要不要导进《渡口》")).toBeVisible();
  await button(page, "返回书库").click();
  await expect(button(page, "从备份恢复或合并")).toBeVisible();
});

test("存书目时别处改过：填的留着，只说哪几栏变过", async ({ page }) => {
  await openLibrary(page);
  await page.evaluate(() => {
    const { fake } = window;
    const { summary } = fake.books[0]!;
    fake.on("library.book", () => ({
      summary: structuredClone(summary),
      people: [],
      credits: null,
      created_at: 0,
    }));
    let stale = true;
    fake.on("library.change_book", ({ info }) => {
      if (stale) {
        stale = false;
        summary.info.number = "别处填的书号";
        fake.change("catalog", null, false);
        throw window.failure(
          {
            code: "EDIT_STALE",
            reason: {
              kind: "catalog_changed",
              base: 1 as never,
              current: 2 as never,
            },
          },
          { next: "refresh_compare" },
        );
      }
      summary.info = info;
    });
  });
  await button(page, "《桂花巷》的书目").click();
  await page.getByLabel("书名").fill("桂花巷（修订）");
  await button(page, "存好修改").click();
  await expect(page.getByText("这几栏在别处变过：本社书号")).toBeVisible();
  await expect(page.getByLabel("书名")).toHaveValue("桂花巷（修订）");
  await expect(page.getByLabel("本社书号")).toHaveValue("别处填的书号");
  await button(page, "存好修改").click();
  await expect(button(page, "放弃修改")).toHaveCount(0);
  expect((await sent(page, "library.change_book")).at(-1)).toMatchObject({
    info: { title: "桂花巷（修订）", number: "别处填的书号" },
  });
});

test("只是字数在后台变了：不打扰，直接存好", async ({ page }) => {
  await openLibrary(page);
  await page.evaluate(() => {
    const { fake } = window;
    const { summary } = fake.books[0]!;
    fake.on("library.book", () => ({
      summary: structuredClone(summary),
      people: [],
      credits: null,
      created_at: 0,
    }));
    let stale = true;
    fake.on("library.change_book", ({ info }) => {
      if (stale) {
        stale = false;
        summary.characters = 1234;
        fake.change("catalog", null, false);
        throw window.failure(
          {
            code: "EDIT_STALE",
            reason: {
              kind: "catalog_changed",
              base: 1 as never,
              current: 2 as never,
            },
          },
          { next: "refresh_compare" },
        );
      }
      summary.info = info;
    });
  });
  await button(page, "《桂花巷》的书目").click();
  await page.getByLabel("书名").fill("新书名");
  await button(page, "存好修改").click();
  await expect
    .poll(async () => (await sent(page, "library.change_book")).length)
    .toBe(2);
  await expect(button(page, "放弃修改")).toHaveCount(0);
  await expect(page.getByText("在别处变过")).toHaveCount(0);
});

test("同一栏两边都改过：框里还是编辑填的，说出这一栏变过", async ({ page }) => {
  await openLibrary(page);
  await page.evaluate(() => {
    const { fake } = window;
    const { summary } = fake.books[0]!;
    fake.on("library.book", () => ({
      summary: structuredClone(summary),
      people: [],
      credits: null,
      created_at: 0,
    }));
    fake.on("library.change_book", () => {
      summary.info.title = "别处起的书名";
      fake.change("catalog", null, false);
      throw window.failure(
        {
          code: "EDIT_STALE",
          reason: {
            kind: "catalog_changed",
            base: 1 as never,
            current: 2 as never,
          },
        },
        { next: "refresh_compare" },
      );
    });
  });
  await button(page, "《桂花巷》的书目").click();
  await page.getByLabel("书名").fill("编辑填的书名");
  await button(page, "存好修改").click();
  await expect(page.getByText("这几栏在别处变过：书名")).toBeVisible();
  await expect(page.getByLabel("书名")).toHaveValue("编辑填的书名");
});

/**
 * 渡口的书目和删掉、找回、改名都照真服务的样子应。不发变了的通知：这几条测的是服务写完就没了，
 * 通知也送不到；页面办成以后自己会重读。
 */
function writable() {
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

type Written =
  "library.change_book" | "library.rename_person" | "library.shelve_book";

/** 写下了（`landed`）或者没写，回话没送到，服务没了、又起一个新的。 */
async function cutOff(
  page: Parameters<typeof openLibrary>[0],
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

const notice = (page: Parameters<typeof openLibrary>[0]) =>
  page.locator(".ai7-notice");

/** 发过的几次写入各用的什么号。 */
const writeIds = (page: Parameters<typeof openLibrary>[0], name: Written) =>
  page.evaluate(
    (name) =>
      window.fake.calls.flatMap((call) =>
        call.mode === "write" && call.op.name === name ? [call.write_id] : [],
      ),
    name,
  );

async function retitle(page: Parameters<typeof openLibrary>[0]) {
  await button(page, "《渡口》的书目").click();
  await page.getByLabel("书名").fill("渡口故人");
  await button(page, "存好修改").click();
}

for (const landed of [true, false]) {
  test(`改书目时断开（${landed ? "存上了" : "没存上"}）：查一下结果用同一个号，有结果就收`, async ({
    page,
  }) => {
    await openLibrary(page, writable);
    await cutOff(page, "library.change_book", () => retitle(page), { landed });
    await expect(notice(page)).toContainText("还不知道刚才的修改存上了没有");
    await button(page, "查一下结果").click();
    await expect(notice(page)).toBeHidden();
    await expect(button(page, "放弃修改")).toHaveCount(0);
    const [first, second] = await writeIds(page, "library.change_book");
    expect(second).toBe(first);
  });
}

test("断开后又改了几个字再查结果：后改的留着，能接着存", async ({ page }) => {
  await openLibrary(page, writable);
  await cutOff(page, "library.change_book", () => retitle(page), {
    landed: false,
  });
  await page.getByLabel("本社书号").fill("A-12");
  const info = () =>
    page.evaluate(
      () =>
        window.fake.books.find(({ summary }) =>
          summary.info.title.startsWith("渡口"),
        )!.summary.info,
    );
  const reads = (await sent(page, "library.book")).length;
  await button(page, "查一下结果").click();
  // 提示一点就收，说明不了什么。假服务写下了不发通知，页面再读书目，就是回话到了、存成了。
  await expect
    .poll(async () => (await sent(page, "library.book")).length)
    .toBeGreaterThan(reads);
  expect(await info()).toMatchObject({ title: "渡口故人", number: null });
  await expect(page.getByLabel("本社书号")).toHaveValue("A-12");
  await button(page, "存好修改").click();
  await expect.poll(info).toMatchObject({ title: "渡口故人", number: "A-12" });
});

test("改书目断开后又存成了：那句“还不知道”收走", async ({ page }) => {
  await openLibrary(page, writable);
  await cutOff(page, "library.change_book", () => retitle(page), {
    landed: false,
  });
  await expect(notice(page)).toContainText("还不知道刚才的修改存上了没有");
  await button(page, "存好修改").click();
  await expect(button(page, "存好修改")).toBeDisabled();
  await expect(notice(page)).toBeHidden();
});

for (const leave of ["放弃修改", "返回书库"]) {
  test(`改书目断开后点“${leave}”：查一下结果跟着收走，不再替编辑存`, async ({
    page,
  }) => {
    await openLibrary(page, writable);
    await cutOff(page, "library.change_book", () => retitle(page), {
      landed: false,
    });
    await expect(button(page, "查一下结果")).toBeVisible();
    await button(page, leave).click();
    await expect(notice(page)).toBeHidden();
  });
}

test("改书目时还没回话就返回书库，随后断开：照实说，不摆按钮", async ({
  page,
}) => {
  await openLibrary(page, writable);
  await page.evaluate(() => window.fake.hold("library.change_book"));
  await retitle(page);
  await button(page, "返回书库").click();
  await page.evaluate(() => window.fake.disconnect());
  await expect(notice(page)).toContainText("还不知道存上了没有");
  await expect(notice(page)).not.toContainText("查一下结果");
  await expect(button(page, "查一下结果")).toHaveCount(0);
});

test("改人名时断开：查一下结果有结果", async ({ page }) => {
  await openLibrary(page, writable);
  await button(page, "《渡口》的书目").click();
  await button(page, "给周安改名").click();
  await page.getByLabel("新名字").fill("周平");
  await cutOff(page, "library.rename_person", () =>
    button(page, "改名").click(),
  );
  await button(page, "查一下结果").click();
  await expect(notice(page)).toBeHidden();
  const [first, second] = await writeIds(page, "library.rename_person");
  expect(second).toBe(first);
});

async function remove(page: Parameters<typeof openLibrary>[0]) {
  await button(page, "《渡口》的书目").click();
  await button(page, "删掉这本书").click();
  await expect(button(page, "确认删掉")).toBeVisible();
}

test("删书时断开：查一下结果查到删掉了，回书库", async ({ page }) => {
  await openLibrary(page, writable);
  await remove(page);
  await cutOff(page, "library.shelve_book", () =>
    button(page, "确认删掉").click(),
  );
  await button(page, "查一下结果").click();
  await expect(notice(page)).toBeHidden();
  await expect(button(page, "《桂花巷》的书目")).toBeVisible();
  await expect(button(page, "《渡口》的书目")).toBeHidden();
});

test("删书时断开后说不删了：查一下结果收走", async ({ page }) => {
  await openLibrary(page, writable);
  await remove(page);
  await cutOff(
    page,
    "library.shelve_book",
    () => button(page, "确认删掉").click(),
    { landed: false },
  );
  await expect(button(page, "查一下结果")).toBeVisible();
  await button(page, "不删了").click();
  await expect(notice(page)).toBeHidden();
});

test("找回来时断开：查一下结果有结果", async ({ page }) => {
  await openLibrary(page, writable);
  await remove(page);
  await button(page, "确认删掉").click();
  await button(page, "看删掉的书").click();
  await cutOff(page, "library.shelve_book", () =>
    button(page, "找回《渡口》").click(),
  );
  await button(page, "查一下结果").click();
  await expect(notice(page)).toBeHidden();
  await expect(shelfOf(page).getByText("没有删掉的书。")).toBeVisible();
});

for (const [what, leave] of Object.entries(ONLY)) {
  test(`要删的书只有${what}：先说出来，不删`, async ({ page }) => {
    await openLibrary(page, writable);
    await page.evaluate(() => window.app.open(window.fake.books[1]!.summary));
    await expect(page.locator(".ai7-bar").getByRole("status")).toHaveText(
      "已保存",
    );
    await leave(page);
    await button(page, "书库").click();
    await remove(page);
    await button(page, "确认删掉").click();
    await expect(notice(page)).toContainText(`《渡口》${HELD}，没有删掉`);
    expect(await sent(page, "library.shelve_book")).toEqual([]);
  });
}

// 书目资料改了还没有点“存好修改”：本机没有记，关了窗口就没了。

const DETAILS = "《渡口》的书目资料还没有存好";
type Page = Parameters<typeof openLibrary>[0];
const close = (page: Page) => page.evaluate(() => window.fake.askToClose());
const answers = (page: Page, all: boolean[]) =>
  expect
    .poll(() => page.evaluate(() => window.fake.closeAnswers), {
      timeout: 9000,
    })
    .toEqual(all);

async function retitleUnsaved(page: Page): Promise<void> {
  await openLibrary(page, writable);
  await button(page, "《渡口》的书目").click();
  await page.getByLabel("书名").fill("渡口故人");
}

test("书目资料没存，点关闭：先问；回去接着填，字还在；说不要才关", async ({
  page,
}) => {
  await retitleUnsaved(page);
  await button(page, "设置").click();
  await close(page);
  await expect(notice(page)).toContainText(DETAILS);
  await expect(notice(page)).toContainText("关了窗口就没了");
  await answers(page, [false]);
  await button(page, "回去接着填").click();
  await expect(notice(page)).toBeHidden();
  await expect(page.getByLabel("书名")).toHaveValue("渡口故人");
  await close(page);
  await button(page, "不要这些改动，直接关").click();
  await answers(page, [false, false, true]);
});

test("书目资料没存，问着的时候存好了：改口说都存好了；没改过的、改回去的不问", async ({
  page,
}) => {
  await retitleUnsaved(page);
  await close(page);
  await expect(notice(page)).toContainText(DETAILS);
  await button(page, "存好修改").click();
  await expect(notice(page)).toContainText("都存好了");
  await button(page, "先不关").click();
  await page.getByLabel("书名").fill("又改");
  await page.getByLabel("书名").fill("渡口故人");
  await close(page);
  await answers(page, [false, true]);
});

test("书目资料没存，服务断开了：不说“没有还没保存的字”", async ({ page }) => {
  await retitleUnsaved(page);
  await page.evaluate(() => {
    window.fake.disconnect();
    // 断开马上就说，新的那个迟迟接不上。
    window.fake.delay = 6000;
  });
  await expect(notice(page)).toContainText("后台服务断开了");
  await expect(notice(page)).toContainText(DETAILS);
  await expect(notice(page)).not.toContainText("没有还没保存的字");
});

test("稿件的字和书目资料都没存：两样都说；说了不要、正在清的时候又改了书目，重新问", async ({
  page,
}) => {
  await openLibrary(page, writable);
  await page.evaluate(() => {
    window.app.open(window.fake.books[0]!.summary);
    window.fake.hold("manuscript.commit_edit");
  });
  await page.locator(".ai7-editor p").first().click();
  await page.keyboard.type("还没存上的字");
  await button(page, "书库").click();
  await button(page, "《渡口》的书目").click();
  await page.getByLabel("书名").fill("渡口故人");
  await close(page);
  await expect(notice(page)).toContainText("《桂花巷》有 1 段还没保存", {
    timeout: 9000,
  });
  await expect(notice(page)).toContainText(DETAILS);
  await button(page, "书库").click();
  await slowClear(page, 1500);
  await button(page, "不保存，直接关").click();
  await expect(notice(page)).toContainText("正在清掉");
  await page.getByLabel("书名").fill("渡口故人又改");
  await expect(notice(page)).toContainText(DETAILS);
  await page.waitForTimeout(300);
  await answers(page, [false]);
  await button(page, "不保存，直接关").click();
  await answers(page, [false, true]);
});

test("正要新建的书、正改的人名也算没存的", async ({ page }) => {
  await openLibrary(page, writable);
  await button(page, "新建一本书").click();
  await close(page);
  await answers(page, [true]);
  await page.getByLabel("书名").fill("新来的书");
  await close(page);
  await expect(notice(page)).toContainText("正要新建的那本书还没有存好");
  await button(page, "先不关").click();
  await button(page, "不建了").click();
  await button(page, "《渡口》的书目").click();
  await button(page, "给周安改名").click();
  await page.getByLabel("新名字").fill("周平");
  await close(page);
  await expect(notice(page)).toContainText("周安的新名字还没有存好");
  await answers(page, [true, false, false]);
});

test("两件写入都没有回话：两条都看得到，各说各的，各查各的", async ({
  page,
}) => {
  await openLibrary(page, () => {
    window.fake.on("library.books", ({ shelf }) => ({
      items:
        shelf === "removed" ? window.fake.books.map((one) => one.summary) : [],
      unreadable: [],
      next: null,
    }));
    window.fake.on("library.shelve_book", () => {});
  });
  await button(page, "看删掉的书").click();
  await page.evaluate(() => window.fake.hold("library.shelve_book"));
  await button(page, "找回《桂花巷》").click();
  await button(page, "找回《渡口》").click();
  await expect
    .poll(async () => (await sent(page, "library.shelve_book")).length)
    .toBe(2);
  await page.evaluate(() => {
    window.fake.disconnect();
    window.fake.release("library.shelve_book");
  });
  const first = notice(page).locator(":scope > *", { hasText: "《桂花巷》" });
  const second = notice(page).locator(":scope > *", { hasText: "《渡口》" });
  await expect(first).toContainText("还不知道《桂花巷》找回来了没有");
  await expect(second).toContainText("还不知道《渡口》找回来了没有");

  // 收掉一条，另一条还在；连点的第二下也不会把它一起收掉。
  await expect
    .poll(() => page.evaluate(() => window.app.link.value.state))
    .toBe("ready");
  await second.getByRole("button", { name: "知道了" }).dblclick();
  await expect(second).toHaveCount(0);
  await page.waitForTimeout(600);
  await expect(first).toBeVisible();
  await first.getByRole("button", { name: "查一下结果" }).click();
  await expect(notice(page)).toBeHidden();
  const ids = await writeIds(page, "library.shelve_book");
  expect(ids).toHaveLength(3);
  expect(ids[2]).toBe(ids[0]);
});

test("两件都没有回话，编辑离开了那里：两条的按钮都收走", async ({ page }) => {
  await openLibrary(page, writable);
  await cutOff(page, "library.change_book", () => retitle(page), {
    landed: false,
  });
  await expect(button(page, "查一下结果")).toHaveCount(1);
  await cutOff(
    page,
    "library.change_book",
    async () => {
      await page.getByLabel("本社书号").fill("A-12");
      await button(page, "存好修改").click();
    },
    { landed: false },
  );
  await expect(button(page, "查一下结果")).toHaveCount(2);
  await button(page, "返回书库").click();
  await expect(notice(page)).toBeHidden();
});

test("书目页收久了，缓存不再留着：回来时正填着的新名字还在", async ({
  page,
}) => {
  await openLibrary(page, writable);
  await button(page, "《渡口》的书目").click();
  await button(page, "给周安改名").click();
  await page.getByLabel("新名字").fill("周平");
  await button(page, "设置").click();
  await page.evaluate(() => {
    for (let nth = 0; nth < 250; nth += 1) {
      const params = { search: `第${nth}个`, after: null };
      window.app.cache.watch({ name: "library.people", params }, () => {})();
    }
    window.fake.hold("library.book");
  });
  await button(page, "书库").click();
  await expect(page.getByLabel("新名字")).toHaveValue("周平");
  await page.evaluate(() => window.fake.release("library.book"));
  await expect(page.getByLabel("新名字")).toHaveValue("周平");
});
