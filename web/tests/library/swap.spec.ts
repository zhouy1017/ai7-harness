// 换库前后：切页和刷新接得上，重启不说成出错；总库坏了只给恢复。

import { expect, type Page, test } from "@playwright/test";
import { button, openLibrary, sent, shelfOf } from "./open";

/** 一份整个书库的备份包，恢复做得成。 */
function withPackage() {
  window.fake.picked = { token: "t" as never, path: "D:/备份/周五.zip" };
  window.fake.on("backup.open", ({ package: id }) => ({
    package: id,
    scope: { kind: "library" as const },
    created_at: 1_700_000_000,
    program: "0.9.0",
    books: [
      {
        book: { id: "first" as never, title: "桂花巷" },
        here: "same" as const,
        removed: false,
      },
    ],
    missing: [],
    only_here: [],
    library_unreadable: false,
  }));
  window.fake.on("backup.close", () => {});
  window.fake.on("backup.restore", () => ({
    books: 1,
    replaced: "D:/数据/换库前",
    restarting: true,
  }));
}

const bar = (page: Page) => page.locator(".ai7-bar").getByRole("status");
const alert = (page: Page) => page.getByRole("alert");
const corner = (page: Page) => page.locator(".ai7-corner");

async function confirmRestore(page: Page) {
  await button(page, "从备份恢复或合并").click();
  await button(page, "选择备份包").click();
  await button(page, "用这份备份换掉整个书库").click();
  await button(page, "确认恢复").click();
}

test("恢复途中切到别的页：角上说做完了，回来结果还在，重启也不清掉", async ({
  page,
}) => {
  await openLibrary(page, withPackage);
  await page.evaluate(() => window.fake.hold("backup.restore"));
  await confirmRestore(page);
  await expect(shelfOf(page)).toContainText("正在从备份恢复");
  await button(page, "设置").click();
  await page.evaluate(() => {
    window.fake.operation("r", { kind: { name: "backup.restore" } });
    window.fake.operation("r", {
      status: { state: "ended", end: { result: "succeeded" } },
    });
    window.fake.delay = 2500;
    window.fake.release("backup.restore");
    window.fake.disconnect();
  });
  // 换库重启，说正在重新打开，不说服务出错。
  await expect(bar(page)).toHaveText("正在重新打开…");
  await page.waitForTimeout(1800);
  await expect(alert(page)).toBeHidden();
  await expect(bar(page)).not.toHaveText("正在重新打开…");
  await expect(corner(page)).toContainText("已经从备份恢复");
  await button(page, "书库").click();
  await expect(shelfOf(page)).toContainText("恢复好了，1 本书。");
  // 在结果那一页看过了，角上不再说。
  await expect(corner(page)).not.toContainText("已经从备份恢复");
  expect(await sent(page, "backup.restore")).toHaveLength(1);
});

test("恢复没成、库却关了：话留得住，说正在重新打开", async ({ page }) => {
  await openLibrary(page, withPackage);
  await page.evaluate(() => {
    window.fake.hold("backup.restore");
    window.fake.on("backup.restore", () => {
      throw window.failure({
        code: "STORAGE_FAILED",
        reason: { kind: "nothing_written" },
      });
    });
  });
  await confirmRestore(page);
  await page.evaluate(() => {
    window.fake.delay = 2000;
    window.fake.release("backup.restore");
    window.fake.disconnect();
  });
  await expect(bar(page)).toHaveText("正在重新打开…");
  await expect(bar(page)).not.toHaveText("正在重新打开…");
  await expect(alert(page)).toContainText("没有存进去");
  // 打开着的备份包跟着服务没了，从头选。
  await expect(button(page, "选择备份包")).toBeVisible();
});

test("恢复途中服务断了，说不知道做完没有", async ({ page }) => {
  await openLibrary(page, withPackage);
  await page.evaluate(() => window.fake.hold("backup.restore"));
  await confirmRestore(page);
  await expect
    .poll(async () => (await sent(page, "backup.restore")).length)
    .toBe(1);
  await page.evaluate(() => window.fake.disconnect());
  await expect(shelfOf(page)).toContainText("还不知道恢复做完没有");
});

test("恢复途中刷新页面，从长操作里接上，做完说得出结果", async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem(
      "ai7.package",
      JSON.stringify({
        step: {
          at: "busy",
          work: "backup.restore",
          back: { at: "choose" },
          books: [],
        },
        picks: { choices: {}, others: null },
      }),
    );
  });
  await page.addInitScript(() => {
    window.beforeOpen = (fake) => {
      fake.operation("r", { kind: { name: "backup.restore" } });
      const none = () => ({ items: [], unreadable: [], next: null });
      fake.on("library.series", none);
      fake.on("library.credits", none);
    };
  });
  // 打开就回到书库接着看，不用编辑自己找过去。
  await page.goto("/tests/support/app.html");
  await expect(shelfOf(page)).toContainText("正在从备份恢复");
  await page.evaluate(() =>
    window.fake.operation(
      "r",
      { status: { state: "ended", end: { result: "succeeded" } } },
      {
        name: "backup.restore",
        value: { books: 3, replaced: "D:/换下来的", restarting: true },
      },
    ),
  );
  await expect(shelfOf(page)).toContainText("恢复好了，3 本书。");
  expect(await sent(page, "backup.restore")).toEqual([]);
});

test("总库坏了：只给从备份恢复，恢复完回到书库看得到结果", async ({ page }) => {
  await page.addInitScript(`window.prepare = ${withPackage.toString()};`);
  await page.addInitScript(() => {
    window.beforeOpen = (fake) => {
      (window as unknown as { prepare(): void }).prepare();
      fake.data = { data: "restore_only", unlisted: null };
      fake.on("legacy.find", () => ({ found: null, unfinished: null }));
      fake.on("library.series", () => ({
        items: [],
        unreadable: [],
        next: null,
      }));
      fake.on("library.credits", () => ({
        items: [],
        unreadable: [],
        next: null,
      }));
      fake.on("library.books", () => {
        if (fake.data.data === "ready") {
          return {
            items: fake.books.map(({ summary }) => summary),
            unreadable: [],
            next: null,
          };
        }
        throw window.failure({
          code: "STORAGE_FAILED",
          reason: { kind: "unreadable" },
        });
      });
    };
  });
  await page.goto("/tests/support/app.html");
  await expect(page.getByText("总目录坏了或者不见了")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "全局" })).toHaveCount(0);
  await expect(button(page, "返回书库")).toHaveCount(0);
  await expect(button(page, "再试一次")).toHaveCount(0);
  await button(page, "从备份恢复").click();
  await button(page, "用这份备份换掉整个书库").click();
  await button(page, "确认恢复").click();
  await expect(shelfOf(page)).toContainText("恢复好了，1 本书。");
  await page.evaluate(() => {
    window.fake.data = { data: "ready", unlisted: null };
    window.fake.disconnect();
  });
  await expect(page.getByRole("navigation", { name: "全局" })).toBeVisible();
  await expect(shelfOf(page)).toContainText("恢复好了，1 本书。");
});

test("总库被别的程序占着：请关掉再重开，不引到恢复", async ({ page }) => {
  await page.addInitScript(() => {
    window.beforeOpen = (fake) => {
      fake.data = { data: "unavailable", unlisted: null };
      fake.on("library.books", () => {
        throw window.failure(
          { code: "STORAGE_FAILED", reason: { kind: "in_use" } },
          { next: "restart_app" },
        );
      });
    };
  });
  await page.goto("/tests/support/app.html");
  await expect(alert(page)).toContainText("正被别的软件占着");
  await expect(alert(page)).toContainText("重新打开本软件");
  await expect(alert(page).getByRole("button")).toHaveCount(0);
  await expect(page.getByText("从备份恢复")).toHaveCount(0);
});

test("有书没列出来：说几本、在哪里，角上说过就不再说", async ({ page }) => {
  await page.addInitScript(() => {
    window.beforeOpen = (fake) => {
      fake.data = {
        data: "ready",
        unlisted: { count: 2, folder: "D:/数据/books" },
      };
    };
  });
  await page.goto("/tests/support/app.html");
  await expect(corner(page)).toContainText("有 2 本书没有列在书库里");
  await expect(corner(page)).toContainText("D:/数据/books");
  await button(page, "知道了").click();
  await expect(corner(page)).not.toContainText("没有列在书库里");
  await button(page, "书库").click();
  await expect(shelfOf(page)).toContainText("有 2 本书没有列在书库里");
});

test("要换掉的书还有没存好的字：先说出来，不恢复", async ({ page }) => {
  await page.addInitScript(`window.prepare = ${withPackage.toString()};`);
  await page.addInitScript(() => {
    window.beforeOpen = (fake) => {
      (window as unknown as { prepare(): void }).prepare();
      const none = () => ({ items: [], unreadable: [], next: null });
      fake.on("library.series", none);
      fake.on("library.credits", none);
    };
  });
  await page.goto("/tests/support/app.html");
  await expect(bar(page)).toHaveText("已保存");
  await page.evaluate(() => window.fake.hold("manuscript.commit_edit"));
  await page.locator(".ai7-editor p").first().click();
  await page.keyboard.type("还没存上的字");
  await button(page, "书库").click();
  await confirmRestore(page);
  await expect(alert(page)).toContainText("还有没存好的文字，现在什么都没有动");
  expect(await sent(page, "backup.restore")).toEqual([]);
});
