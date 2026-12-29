import { expect, type Page, test } from "@playwright/test";

// 第三阶段的四页还没有做好：编辑看不到入口，用例能直接去；任务进度和跳回稿件，四页都要用。

const nav = (page: Page, name: string) =>
  page.getByRole("navigation").getByRole("button", { name, exact: true });
const title = (page: Page) => page.locator(".ai7-bar h1");
const status = (page: Page) => page.locator(".ai7-bar").getByRole("status");
const editor = (page: Page) => page.locator(".ai7-editor:visible");
const chosen = (page: Page) =>
  page.evaluate(() => getSelection()!.toString().trim());

const HIDDEN = ["任务", "规范资料", "审阅", "文档"];

test.beforeEach(async ({ page }) => {
  await page.goto("/tests/support/app.html");
  await expect(status(page)).toHaveText("已保存");
});

test("没做好的四页，导航里都没有；用例打开以后才有", async ({ page }) => {
  await expect(nav(page, "书库")).toBeVisible();
  await expect(nav(page, "交付")).toBeVisible();
  for (const name of HIDDEN) await expect(nav(page, name)).toHaveCount(0);
  await page.evaluate(() => window.app.showsUnfinished.set(true));
  for (const name of HIDDEN) await expect(nav(page, name)).toBeVisible();
});

test("四页直接去都到得了，回来稿件还在原处", async ({ page }) => {
  await editor(page).locator("p").nth(120).click();
  const top = await page.evaluate(() => Math.round(scrollY));
  expect(top).toBeGreaterThan(1000);
  for (const name of ["tasks", "knowledge"] as const) {
    await page.evaluate((name) => window.app.go({ page: name }), name);
    await expect(title(page)).toHaveText(
      name === "tasks" ? "任务" : "规范资料",
    );
    await expect(editor(page)).toHaveCount(0);
  }
  for (const name of ["review", "documents"] as const) {
    await page.evaluate(
      (name) => window.app.go({ page: name, book: "first" as never }),
      name,
    );
    await expect(title(page)).toHaveText("桂花巷");
    await expect(editor(page)).toHaveCount(0);
  }
  await nav(page, "稿件").click();
  await expect(editor(page)).toBeFocused();
  expect(await page.evaluate(() => Math.round(scrollY))).toBe(top);
});

test("上次停在没做好的页，重新打开回到稿件", async ({ page }) => {
  await page.evaluate(() =>
    window.app.go({ page: "review", book: "first" as never }),
  );
  await expect(editor(page)).toHaveCount(0);
  await page.reload();
  await expect(status(page)).toHaveText("已保存");
  await expect(editor(page)).toBeVisible();
});

test("推来的进度留最新的；漏了通知、换了服务，都不再作数", async ({ page }) => {
  const steps = () =>
    page.evaluate(() =>
      [...window.app.tasks.latest.value.values()].map(({ steps }) => [
        steps.done,
        steps.total,
      ]),
    );
  const push = (done: number, lost = 0) =>
    page.evaluate(
      ([done, lost]) => {
        const task = window.fake.reply("tasks.page", "running").items[0]!;
        const value = { ...task, steps: { done: done!, total: 40 } };
        window.fake.event({ kind: "task", value }, { lost });
      },
      [done, lost],
    );
  await push(13);
  await push(14);
  await expect.poll(steps).toEqual([[14, 40]]);
  // 中间漏了一条，手里的说不准；同一条里带来的是新的。
  await page.evaluate(() => {
    const [, other] = window.fake.reply("tasks.page", "running").items;
    window.fake.task({ ...other!, steps: { done: 3, total: 9 } });
  });
  await expect.poll(steps).toHaveLength(2);
  await push(20, 1);
  await expect.poll(steps).toEqual([[20, 40]]);
  await page.evaluate(() => window.fake.disconnect());
  await expect.poll(steps).toEqual([]);
});

test("跳回稿件：选中那几个字，书没开着的先打开", async ({ page }) => {
  const show = (book: string, paragraph: string, start: number, end: number) =>
    page.evaluate(
      ([book, paragraph, start, end]) =>
        window.app.showPlace(book as never, {
          paragraph: paragraph as never,
          start,
          end,
        }),
      [book, paragraph, start, end] as const,
    );
  await page.evaluate(() => {
    window.fake.on("library.book", ({ book }) => ({
      summary: window.fake.books.find(({ summary }) => summary.id === book)!
        .summary,
      people: [],
      credits: null,
      created_at: 0,
    }));
    window.app.go({ page: "tasks" });
  });
  await show("first", "first-p200", 4, 6);
  await expect(editor(page)).toBeFocused();
  await expect(editor(page).locator("p").nth(200)).toBeInViewport();
  const text = await editor(page).locator("p").nth(200).innerText();
  await expect.poll(() => chosen(page)).toBe(text.slice(4, 6));

  await page.evaluate(() => window.app.go({ page: "tasks" }));
  await show("second", "second-p1", 0, 2);
  await expect(title(page)).toHaveText("渡口");
  await expect.poll(() => chosen(page)).toBe("船来");

  // 这一段后来改短了：到这一段，不停在别处。
  await page.evaluate(() => window.app.go({ page: "tasks" }));
  await show("second", "second-p0", 90, 99);
  await expect(editor(page)).toBeFocused();
  await expect.poll(() => chosen(page)).toBe("");
  const at = await page.evaluate(() => getSelection()!.anchorNode!.textContent);
  expect(at).toContain("渡口的灯");
});

test("跳回稿件，那几个字对不上了：说一句，不选中现在的字", async ({ page }) => {
  const show = (at: object, quote?: string) =>
    page.evaluate(
      ([at, quote]) =>
        window.app.showPlace("first" as never, at as never, quote),
      [at, quote] as const,
    );
  const alert = page.getByRole("alert");
  const nth = (at: number) => editor(page).locator("p").nth(at);
  const at = { paragraph: "first-p200", start: 4, end: 6 };
  const text = await nth(200).innerText();

  // 对得上的照旧选中，什么也不说。
  await show(at, text.slice(4, 6));
  await expect.poll(() => chosen(page)).toBe(text.slice(4, 6));
  await expect(alert).toBeHidden();

  // 字改过了：到那一段，不选中。
  await show({ ...at, paragraph: "first-p100" }, "原先的字");
  await expect(alert).toContainText("原来的那几个字已经改过了");
  await expect(nth(100)).toBeInViewport();
  expect(await chosen(page)).toBe("");
  await alert.getByRole("button", { name: "知道了" }).click();

  // 没有给引文的，段变短了也认得出。
  await show({ paragraph: "first-p200", start: 900, end: 902 });
  await expect(alert).toContainText("原来的那几个字已经改过了");
  await expect(nth(200)).toBeInViewport();
  await alert.getByRole("button", { name: "知道了" }).click();

  // 整段没了：说清楚，光标留在原处。
  await show({ paragraph: "没有这一段", start: 0, end: 2 }, "原先");
  await expect(alert).toContainText("原来的那一段已经不在稿件里了");
  await expect(nth(200)).toBeInViewport();
  expect(await chosen(page)).toBe("");
});

test("正看着旧版时跳回稿件：先回到现在，再选中那几个字", async ({ page }) => {
  await page.goto("/tests/versions/page.html");
  await expect(status(page)).toHaveText("已保存");
  await page.getByRole("button", { name: "稿次与版本" }).click();
  await page.getByRole("button", { name: /^收到第 2 稿/ }).click();
  const old = page.getByRole("article", { name: /^看旧版/ });
  await expect(old).toBeVisible();
  await page.evaluate(() =>
    window.app.showPlace("first" as never, {
      paragraph: `00000000-0000-4000-8000-${"200".padStart(12, "0")}` as never,
      start: 6,
      end: 8,
    }),
  );
  await expect(old).toHaveCount(0);
  await expect(editor(page)).toBeFocused();
  await expect(
    editor(page).locator("p", { hasText: "第200段" }),
  ).toBeInViewport();
  await expect.poll(() => chosen(page)).toBe("河水");
});

test("去文档页说得出第几版：写着第 1 版的，到的就是第 1 版", async ({
  page,
}) => {
  const at = () => page.evaluate(() => window.app.route.value);
  await page.evaluate(() => {
    window.fake.on("library.book", ({ book }) => ({
      summary: window.fake.books.find(({ summary }) => summary.id === book)!
        .summary,
      people: [],
      credits: null,
      created_at: 0,
    }));
  });
  for (const book of ["first", "second"]) {
    const route = { page: "documents", book, document: "d", version: 1 };
    await page.evaluate(
      ([book, document]) =>
        window.app.visit({ page: "documents", book, document, version: 1 }),
      [book as never, "d" as never] as const,
    );
    await expect.poll(at).toEqual(route);
  }
  // 不说第几版的，是最新一版；上一次说的不留着。
  await page.evaluate(() =>
    window.app.go({
      page: "documents",
      book: "second" as never,
      document: "d" as never,
    }),
  );
  expect(await at()).toEqual({
    page: "documents",
    book: "second",
    document: "d",
  });
});

test("要跳去的那本书没打开成：说清楚，留在这一页", async ({ page }) => {
  await page.evaluate(() => {
    window.fake.on("library.book", () => {
      throw window.failure({ code: "NOT_FOUND", reason: { kind: "book" } });
    });
    window.app.go({ page: "tasks" });
    return window.app.showPlace("second" as never, {
      paragraph: "second-p0" as never,
      start: 0,
      end: 0,
    });
  });
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(title(page)).toHaveText("任务");
});

test("写成以后，动了哪几个分区，哪几个分区里的才重读", async ({ page }) => {
  const reads = () =>
    page.evaluate(() =>
      window.fake.calls.flatMap(({ op }) =>
        ["tasks.counts", "coverage.book", "brief.read"].includes(op.name)
          ? [op.name]
          : [],
      ),
    );
  await page.evaluate(() => {
    const { fake, app } = window;
    const manuscript = "first-manuscript" as never;
    fake.on("tasks.counts", () => fake.reply("tasks.counts", "some"));
    fake.on("coverage.book", () => fake.reply("coverage.book", "read"));
    fake.on("brief.read", () => fake.reply("brief.read", "nothing_written"));
    fake.on("tasks.change", () => {});
    fake.touches("tasks.change", () => [
      ["tasks", null],
      ["findings", "first"],
    ]);
    const quiet = () => {};
    app.cache.watch({ name: "tasks.counts", params: { book: null } }, quiet);
    app.cache.watch({ name: "coverage.book", params: { manuscript } }, quiet);
    app.cache.watch({ name: "brief.read", params: { manuscript } }, quiet);
  });
  await expect.poll(reads).toHaveLength(3);
  const receipt = await page.evaluate(() =>
    window.app.client.write(
      {
        name: "tasks.change",
        params: {
          manuscript: "first-manuscript" as never,
          task: "t" as never,
          change: { kind: "cancel" },
        },
      },
      "w" as never,
    ),
  );
  expect(receipt.changed.map(({ area, book }) => [area, book])).toEqual([
    ["tasks", null],
    ["findings", "first"],
  ]);
  await expect.poll(reads).toHaveLength(5);
  await page.waitForTimeout(200);
  expect((await reads()).slice(3).sort()).toEqual([
    "coverage.book",
    "tasks.counts",
  ]);
});
