// 找书、书目、删掉和找回、新建。

import { expect, test } from "@playwright/test";
import { button, openLibrary, sent, shelfOf } from "./open";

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
