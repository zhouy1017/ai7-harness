import { expect, type Page, test } from "@playwright/test";
import { arrived, backup, button, openSettings, sent } from "./open";

// 写备份、核对备份：慢、停下、磁盘满、有书坏了、断开、刷新。

const TO = "D:\\样例\\备份.zip";

async function open(page: Page, before?: () => void) {
  await openSettings(page, before);
  await page.evaluate((path) => {
    window.fake.picked = { token: "t" as never, path };
    window.fake.on("backup.write", () => ({
      result: "written" as const,
      books: 2,
      missing: [],
    }));
  }, TO);
}

const run = (page: Page, change: Parameters<typeof window.fake.operation>[1]) =>
  page.evaluate(
    (change) =>
      window.fake.operation("a", {
        kind: { name: "backup.write" },
        ...change,
      }),
    change,
  );

test("写成了说清放在哪里、有几本，发的是整个书库", async ({ page }) => {
  await open(page);
  await button(page, "写备份").click();
  await expect(backup(page)).toContainText("备份写好了");
  await expect(backup(page)).toContainText(`放在：${TO}`);
  await expect(backup(page)).toContainText("里面有 2 本书");
  expect(await sent(page, "backup.write")).toEqual([
    { scope: { kind: "library" }, to: TO, back_up_damaged: false },
  ]);
});

test("没选地方就什么也不发", async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window.fake.picked = undefined));
  await button(page, "写备份").click();
  await page.waitForTimeout(100);
  expect(await sent(page, "backup.write")).toEqual([]);
});

test("做得慢时说还在做，可以停下，停下以后说没有写出备份", async ({ page }) => {
  await open(page);
  await page.evaluate(() => window.fake.hold("backup.write"));
  await button(page, "写备份").click();
  await arrived(page, "backup.write");
  await run(page, { progress: { done: 1, total: 3 } });
  await expect(backup(page)).toContainText("正在写备份…");
  await expect(button(page, "写备份")).toBeDisabled();
  await expect(backup(page)).toContainText("还在做", { timeout: 4000 });

  await backup(page).getByRole("button", { name: "停下" }).click();
  await expect
    .poll(() => page.evaluate(() => window.fake.cancelled))
    .toEqual([{ kind: "operation", id: "a" }]);
  await page.evaluate(() => {
    window.fake.on("backup.write", () => {
      throw window.failure({
        code: "CANCELLED",
        reason: { kind: "nothing_written" },
      });
    });
    window.fake.release("backup.write");
  });
  await expect(backup(page)).toContainText("停下了，这次没有写出备份。");
  await expect(button(page, "写备份")).toBeEnabled();
});

test("磁盘不够时说差多少，不说书稿的事", async ({ page }) => {
  await open(page);
  await page.evaluate(() =>
    window.fake.on("backup.write", () => {
      throw window.failure({
        code: "STORAGE_FAILED",
        reason: { kind: "disk_low", free_mb: 12, needed_mb: 900 },
      });
    }),
  );
  await button(page, "写备份").click();
  await expect(backup(page)).toContainText("大约需要 900 MB");
  await expect(backup(page)).toContainText("只剩 12 MB");
  await expect(backup(page)).toContainText("备份没有写出来");
});

test("有书坏了：列出是哪几本，先停下，或者备份其余的", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const missing = [
      {
        what: "book" as const,
        book: { id: "second" as never, title: "渡口" },
        why: "corrupt" as const,
      },
      {
        what: "original" as const,
        books: [{ id: "first" as never, title: "桂花巷" }],
        why: "missing" as const,
      },
    ];
    window.fake.on("backup.write", (params) =>
      params.back_up_damaged
        ? { result: "written" as const, books: 1, missing }
        : { result: "damaged" as const, missing },
    );
  });
  await button(page, "写备份").click();
  await expect(backup(page)).toContainText("备份还没有写");
  await expect(backup(page)).toContainText("《渡口》整本带不上：已经损坏");
  await expect(backup(page)).toContainText(
    "《桂花巷》的 Word 原件带不上：文件不见了",
  );
  await button(page, "先停下").click();
  await expect(backup(page)).not.toContainText("渡口");
  expect(await sent(page, "backup.write")).toHaveLength(1);

  await button(page, "写备份").click();
  await button(page, "备份其余的").click();
  await expect(backup(page)).toContainText("备份写好了，但是缺了下面这些");
  await expect(backup(page)).toContainText("里面有 1 本书");
  await expect(backup(page)).toContainText("《渡口》整本没有带上");
  expect((await sent(page, "backup.write")).at(-1)).toEqual({
    scope: { kind: "library" },
    to: TO,
    back_up_damaged: true,
  });
});

test("中途断了不说写没写成，让编辑核对那个文件", async ({ page }) => {
  await open(page);
  await page.evaluate(() => window.fake.hold("backup.write"));
  await button(page, "写备份").click();
  await arrived(page, "backup.write");
  await run(page, {});
  await page.evaluate(() => window.fake.disconnect());
  await expect(backup(page)).toContainText("还不知道备份写好了没有");
  await expect(backup(page)).toContainText(TO);
  await expect(backup(page)).not.toContainText("什么都没有改动");

  await page.evaluate(() =>
    window.fake.on("backup.verify", () => ({
      scope: { kind: "library" as const },
      created_at: 1_790_000_000,
      books: [{ id: "first" as never, title: "桂花巷" }],
      missing: [],
    })),
  );
  await button(page, "核对这个文件").click();
  await expect(backup(page)).toContainText("没有发现损坏");
  await expect(backup(page)).toContainText("《桂花巷》");
  await expect(backup(page)).toContainText("做于 2026");
  expect(await sent(page, "backup.verify")).toEqual([{ package: TO }]);
});

test("核对出坏包时照实说", async ({ page }) => {
  await open(page);
  await page.evaluate(() =>
    window.fake.on("backup.verify", () => {
      throw window.failure({
        code: "STORAGE_FAILED",
        reason: { kind: "package_damaged" },
      });
    }),
  );
  await button(page, "核对备份").click();
  await expect(backup(page)).toContainText("这份备份包打不开，或者已经损坏");
});

test("刷新以后接着看进度，不重复发起，做完说出放在哪里", async ({ page }) => {
  await page.addInitScript((to) => {
    sessionStorage.setItem("ai7.data", JSON.stringify({ to }));
  }, TO);
  await open(page, () => {
    window.fake.operation("a", { kind: { name: "backup.write" } });
  });
  await expect(backup(page)).toContainText("正在写备份…");
  await expect(button(page, "写备份")).toBeDisabled();
  await run(page, {});
  await page.evaluate(() =>
    window.fake.operation(
      "a",
      { status: { state: "ended", end: { result: "succeeded" } } },
      {
        name: "backup.write",
        value: { result: "written", books: 2, missing: [] },
      },
    ),
  );
  await expect(backup(page)).toContainText("备份写好了");
  await expect(backup(page)).toContainText(TO);
  expect(await sent(page, "backup.write")).toEqual([]);
});

test("刷新以后状态还没读回来就点了，也不会发第二次", async ({ page }) => {
  await open(page, () => {
    const { fake } = window;
    fake.operation("a", { kind: { name: "backup.write" } });
    fake.hold("system.status");
  });
  await button(page, "写备份").click();
  await page.waitForTimeout(100);
  await page.evaluate(() => window.fake.release("system.status"));
  await expect(backup(page)).toContainText("正在写备份…");
  expect(await sent(page, "backup.write")).toEqual([]);
});

test("书库打不开时：备份和导入的按钮收起来，写一句为什么", async ({ page }) => {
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
  await button(page, "设置").click();
  const sheet = page.locator(".ai7-sheet:visible");
  await expect(sheet).toContainText("备份和从旧版导入都做不了");
  await expect(sheet).toContainText("正被别的软件占着");
  await expect(sheet.getByRole("button")).toHaveCount(0);
});
