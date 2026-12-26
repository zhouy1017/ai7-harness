import { expect, type Page, test } from "@playwright/test";

// 长操作的进度、结果和“文件损坏”，来自通知；页面刷新以后从状态里补。

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const status = (page: Page) => page.getByRole("status");
const corner = (page: Page) => page.locator(".ai7-corner");

const open = async (page: Page) => {
  await page.goto("/tests/support/app.html");
  await expect(status(page)).toHaveText("已保存");
};

test("进度跟着通知走，没有动静过两秒换一句话", async ({ page }) => {
  await open(page);
  await page.evaluate(() =>
    window.fake.operation("a", {
      kind: { name: "backup.write" },
      progress: { done: 1, total: 4 },
    }),
  );
  const bar = page.getByRole("progressbar");
  await expect(bar).toHaveAttribute("value", "1");
  await expect(corner(page)).toContainText("正在写备份…");
  await expect(corner(page)).toContainText("还在做", { timeout: 4000 });
  await page.evaluate(() =>
    window.fake.operation("a", { progress: { done: 2, total: 4 } }),
  );
  await expect(bar).toHaveAttribute("value", "2");
  await expect(corner(page)).not.toContainText("还在做");

  await button(page, "停下").click();
  await expect
    .poll(() => page.evaluate(() => window.fake.cancelled))
    .toEqual([{ kind: "operation", id: "a" }]);
  await page.evaluate(() =>
    window.fake.operation("a", { status: { state: "cancelling" } }),
  );
  await expect(corner(page)).toContainText("正在停下");
  await page.evaluate(() =>
    window.fake.operation("a", {
      status: { state: "ended", end: { result: "cancelled" } },
    }),
  );
  await expect(corner(page).locator("section")).toHaveCount(0);
});

test("进度出来又收走，正在读的那一行不动", async ({ page }) => {
  await open(page);
  const line = page.locator(".ai7-editor p").nth(3);
  const before = await line.boundingBox();
  await page.evaluate(() => window.fake.operation("a", {}));
  await expect(page.getByRole("progressbar")).toBeVisible();
  expect(await line.boundingBox()).toEqual(before);
});

test("换新格式不能停，也就没有停下的按钮", async ({ page }) => {
  await open(page);
  await page.evaluate(() =>
    window.fake.operation("a", {
      kind: { name: "store.upgrade", book: "first" as never },
      progress: { done: 3, total: 10 },
    }),
  );
  await expect(corner(page)).toContainText(
    "《桂花巷》：正在把旧内容换成新格式",
  );
  await expect(button(page, "停下")).toHaveCount(0);
});

test("页面刷新以后，进度和文件损坏还看得到，知道了就不再说", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.beforeOpen = (fake) => {
      fake.operation("running", {
        kind: { name: "import.confirm" },
        progress: { done: 7, total: null },
      });
      const { error } = window.failure({
        code: "STORAGE_FAILED",
        reason: { kind: "damaged" },
      });
      fake.operation("damaged", {
        kind: { name: "store.check", book: "second" as never },
        status: { state: "ended", end: { result: "failed", error } },
      });
    };
  });
  await open(page);
  await expect(page.getByRole("progressbar")).toBeVisible();
  await expect(corner(page)).toContainText("正在把稿件导进来");
  const damaged = page.getByRole("region", { name: "刚才的结果" });
  await expect(damaged).toContainText("《渡口》：");
  await button(page, "知道了").click();
  await expect(damaged).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("progressbar")).toBeVisible();
  await expect(damaged).toHaveCount(0);
});

test("没等到回话的事，刷新以后从状态里知道结果", async ({ page }) => {
  await page.addInitScript(() => {
    window.beforeOpen = (fake) => fake.operation("a", {});
  });
  await open(page);
  await expect(page.getByRole("progressbar")).toBeVisible();
  await page.evaluate(() =>
    window.fake.operation(
      "a",
      {
        kind: { name: "backup.write" },
        status: { state: "ended", end: { result: "succeeded" } },
      },
      {
        name: "backup.write",
        value: { result: "written", books: 2, missing: [] } as never,
      },
    ),
  );
  await expect(corner(page)).toContainText("备份已经写好。");
});

test("有人等着回话、编辑又在那一页的，角落里不再说一遍", async ({ page }) => {
  await open(page);
  await page.evaluate(() => window.fake.on("legacy.find", () => null as never));
  await button(page, "设置").click();
  await page.evaluate(() => {
    window.fake.operation("a", { kind: { name: "backup.write" } });
    window.fake.operation("a", {
      status: { state: "ended", end: { result: "succeeded" } },
    });
  });
  await page.waitForTimeout(200);
  await expect(corner(page).locator("section")).toHaveCount(0);
});

const finish = (page: Page, name: string, value: unknown) =>
  page.evaluate(
    ([name, value]) => {
      window.fake.operation("a", { kind: { name: name as never } });
      window.fake.operation(
        "a",
        { status: { state: "ended", end: { result: "succeeded" } } },
        value === null ? null : ({ name, value } as never),
      );
    },
    [name, value] as const,
  );

test("编辑不在设置页时，备份和旧版导入做完角上说一句", async ({ page }) => {
  await open(page);
  await finish(page, "backup.write", {
    result: "written",
    books: 2,
    missing: [],
  });
  await expect(corner(page)).toContainText("备份已经写好。");
  await button(page, "知道了").click();
  await page.evaluate(() => {
    window.fake.operation("b", { kind: { name: "legacy.import" } });
    window.fake.operation("b", {
      status: { state: "ended", end: { result: "succeeded" } },
    });
  });
  await expect(corner(page)).toContainText("旧版的内容已经导进来了。");
});

test("备份因为有书坏了没写的，不说成写好了", async ({ page }) => {
  await open(page);
  await finish(page, "backup.write", { result: "damaged", missing: [] });
  await expect(corner(page)).toContainText("备份还没有写");
  await expect(corner(page)).not.toContainText("备份已经写好");
});

test("在设置页看过结果的，离开以后不再说", async ({ page }) => {
  await open(page);
  await page.evaluate(() => window.fake.on("legacy.find", () => null as never));
  await button(page, "设置").click();
  await finish(page, "backup.write", {
    result: "written",
    books: 2,
    missing: [],
  });
  await page.waitForTimeout(100);
  await button(page, "书库").click();
  await expect(corner(page).locator("section")).toHaveCount(0);
});
