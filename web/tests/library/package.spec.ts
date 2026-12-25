// 从备份恢复和合并：看清楚才动手，两边都改过的由编辑选。

import { expect, test } from "@playwright/test";
import { button, openLibrary, sent } from "./open";

/** 一份打得开的备份包。`scope` 由各测试改。 */
function withPackage() {
  window.fake.picked = { token: "t" as never, path: "D:/备份/周五.zip" };
  const book = (id: string, title: string) => ({ id: id as never, title });
  window.fake.on("backup.open", ({ package: id }) => ({
    package: id,
    scope: { kind: "library" as const },
    created_at: 1_700_000_000,
    program: "0.9.0",
    books: [
      { book: book("first", "桂花巷"), here: "newer_here" as const },
      { book: book("second", "渡口"), here: "same" as const },
    ],
    missing: [
      {
        what: "book" as const,
        book: book("x", "坏掉的书"),
        why: "corrupt" as const,
      },
    ],
    only_here: [book("y", "新来的书")],
  }));
  window.fake.on("backup.close", () => {});
  window.fake.on("backup.restore", () => ({
    books: 2,
    replaced: "D:/数据/backups/换库前的备份.zip",
    restarting: true,
  }));
  window.fake.on("merge.open", ({ package: id }) => ({
    package: id,
    lines: [
      {
        what: "text" as const,
        added: 1,
        same: 2,
        updated: 0,
        kept: 0,
        conflicts: 2,
      },
    ],
    conflicts: 2,
    left_out: ["settings" as const],
  }));
  window.fake.on("merge.books", () => ({
    items: [
      {
        book: book("first", "桂花巷"),
        result: { result: "conflicts" as const, count: 2 },
      },
      {
        book: book("z", "同名书"),
        result: { result: "same_title" as const, here: "y" as never },
      },
    ],
    unreadable: [],
    next: null,
  }));
  window.fake.on("merge.conflicts", () => ({
    items: ["甲", "乙"].map((record) => ({
      record,
      what: "text" as const,
      book: book("first", "桂花巷"),
      ours: `现在的${record}`,
      theirs: record === "乙" ? null : `备份的${record}`,
    })),
    unreadable: [],
    next: null,
  }));
  window.fake.on("merge.apply", () => ({
    lines: [],
    replaced: "D:/数据/backups/换库前的备份.zip",
    restarting: true,
  }));
}

async function openPackage(page: Parameters<typeof openLibrary>[0]) {
  await openLibrary(page, withPackage);
  await button(page, "从备份恢复或合并").click();
  await button(page, "选择备份包").click();
}

test("换整个书库以前说清会丢什么，点了确认才动", async ({ page }) => {
  await openPackage(page);
  await expect(page.getByText("《坏掉的书》整本没有带上")).toBeVisible();
  await expect(page.getByText("《新来的书》")).toBeVisible();
  await button(page, "用这份备份换掉整个书库").click();
  await expect(page.getByText("换完书库里就没有了")).toBeVisible();
  await expect(page.getByText("注意：《桂花巷》")).toBeVisible();
  expect(await sent(page, "backup.restore")).toHaveLength(0);
  await button(page, "确认恢复").click();
  await expect(page.getByText("恢复好了，2 本书。")).toBeVisible();
  await expect(page.getByText("换库前的备份.zip")).toBeVisible();
  const [asked] = await sent(page, "backup.restore");
  expect(asked).toMatchObject({ scope: { kind: "library" } });
});

test("单本书的备份包不给换整个书库", async ({ page }) => {
  await openLibrary(page, withPackage);
  await page.evaluate(() => {
    window.fake.on("backup.open", ({ package: id }) => ({
      package: id,
      scope: { kind: "book" as const, book: "first" as never },
      created_at: 1_700_000_000,
      program: "0.9.0",
      books: [
        {
          book: { id: "first" as never, title: "桂花巷" },
          here: "same" as const,
        },
      ],
      missing: [],
      only_here: [],
    }));
  });
  await button(page, "从备份恢复或合并").click();
  await button(page, "选择备份包").click();
  await expect(page.getByText("不能拿来换掉整个书库")).toBeVisible();
  await expect(button(page, "用这份备份换掉整个书库")).toBeHidden();
  await button(page, "只恢复《桂花巷》").click();
  await expect(
    page.getByText("书名、作者、责编和书系还用现在的"),
  ).toBeVisible();
});

test("打不开的包照实说，现在的书稿不受影响", async ({ page }) => {
  await openLibrary(page, withPackage);
  await page.evaluate(() => {
    window.fake.on("backup.open", () => {
      throw window.failure(
        { code: "STORAGE_FAILED", reason: { kind: "package_damaged" } },
        { next: "choose_another_package" },
      );
    });
  });
  await button(page, "从备份恢复或合并").click();
  await button(page, "选择备份包").click();
  await expect(page.getByText("打不开，或者已经损坏")).toBeVisible();
  await expect(button(page, "换一份备份包")).toBeVisible();
  await expect(button(page, "选择备份包")).toBeVisible();
});

test("两边都改过的每一处选好了才能合并", async ({ page }) => {
  await openPackage(page);
  await button(page, "合并进现在的书库").click();
  await expect(page.getByText("《同名书》：书库里有一本同名")).toBeVisible();
  await expect(page.getByText("删掉了")).toBeVisible();
  await expect(button(page, "开始合并")).toBeDisabled();
  await page.getByLabel("用备份里的：备份的甲").check();
  await expect(button(page, "开始合并")).toBeDisabled();
  await page.getByLabel("用现在的：现在的乙").check();
  await button(page, "开始合并").click();
  await expect(page.getByText("合并好了。")).toBeVisible();
  const [asked] = await sent(page, "merge.apply");
  expect(asked).toMatchObject({
    choices: [
      { record: "甲", take: "theirs" },
      { record: "乙", take: "ours" },
    ],
    others: null,
  });
});

test("书库在比较以后又改过：不合并，重新比一遍", async ({ page }) => {
  await openPackage(page);
  await page.evaluate(() => {
    window.fake.on("merge.apply", () => {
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
  await button(page, "合并进现在的书库").click();
  await page.getByLabel("没有一处处选的，都").selectOption("ours");
  await button(page, "开始合并").click();
  await expect(page.getByText("书目刚刚在别处改过")).toBeVisible();
  await button(page, "看看现在的样子").click();
  await expect
    .poll(async () => (await sent(page, "merge.open")).length)
    .toBe(2);
  await expect(button(page, "开始合并")).toBeDisabled();
});
