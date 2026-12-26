// 把稿件文件拖进窗口：到导入页摆出预览。拖得不对、正忙着的，说一句，手里的事不动。

import { expect, type Page, test } from "@playwright/test";
import {
  button,
  caret,
  editor,
  line,
  notice,
  open,
  status,
  title,
} from "./support";

const drop = (page: Page, name: string) =>
  page.evaluate(
    (name) =>
      window.library.dropIn({
        file: { token: name as never, path: `C:/稿件/${name}` },
      }),
    name,
  );
const opened = (page: Page) =>
  page.evaluate(() =>
    window.library.calls.flatMap(({ op }) =>
      op.name === "import.open" ? [op.params.file as string] : [],
    ),
  );

test("拖进来的稿件在导入页摆出预览，回到稿件时没交的字还在", async ({
  page,
}) => {
  await open(page);
  await caret(page, 3);
  await page.keyboard.type("刚打的字");
  await drop(page, "新稿.docx");
  await expect(title(page)).toHaveText("导入新书");
  await expect(page.getByText("新稿.docx").first()).toBeVisible();
  expect(await opened(page)).toEqual(["新稿.docx"]);
  await button(page, "书库").click();
  await button(page, "甲书").click();
  await expect(line(page, 3)).toHaveText(/^刚打的字/);
  await expect(status(page)).toHaveText("已保存");
});

test("导完一份再拖一份，看到的是新的那份", async ({ page }) => {
  await open(page);
  await drop(page, "第一份.docx");
  await expect(page.getByText("第一份.docx").first()).toBeVisible();
  await page.getByRole("button", { name: /^导入|^导进来|^确认/ }).click();
  await expect(page.getByText("导进来了")).toBeVisible();
  await drop(page, "第二份.docx");
  await expect(page.getByText("第二份.docx").first()).toBeVisible();
  await expect(page.getByText("导进来了")).toHaveCount(0);
});

test("上一份还没导完，先问，不替编辑丢掉", async ({ page }) => {
  await open(page);
  await drop(page, "第一份.docx");
  await expect(page.getByText("第一份.docx").first()).toBeVisible();
  await drop(page, "第二份.docx");
  await expect(notice(page)).toContainText("还没有导完");
  await expect(page.getByText("第一份.docx").first()).toBeVisible();
  expect(await opened(page)).toEqual(["第一份.docx"]);
  await button(page, "先导完那一份").click();
  await expect(notice(page)).toBeHidden();
  await drop(page, "第三份.docx");
  await button(page, "不要那一份，读新拖的").click();
  await expect(page.getByText("第三份.docx").first()).toBeVisible();
  await expect(page.getByText("第一份.docx")).toHaveCount(0);
});

test("没读完就换了一份，晚到的那份不冒出来", async ({ page }) => {
  await open(page);
  // 收到就开始读，回话压着，等换了一份才放出来。
  await page.evaluate(() =>
    window.library.hold("import.open", { answered: true }),
  );
  await drop(page, "慢的.docx");
  await expect
    .poll(() => page.evaluate(() => window.app.operations.importing.length))
    .toBe(1);
  await drop(page, "快的.docx");
  await button(page, "不要那一份，读新拖的").click();
  await expect.poll(() => opened(page)).toHaveLength(2);
  await page.evaluate(() => window.library.release("import.open"));
  await expect(page.getByText("快的.docx").first()).toBeVisible();
  await expect(page.getByText("慢的.docx")).toHaveCount(0);
  const closed = await page.evaluate(
    () =>
      window.library.calls.filter(({ op }) => op.name === "import.close")
        .length,
  );
  expect(closed).toBe(1);
});

test("读不了的说清楚，再拖一份好的照样能导", async ({ page }) => {
  await open(page);
  await drop(page, "坏的.docx");
  await expect(notice(page)).toContainText("损坏");
  await drop(page, "好的.docx");
  await expect(page.getByText("好的.docx").first()).toBeVisible();
  await expect(notice(page)).toBeHidden();
});

test("拖得不对只说一句，留在原处，什么也没有读", async ({ page }) => {
  await open(page);
  for (const [refused, said] of [
    ["not_word", "只能拖 Word 文件"],
    ["several", "一次只能拖一个"],
  ] as const) {
    await page.evaluate(
      (refused) => window.library.dropIn({ refused }),
      refused,
    );
    await expect(notice(page)).toContainText(said);
    await expect(editor(page)).toBeVisible();
    await button(page, "知道了").click();
  }
  // 服务还没接上，壳没法告诉它是哪个文件。
  await page.evaluate(() => {
    const { error } = window.failure(
      { code: "SERVICE_INTERRUPTED", reason: { kind: "nothing_written" } },
      { next: "retry", retryable: true },
    );
    window.library.dropIn({ error });
  });
  await expect(notice(page)).toBeVisible();
  await expect(title(page)).toHaveText("甲书");
  expect(await opened(page)).toEqual([]);
});
