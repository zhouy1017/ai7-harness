import { expect, type Page, test } from "@playwright/test";
import type { Host } from "../../src/transport/host";
import { arrived, button, legacy, openSettings, sent } from "./open";

// 从旧版导入：找到、预览、导入、对账，和半路上会出的事。

const OLD = "D:\\样例\\旧版数据";

const PREVIEW = {
  revision: 125,
  books: 3,
  manuscripts: 3,
  marks: 41,
  books_present: 0,
  books_deleted: 0,
  needed_bytes: 1_610_612_736,
  enough_room: true,
  coming: [{ table: "books", what: "书", count: 3 }],
  staying: [
    { table: "editor_steps", what: "撤销历史", count: 7 },
    { table: "editor_step_parts", what: "撤销历史", count: 5 },
    {
      table: "edit_journal_entries",
      what: "逐次输入的日志；结果已在 working_blocks",
      count: 2,
    },
  ],
};

const category = {
  stage: "core",
  action: "导入",
  total: 0,
  imported: 0,
  merged: 0,
  rebuilt: 0,
  gone: 0,
  kept: {},
  unmapped: {},
};
const REPORT = {
  source: "abc",
  revision: 125,
  categories: [
    { ...category, table: "books", what: "书", total: 3, imported: 3 },
    {
      ...category,
      table: "editorial_marks",
      what: "标记",
      total: 41,
      imported: 39,
      unmapped: { 这条读不出来: 2 },
    },
    {
      ...category,
      table: "delivery_records",
      action: "留原件",
      what: "文档交付记录（FR-LIB-050）",
      total: 4,
      kept: { "文档交付记录（FR-LIB-050）": 4 },
    },
    {
      ...category,
      table: "working_block_search",
      action: "重建",
      what: "全文搜索索引",
      total: 9,
      rebuilt: 9,
    },
  ],
  notes: { "外观和快捷键没有带过来，要在新版里重新设置": 1 },
};

async function open(page: Page, before?: () => void) {
  await openSettings(page, before);
  await page.evaluate(
    ({ preview, report }) => {
      window.fake.on("legacy.preview", () => preview);
      window.fake.on("legacy.import", () => report);
    },
    { preview: PREVIEW, report: REPORT },
  );
}

async function preview(page: Page) {
  await legacy(page).getByLabel("旧版放数据的文件夹").fill(`"${OLD}"`);
  await button(page, "看看这个文件夹").click();
}

const stopped = (page: Page, code: string, why: string, next: string) =>
  page.evaluate(
    (reason) => {
      for (const name of ["legacy.preview", "legacy.import"] as const) {
        window.fake.on(name, () => {
          throw window.failure({
            code: "LEGACY_IMPORT",
            reason: { kind: "stopped", ...reason },
          });
        });
      }
    },
    { code, why, next },
  );

test("找到旧版，先看预览，再导入，看对账", async ({ page }) => {
  await page.addInitScript(() => {
    (window as { old?: string }).old = "C:\\样例\\默认位置";
  });
  await open(page, () => {
    window.fake.on("legacy.find", () => ({
      found: (window as { old?: string }).old!,
      unfinished: null,
    }));
  });
  await expect(legacy(page)).toContainText("找到了旧版的书稿");
  await button(page, "看看能导入什么").click();
  await expect(legacy(page)).toContainText("3 本书、3 份稿件、41 条标记");
  await expect(legacy(page)).toContainText("大约要占 1.5 GB");
  await expect(legacy(page)).toContainText("撤销历史（12 条）");
  await expect(legacy(page)).toContainText("逐次输入的日志（2 条）");
  await expect(legacy(page)).not.toContainText("working_blocks");
  expect(await sent(page, "legacy.import")).toEqual([]);

  await button(page, "开始导入").click();
  await expect(legacy(page)).toContainText("导入完了");
  const marks = legacy(page).getByRole("row", { name: /标记/ });
  await expect(marks.getByRole("cell")).toHaveText([
    "41",
    "39",
    "2",
    "这条读不出来（2 条）",
  ]);
  await expect(legacy(page)).toContainText("文档交付记录");
  await expect(legacy(page)).not.toContainText("FR-LIB");
  await expect(legacy(page)).not.toContainText("editorial");
  await expect(legacy(page)).not.toContainText("全文搜索索引");
  await expect(legacy(page)).toContainText("由新版自己重新生成");
  await expect(legacy(page)).toContainText("外观和快捷键没有带过来");
  expect(await sent(page, "legacy.import")).toEqual([
    { folder: "C:\\样例\\默认位置" },
  ]);
});

test("自己指定文件夹；磁盘不够时不让开始", async ({ page }) => {
  await open(page);
  await expect(legacy(page)).toContainText("没有找到旧版的书稿");
  await page.evaluate(
    (value) =>
      window.fake.on("legacy.preview", () => ({
        ...value,
        enough_room: false,
      })),
    PREVIEW,
  );
  await preview(page);
  await expect(legacy(page)).toContainText("磁盘空间不够");
  await expect(button(page, "开始导入")).toBeDisabled();
  expect(await sent(page, "legacy.preview")).toEqual([{ folder: OLD }]);
});

test("用系统的窗口选文件夹：选好就看，取消了什么也不动", async ({ page }) => {
  await open(page);
  const pick = (folder: string | undefined) =>
    page.evaluate((folder) => {
      const host = window.fake as Host;
      host.pickFolder = async () => folder;
    }, folder);
  const box = legacy(page).getByLabel("旧版放数据的文件夹");
  await box.fill("D:\\先填的");
  await pick(undefined);
  await button(page, "选文件夹").click();
  await expect(box).toHaveValue("D:\\先填的");
  expect(await sent(page, "legacy.preview")).toEqual([]);

  await pick(OLD);
  await button(page, "选文件夹").click();
  await expect(box).toHaveValue(OLD);
  await expect(button(page, "开始导入")).toBeEnabled();
  expect(await sent(page, "legacy.preview")).toEqual([{ folder: OLD }]);
  // 看一看不等于导入。
  expect(await sent(page, "legacy.import")).toEqual([]);
});

test("旧库正被使用、旧库太新：照实说原因和下一步", async ({ page }) => {
  await open(page);
  await stopped(
    page,
    "LEGACY_IN_USE",
    "旧库正被别的程序占着，抄不出一份完整的。什么也没有导入。",
    "请先关掉旧版软件，再导一次。",
  );
  await preview(page);
  await expect(legacy(page)).toContainText("正被别的程序占着");
  await expect(legacy(page)).toContainText("请先关掉旧版软件");
  await stopped(
    page,
    "LEGACY_VERSION_TOO_NEW",
    "这个库比本版认得的新（修订 200）。什么也没有导入。",
    "请先更新本软件。",
  );
  await preview(page);
  await expect(legacy(page)).toContainText("请先更新本软件");
  await expect(button(page, "开始导入")).toHaveCount(0);
});

test("导到一半磁盘满了：已经导进来的都在", async ({ page }) => {
  await open(page);
  await preview(page);
  await expect(button(page, "开始导入")).toBeEnabled();
  await stopped(
    page,
    "LEGACY_DISK_LOW",
    "磁盘空间不够，导入停下来了。",
    "请腾出空间再导一次，会接着上次做。",
  );
  await button(page, "开始导入").click();
  await expect(legacy(page)).toContainText("已经导进来的都在");
  await expect(legacy(page)).toContainText("请腾出空间");
});

test("慢的时候只说还在做；停下以后说清楚", async ({ page }) => {
  await open(page);
  await preview(page);
  await page.evaluate(() => window.fake.hold("legacy.import"));
  await button(page, "开始导入").click();
  await arrived(page, "legacy.import");
  await page.evaluate(() =>
    window.fake.operation("a", {
      kind: { name: "legacy.import" },
      progress: { done: 5, total: null },
    }),
  );
  await expect(legacy(page)).toContainText("正在导入旧版的内容…");
  await expect(legacy(page).getByRole("progressbar")).not.toHaveAttribute(
    "value",
  );
  await expect(legacy(page)).not.toContainText("还在做");
  await expect(legacy(page)).toContainText("还在做", { timeout: 4000 });
  await legacy(page).getByRole("button", { name: "停下" }).click();
  await expect
    .poll(() => page.evaluate(() => window.fake.cancelled))
    .toEqual([{ kind: "operation", id: "a" }]);
  await stopped(
    page,
    "LEGACY_CANCELLED",
    "导入停下来了。",
    "再导一次，会接着上次做。",
  );
  await page.evaluate(() => window.fake.release("legacy.import"));
  await expect(legacy(page)).toContainText("已经导进来的都在");
  await expect(legacy(page)).toContainText("会接着上次做");
  expect(await sent(page, "legacy.import")).toHaveLength(1);
});

test("导入中途断开：不说什么都没改动，可以接着导", async ({ page }) => {
  await open(page);
  await preview(page);
  await page.evaluate(() => window.fake.hold("legacy.import"));
  await button(page, "开始导入").click();
  await arrived(page, "legacy.import");
  await page.evaluate((folder) => {
    window.fake.operation("a", { kind: { name: "legacy.import" } });
    window.fake.on("legacy.find", () => ({ found: null, unfinished: folder }));
    window.fake.disconnect();
  }, OLD);
  await expect(legacy(page)).toContainText("已经导进来的都在");
  await expect(legacy(page)).toContainText("上次从旧版导入没有导完");
  await expect(legacy(page)).not.toContainText("什么都没有改动");
  await button(page, "看看还剩什么").click();
  await expect(button(page, "开始导入")).toBeEnabled();
});

test("上次没导完的，打开时就提示", async ({ page }) => {
  await open(page, () => {
    window.fake.on("legacy.find", () => ({
      found: null,
      unfinished: "D:\\样例\\没导完",
    }));
  });
  await expect(legacy(page)).toContainText("上次从旧版导入没有导完");
  await button(page, "看看还剩什么").click();
  await expect(legacy(page)).toContainText("3 本书");
  expect(await sent(page, "legacy.preview")).toEqual([
    { folder: "D:\\样例\\没导完" },
  ]);
});

test("导入中刷新：从状态里接上，不再发起，做完照样看得到对账", async ({
  page,
}) => {
  await open(page, () => {
    window.fake.operation("a", { kind: { name: "legacy.import" } });
  });
  await expect(legacy(page)).toContainText("正在导入旧版的内容…");
  await expect(button(page, "看看这个文件夹")).toBeDisabled();
  await page.evaluate(
    (value) =>
      window.fake.operation(
        "a",
        { status: { state: "ended", end: { result: "succeeded" } } },
        { name: "legacy.import", value },
      ),
    REPORT,
  );
  await expect(legacy(page)).toContainText("导入完了");
  expect(await sent(page, "legacy.import")).toEqual([]);
});

test("刷新期间已经停下的，也说清楚", async ({ page }) => {
  await open(page, () => {
    window.fake.operation("a", {
      kind: { name: "legacy.import" },
      status: { state: "ended", end: { result: "cancelled" } },
    });
  });
  await expect(legacy(page)).toContainText(
    "导入停下了。已经导进来的都在，再导一次会接着做。",
  );
});

for (const [width, height] of [
  [1024, 720],
  [1280, 650],
] as const) {
  test(`${width}×${height} 主要的按钮看得见点得着`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await open(page);
    await preview(page);
    await page.evaluate(() => window.fake.operation("x", {}));
    for (const name of [
      "写备份",
      "核对备份",
      "选文件夹",
      "看看这个文件夹",
      "开始导入",
      "先不导",
    ]) {
      const one = button(page, name);
      await one.scrollIntoViewIfNeeded();
      await expect(one, name).toBeInViewport({ ratio: 0.9 });
      await one.click({ trial: true });
    }
    await button(page, "开始导入").click();
    await expect(legacy(page)).toContainText("导入完了");
    const wide = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(wide).toBe(0);
  });
}

test("书库里没有书时的那一块，带编辑到设置页", async ({ page }) => {
  await page.addInitScript(() => (window.found = "C:\\样例\\默认位置"));
  await page.goto("/tests/data/offer.html");
  await expect(page.getByText("找到了旧版的书稿")).toBeVisible();
  await button(page, "从旧版导入").click();
  await expect(page.getByText("现在在：settings")).toBeVisible();
});

test("没找到旧版时，那一块仍留一个入口", async ({ page }) => {
  await page.goto("/tests/data/offer.html");
  await expect(page.getByText("用过旧版？")).toBeVisible();
  await expect(button(page, "从旧版导入")).toBeVisible();
});

test("导到一半碰上坏掉的链接：已经导进来的都在", async ({ page }) => {
  await open(page);
  await preview(page);
  await expect(button(page, "开始导入")).toBeEnabled();
  await stopped(
    page,
    "LEGACY_BROKEN_LINK",
    "旧版里有一个链接指到了不存在的地方。",
    "请修好那个链接再导一次。",
  );
  await button(page, "开始导入").click();
  await expect(legacy(page)).toContainText("已经导进来的都在");
});

test("填着旧版的文件夹，书库一时打不开又好了：填的还在", async ({ page }) => {
  await openSettings(page);
  const folder = page.getByLabel("旧版放数据的文件夹");
  await folder.fill("D:/old");
  const turn = (data: "ready" | "unavailable") =>
    page.evaluate((data) => {
      window.fake.data = { data, unlisted: null };
      return window.app.operations.sync();
    }, data);
  await turn("unavailable");
  await expect(folder).toHaveCount(0);
  await turn("ready");
  await expect(folder).toHaveValue("D:/old");
});
