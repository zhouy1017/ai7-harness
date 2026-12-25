import { expect, type Page, test } from "@playwright/test";

// 服务变慢、断开、说依据过期、漏了通知的时候，页面怎么办。

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const status = (page: Page) => page.getByRole("status");
const alert = (page: Page) => page.getByRole("alert");
const first = (page: Page) => page.locator(".ai7-editor p").first();
const reads = (page: Page, from = 0) =>
  page.evaluate(
    (from) =>
      window.fake.calls
        .slice(from)
        .filter(({ mode }) => mode === "read")
        .map(({ op }) => op.name),
    from,
  );
const asked = (page: Page) => page.evaluate(() => window.fake.calls.length);

/** 别处把第一段改了。通知另外发。 */
const editElsewhere = (page: Page) =>
  page.evaluate(() => {
    window.fake.books[0]!.paragraphs[0]!.text = "别处改过的一段。";
    window.fake.change("text", "first", false);
  });

test.beforeEach(async ({ page }) => {
  await page.goto("/tests/support/app.html");
  await expect(status(page)).toHaveText("已保存");
});

test("通知的序号断了，手里的全部重新核对", async ({ page }) => {
  await button(page, "书库").click();
  await expect(button(page, "渡口")).toBeVisible();
  await button(page, "桂花巷").click();
  // 先收到一条，才知道后面该是第几条。
  await page.evaluate(() => window.fake.change("marks", "first"));
  await editElsewhere(page);
  await page.waitForTimeout(200);
  await expect(first(page)).not.toHaveText("别处改过的一段。");
  // 说稿件变了的那条丢了，只来了后面不相干的一条。
  await page.evaluate(() =>
    window.fake.event(
      {
        kind: "data_changed",
        value: { book: "second" as never, area: "marks", version: 9 as never },
      },
      { lost: 1 },
    ),
  );
  await expect(first(page)).toHaveText("别处改过的一段。");
});

test("上一个服务进程的通知不作数", async ({ page }) => {
  await editElsewhere(page);
  const from = await asked(page);
  await page.evaluate(() => {
    const value = {
      book: "first" as never,
      area: "text" as const,
      version: 99 as never,
    };
    window.fake.event({ kind: "data_changed", value }, { epoch: "epoch-0" });
    const kind = { name: "store.check" as const, book: null };
    window.fake.event(
      {
        kind: "operation",
        value: {
          id: "old" as never,
          kind,
          progress: { done: 0, total: null },
          status: { state: "running" },
        },
      },
      { epoch: "epoch-0" },
    );
  });
  await page.waitForTimeout(300);
  expect(await asked(page)).toBe(from);
  await expect(first(page)).not.toHaveText("别处改过的一段。");
  await expect(page.getByRole("progressbar")).toHaveCount(0);
});

test("同一份数据几处同时要，只问一次；没变就不重画", async ({ page }) => {
  const from = await asked(page);
  await page.evaluate(() => {
    const op = {
      name: "library.books" as const,
      params: {
        search: "桂",
        order: "recent" as const,
        shelf: "in_use" as const,
        after: null,
      },
    };
    const drawn = [0, 0];
    Object.assign(window, { drawn });
    window.app.cache.watch(op, () => drawn[0]!++);
    window.app.cache.watch(op, () => drawn[1]!++);
  });
  const drawn = () =>
    page.evaluate(() => (window as unknown as { drawn: number[] }).drawn);
  // 空的一次，读到一次。
  await expect.poll(drawn).toEqual([2, 2]);
  expect(await reads(page, from)).toEqual(["library.books"]);

  // 通知来了，核对下来没变。
  await page.evaluate(() =>
    window.fake.event({
      kind: "data_changed",
      value: { book: null, area: "catalog", version: 1 as never },
    }),
  );
  await expect.poll(async () => (await reads(page, from)).length).toBe(2);
  await page.waitForTimeout(100);
  expect(await drawn()).toEqual([2, 2]);

  await page.evaluate(() => window.fake.change("catalog", null));
  await expect.poll(drawn).toEqual([3, 3]);
});

test("答得慢时接着打字，不丢不乱，存好才说已保存", async ({ page }) => {
  await page.evaluate(() => window.fake.hold("manuscript.commit_edit"));
  await first(page).click();
  await page.keyboard.press("ControlOrMeta+ArrowUp");
  await page.keyboard.type("慢");
  await expect(status(page)).toHaveText("正在保存…");
  await page.keyboard.type("也要打");
  await page.waitForTimeout(600);
  await expect(status(page)).toHaveText("正在保存…");
  await page.evaluate(() => window.fake.release("manuscript.commit_edit"));
  await expect(status(page)).toHaveText("已保存");
  const saved = await page.evaluate(
    () => window.fake.books[0]!.paragraphs[0]!.text,
  );
  expect(saved).toContain("慢也要打");
  await expect(first(page)).toHaveText(saved);
});

test("交的途中服务断了，接上以后用原来的标识再交", async ({ page }) => {
  await page.evaluate(() => window.fake.hold("manuscript.commit_edit"));
  await first(page).click();
  await page.keyboard.type("断");
  await expect(status(page)).toHaveText("正在保存…");
  await page.evaluate(() => {
    window.fake.release("system.status");
    window.fake.disconnect();
  });
  await page.evaluate(() => window.fake.release("manuscript.commit_edit"));
  await expect(status(page)).toHaveText("已保存");
  const ids = await page.evaluate(() =>
    window.fake.calls.flatMap((call) =>
      call.mode === "write" ? [call.write_id] : [],
    ),
  );
  expect(ids.length).toBeGreaterThan(1);
  expect(new Set(ids).size).toBe(1);
  expect(
    await page.evaluate(
      () => window.fake.books[0]!.paragraphs[0]!.text.match(/断/g)!.length,
    ),
  ).toBe(1);
});

test("别处先改了，草稿留着，两边都看得到", async ({ page }) => {
  await editElsewhere(page);
  await first(page).click();
  await page.keyboard.type("我的");
  await expect(status(page)).toHaveText("没有存进去，草稿还在");
  await button(page, "比较两边").click();
  await expect(alert(page).locator("dd").first()).toHaveText(
    "别处改过的一段。",
  );
  await expect(alert(page).locator("dd").nth(1)).toContainText("我的");
});

test("书库没读成，说清楚，点了再试", async ({ page }) => {
  await page.evaluate(() => {
    window.fake.on("library.books", () => {
      throw window.failure({
        code: "TIMED_OUT",
        reason: { kind: "nothing_written" } as never,
      });
    });
  });
  await button(page, "书库").click();
  await expect(button(page, "再试一次")).toBeVisible();
  await page.evaluate(() =>
    window.fake.on("library.books", () => ({
      items: [window.fake.books[1]!.summary],
      unreadable: [],
      next: null,
    })),
  );
  await button(page, "再试一次").click();
  await expect(button(page, "渡口")).toBeVisible();
  await expect(button(page, "再试一次")).toHaveCount(0);
});

test("出错的提示带着做得到的那一步", async ({ page }) => {
  await page.evaluate(() => {
    window.fake.picked = { token: "token" as never, path: "稿件.docx" };
    window.fake.on("import.open", () => {
      throw window.failure(
        { code: "NOT_FOUND", reason: { kind: "file" } },
        { next: "choose_another_file" },
      );
    });
  });
  await button(page, "书库").click();
  await button(page, "导入新书").click();
  await button(page, "选择文件").click();
  await expect(alert(page)).toBeVisible();
  await button(page, "换一个文件").click();
  await expect
    .poll(() =>
      page.evaluate(
        () => window.fake.calls.filter(({ mode }) => mode === "act").length,
      ),
    )
    .toBe(2);
});

test("还有字没存上就要关窗口，先问", async ({ page }) => {
  await page.evaluate(() => window.fake.hold("manuscript.commit_edit"));
  await first(page).click();
  await page.keyboard.type("还没存");
  await button(page, "设置").click();
  await page.evaluate(() => window.fake.askToClose());
  await expect(alert(page)).toContainText("窗口先没有关", { timeout: 10_000 });
  // 问的是哪本书，就回到哪本书。
  await expect(page.locator(".ai7-bar h1")).toHaveText("桂花巷");
  expect(await page.evaluate(() => window.fake.closeAnswers)).toEqual([false]);
});
