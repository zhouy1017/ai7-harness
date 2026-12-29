import { expect, type Page, test } from "@playwright/test";

// 出错、断开、打不开时，页面说的和真发生的一样。

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const alert = (page: Page) => page.getByRole("alert");
const bar = (page: Page) => page.locator(".ai7-bar").getByRole("status");
const corner = (page: Page) => page.locator(".ai7-corner");
const asked = (page: Page, name: string) =>
  page.evaluate(
    (name) => window.fake.calls.filter(({ op }) => op.name === name).length,
    name,
  );

/** 走到“建这本书”那一步，发出去还没有回话就断开。 */
async function createThenDrop(page: Page): Promise<void> {
  await page.goto("/tests/support/app.html");
  await expect(bar(page)).toHaveText("已保存");
  await page.evaluate(() => {
    const none = () => ({ items: [], unreadable: [], next: null });
    window.fake.on("library.series", none);
    window.fake.on("library.credits", none);
    window.fake.on("library.people", none);
    window.fake.on("library.create_book", () => {});
    window.fake.on("library.book", () => ({
      summary: window.fake.books[1]!.summary,
      people: [],
      credits: null,
      created_at: 0,
    }));
    window.fake.hold("library.create_book");
  });
  await button(page, "书库").click();
  await button(page, "新建一本书").click();
  await page.getByLabel("书名").fill("新书");
  await button(page, "建这本书").click();
  await expect.poll(() => asked(page, "library.create_book")).toBe(1);
  const before = await asked(page, "system.status");
  await page.evaluate(() => window.fake.disconnect());
  await expect.poll(() => asked(page, "system.status")).toBeGreaterThan(before);
  await expect(bar(page)).not.toContainText("正在重新连接");
}

test("重新接上以后，“还不知道办成了没有”还在，编辑收起才没有", async ({
  page,
}) => {
  await createThenDrop(page);
  await expect(alert(page)).toContainText("还不知道刚才那件事办成了没有");
  await page.waitForTimeout(300);
  await expect(alert(page)).toContainText("还不知道刚才那件事办成了没有");
  await button(page, "知道了").click();
  await expect(page.locator(".ai7-notice")).toBeHidden();
});

test("后来自己再点一次办成了，那句“还不知道”收走", async ({ page }) => {
  await createThenDrop(page);
  await expect(alert(page)).toContainText("还不知道刚才那件事办成了没有");
  await page.evaluate(() => window.fake.release("library.create_book"));
  await button(page, "建这本书").click();
  await expect(page.locator(".ai7-notice")).toBeHidden();
});

/** 服务起来时一直答“正在打开”，书目等到读请求超时。 */
async function openPreparing(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.beforeOpen = (fake) => {
      fake.data = { data: "preparing", unlisted: null };
      fake.on("library.books", () => {
        if (fake.data.data === "ready") {
          return {
            items: fake.books.map(({ summary }) => summary),
            unreadable: [],
            next: null,
          };
        }
        if (fake.data.data === "unavailable") {
          throw window.failure(
            { code: "STORAGE_FAILED", reason: { kind: "upgrade_failed" } },
            { next: "restart_app" },
          );
        }
        throw window.failure(
          { code: "TIMED_OUT", reason: { kind: "nothing_written" } as never },
          { next: "retry", retryable: true },
        );
      });
    };
  });
  await page.goto("/tests/support/app.html");
  await expect.poll(() => asked(page, "library.books")).toBeGreaterThan(1);
}

test("打开得比读请求的时限还久：自己接着读，好了就进到书里", async ({
  page,
}) => {
  await openPreparing(page);
  await page.evaluate(() => {
    window.fake.data = { data: "ready", unlisted: null };
  });
  await expect(bar(page)).toHaveText("已保存");
  await expect(page.locator(".ai7-bar h1")).toHaveText("桂花巷");
  await expect(page.locator(".ai7-notice")).toBeHidden();
});

test("打开得久、最后没打开成：不停在“正在打开”", async ({ page }) => {
  await openPreparing(page);
  await page.evaluate(() => {
    window.fake.data = { data: "unavailable", unlisted: null };
  });
  await expect(bar(page)).toHaveText("书库打不开");
  await expect(alert(page)).toContainText("换成新格式时没有做成");
  await expect(button(page, "再试一次")).toHaveCount(0);
});

test("备份写完、结果还没取到：角上先不说写好了", async ({ page }) => {
  await page.goto("/tests/support/app.html");
  await expect(bar(page)).toHaveText("已保存");
  await page.evaluate(() => {
    window.fake.operation("a", { kind: { name: "backup.write" } });
    window.fake.hold("system.status");
    window.fake.operation("a", {
      status: { state: "ended", end: { result: "succeeded" } },
    });
  });
  await page.waitForTimeout(200);
  await expect(corner(page)).not.toContainText("备份已经写好");
  await page.evaluate(() => {
    window.fake.operation(
      "a",
      {},
      {
        name: "backup.write",
        value: { result: "written", books: 2, missing: [] } as never,
      },
    );
    window.fake.release("system.status");
  });
  await expect(corner(page)).toContainText("备份已经写好。");
});

test("建书时断开，点“查一下现在的情况”只查不建，查到了进那本书", async ({
  page,
}) => {
  await createThenDrop(page);
  await button(page, "查一下现在的情况").click();
  await expect(page.getByRole("heading", { name: "《渡口》" })).toBeVisible();
  await expect(page.locator(".ai7-notice")).toBeHidden();
  expect(await asked(page, "library.create_book")).toBe(1);
});

test("查下来没有建成：照实说，不替编辑建", async ({ page }) => {
  await createThenDrop(page);
  await page.evaluate(() =>
    window.fake.on("library.book", () => {
      throw window.failure({ code: "NOT_FOUND", reason: { kind: "book" } });
    }),
  );
  await button(page, "查一下现在的情况").click();
  await expect(alert(page)).toContainText("《新书》没有建成，可以再建一次");
  await expect(button(page, "建这本书")).toBeEnabled();
  expect(await asked(page, "library.create_book")).toBe(1);
});

test("说了不建了，那条提示和按钮一起收走，重建只多一本", async ({ page }) => {
  await createThenDrop(page);
  await page.evaluate(() => window.fake.release("library.create_book"));
  await button(page, "不建了").click();
  await button(page, "不要了，回书库").click();
  await expect(page.locator(".ai7-notice")).toBeHidden();
  await button(page, "新建一本书").click();
  await page.getByLabel("书名").fill("新书");
  await button(page, "建这本书").click();
  await expect.poll(() => asked(page, "library.create_book")).toBe(2);
  await expect(page.locator(".ai7-notice")).toBeHidden();
});

test("还在建就说不建了，随后断开：不摆会再建一次的按钮", async ({ page }) => {
  await page.goto("/tests/support/app.html");
  await expect(bar(page)).toHaveText("已保存");
  await page.evaluate(() => {
    window.fake.on("library.series", () => ({
      items: [],
      unreadable: [],
      next: null,
    }));
    window.fake.on("library.create_book", () => {});
    window.fake.hold("library.create_book");
  });
  await button(page, "书库").click();
  await button(page, "新建一本书").click();
  await page.getByLabel("书名").fill("新书");
  await button(page, "建这本书").click();
  await expect.poll(() => asked(page, "library.create_book")).toBe(1);
  await button(page, "不建了").click();
  await button(page, "不要了，回书库").click();
  await page.evaluate(() => window.fake.disconnect());
  await expect(alert(page)).toContainText("还不知道刚才那件事办成了没有");
  await expect(button(page, "查一下现在的情况")).toHaveCount(0);
});

test("这一处没有办法查的，不摆“查一下现在的情况”", async ({ page }) => {
  await page.goto("/tests/support/app.html");
  await expect(bar(page)).toHaveText("已保存");
  await page.evaluate(() => {
    window.app.fail(
      window.failure(
        { code: "OUTCOME_UNKNOWN", reason: { kind: "unanswered" } },
        { next: "check_status" },
      ),
    );
  });
  await expect(alert(page)).toContainText("还不知道刚才那件事办成了没有");
  await expect(button(page, "查一下现在的情况")).toHaveCount(0);
});
