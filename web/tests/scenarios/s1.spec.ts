import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page } from "@playwright/test";
import type { DataDir } from "../support/shell";
import { test } from "./support/app";
import { bookIds, query } from "./support/database";
import { filePath, fixture } from "./support/files";

// S1 初审的开头：选一个 Word 文件，看预览，改章节，确认。每一步都看三处：界面、书库、落盘的文件。

const EXPECTED = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL("../../../tests/fixtures09/word/expected.json", import.meta.url),
    ),
    "utf8",
  ),
).files as Record<string, { clean: string[] }>;

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const chapters = (page: Page) => page.getByRole("textbox", { name: /项章名/ });

/** 导入页上选这个文件。 */
async function choose(
  app: { page: Page; shell: { choose(path: string): void } },
  path: string,
): Promise<void> {
  app.shell.choose(path);
  await button(app.page, "选择文件").click();
}

/** 存下的原件，文件名就是内容的 SHA-256。 */
function originals(data: DataDir): string[] {
  const folder = join(data.path, "originals");
  return existsSync(folder) ? readdirSync(folder) : [];
}

const digest = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");
const hex = (bytes: unknown): string =>
  Buffer.from(bytes as Uint8Array).toString("hex");

/** 书库里、盘上都没有书，也没有写到一半的。 */
function expectNothing(data: DataDir): void {
  expect(query(data, "library", "SELECT title FROM books")).toEqual([]);
  expect(bookIds(data)).toEqual([]);
  expect(originals(data)).toEqual([]);
  const half = readdirSync(data.path).filter((name) => name.endsWith(".part"));
  expect(half).toEqual([]);
}

/** 日志和退出记录里没有这几句话。 */
function expectUnsaid(data: DataDir, words: string[]): void {
  const log = readFileSync(join(data.path, "log.txt"), "utf8");
  const runs = JSON.stringify(
    query(data, "library", "SELECT * FROM service_runs"),
  );
  // 先看日志确实记着这几次导入，不是找错了地方。
  expect(log).toContain("import.open");
  for (const one of words) {
    // 不用 `not.toContain`：它不过时会把整份日志打出来。
    expect(log.includes(one), `日志里有“${one}”`).toBe(false);
    expect(runs.includes(one), `退出记录里有“${one}”`).toBe(false);
  }
}

test("选文件，看到重号和缺章，改好，连点确认，只建了这一本", async ({
  app,
}) => {
  const { data, page } = app;
  const file = fixture(data, "word/chapters.docx");
  const clean = EXPECTED["chapters.docx"]!.clean;
  await button(page, "导入新书").click();
  await choose(app, file);

  // 预埋的四处都指得出来。
  await expect(page.getByText(/^chapters\.docx：6 章，12 段/)).toBeVisible();
  const issues = page.getByRole("region", { name: "请看一看" });
  await expect(issues.getByRole("listitem")).toHaveText([
    /^第 6 段 章号和第 4 段的重复第二章　收帆$/,
    /^第 8 段 这一章前面缺了第三章第四章　靠岸$/,
    /^第 8 段 这一章只有标题，没有正文第四章　靠岸$/,
    /^第 12 段 像是乱码/,
  ]);
  await expect(chapters(page)).toHaveCount(6);
  await expect(chapters(page).nth(2)).toHaveValue("第二章　收帆");
  expectNothing(data);

  // 重号的那一章改成第三章，两处问题一起没有了；空的那一章并到上一章。
  await chapters(page).nth(2).fill("第三章　收帆");
  await chapters(page).nth(2).blur();
  await expect(issues.getByRole("listitem")).toHaveCount(2);
  await button(page, "并到上一章").nth(2).click();
  await expect(chapters(page)).toHaveCount(5);
  await page.getByRole("textbox", { name: "书名" }).fill("自拟的潮信");
  expectNothing(data);

  await button(page, "确认导入").dblclick();
  await expect(page.getByText("导进来了")).toBeVisible();
  await expect(page.getByText(/^5 章，12 段，\d+ 字。$/)).toBeVisible();

  // 书库里只有一本，是刚才看过、改过的样子。
  const [book, ...more] = query(data, "library", "SELECT * FROM books");
  expect(more).toEqual([]);
  expect(book).toMatchObject({
    title: "自拟的潮信",
    state: "ready",
    paragraphs: 12,
  });
  expect(bookIds(data)).toEqual([book!.id]);
  const inBook = (sql: string) =>
    query(data, { book: book!.id as string }, sql);
  expect(
    inBook("SELECT text FROM paragraphs WHERE part = 'body' ORDER BY place"),
  ).toEqual(clean.map((text) => ({ text })));
  // 没有改过名的章，就叫开头那一段的字，不另存一份。
  expect(
    inBook(
      `SELECT coalesce(c.title, p.text) AS title FROM chapters AS c JOIN paragraphs AS p ON p.id = c.opens
       ORDER BY p.place`,
    ).map(({ title }) => title),
  ).toEqual([
    "第一章　出海",
    "第二章　起风",
    "第三章　收帆",
    "第五章　卸货",
    "第六章　过秤",
  ]);
  expect(inBook("SELECT number FROM rounds")).toEqual([{ number: 1 }]);
  const [source, ...others] = inBook("SELECT * FROM sources");
  expect(others).toEqual([]);
  expect(source).toMatchObject({ name: "chapters.docx", converted: null });
  expect(JSON.parse(source!.detail as string)).toMatchObject({
    format: "docx",
    revisions: "as_marks",
  });

  // 原件一个字节不差地留了一份，编辑选的那个文件没有动。
  const bytes = readFileSync(file);
  expect(originals(data)).toEqual([digest(bytes)]);
  expect(hex(source!.original)).toBe(digest(bytes));
  const kept = readFileSync(join(data.path, "originals", digest(bytes)));
  expect(kept.equals(bytes)).toBe(true);
  expect(bytes.equals(readFileSync(fixture(data, "word/chapters.docx")))).toBe(
    true,
  );

  // 打开就是这一稿；关掉再开还在。
  await button(page, "打开这本书").click();
  await expect(page.locator(".ai7-bar h1")).toHaveText("自拟的潮信");
  await expect(page.locator(".ai7-editor p")).toHaveText(clean);
  await app.restart();
  await expect(app.page.locator(".ai7-bar h1")).toHaveText("自拟的潮信");
  await expect(app.page.locator(".ai7-editor p")).toHaveText(clean);
  expectUnsaid(data, ["自拟的潮信", "chapters", clean[2]!, clean[1]!]);
});

test("带修订的旧格式稿子导进已经建好的空书，两份原件都留着", async ({
  app,
}) => {
  const { data, page } = app;
  await button(page, "新建一本书").click();
  await page.getByRole("textbox", { name: "书名" }).fill("先建的书");
  await button(page, "建这本书").click();
  await button(page, "导入稿件").click();
  const file = fixture(data, "word-doc/sample.doc");
  await choose(app, file);
  await expect(page.getByText("导进《先建的书》。")).toBeVisible();
  await expect(page.getByText(/这是旧格式的文件，已经转换过/)).toBeVisible();
  await button(page, "确认导入").dblclick();
  await expect(page.getByText("导进来了")).toBeVisible();
  await expect(page.getByText(/带来 \d+ 条修改建议、\d+ 条批注/)).toBeVisible();

  const books = query(data, "library", "SELECT id, title FROM books");
  expect(books).toEqual([{ id: expect.any(String), title: "先建的书" }]);
  const inBook = (sql: string) =>
    query(data, { book: books[0]!.id as string }, sql);
  const [source, ...others] = inBook("SELECT * FROM sources");
  expect(others).toEqual([]);
  expect(source!.name).toBe("sample.doc");
  expect(inBook("SELECT number FROM rounds")).toEqual([{ number: 1 }]);
  const marks = inBook("SELECT kind, source FROM marks");
  expect(marks.length).toBeGreaterThan(0);

  const kept = originals(data);
  expect(kept.toSorted()).toEqual(
    [hex(source!.original), hex(source!.converted)].toSorted(),
  );
  expect(hex(source!.original)).toBe(digest(readFileSync(file)));
  // 转换出来的那一份是完整的 Word 文件，内容和它的名字对得上。
  const converted = readFileSync(
    join(data.path, "originals", hex(source!.converted)),
  );
  expect(digest(converted)).toBe(hex(source!.converted));
  expect(converted.subarray(0, 2).toString()).toBe("PK");

  await button(page, "打开这本书").click();
  await expect(page.locator(".ai7-bar h1")).toHaveText("先建的书");
  const [first] = inBook(
    "SELECT text FROM paragraphs WHERE part = 'body' ORDER BY place LIMIT 1",
  );
  await expect(page.locator(".ai7-editor p").first()).toHaveText(
    first!.text as string,
  );
});

test("读不了的、中途不导的，什么都没有留下，日志里也没有稿子的话", async ({
  app,
}) => {
  const { data, page } = app;
  await button(page, "导入新书").click();
  const alert = page.getByRole("alert");
  // 一份读不了的文件，里面和名字里都是自拟的话。
  const words = "哨兵写在潮水退去的那一夜";
  const broken = filePath(data, "哨兵的稿子.docx");
  writeFileSync(broken, `PK${words}`);
  for (const [file, why] of [
    [broken, "这个文件不完整，或者已经损坏"],
    [fixture(data, "word/encrypted.docx"), "这个文件设了密码"],
    [fixture(data, "word/macro.docx"), "这个文件里带着会自己运行的程序"],
  ] as const) {
    await choose(app, file);
    await expect(alert).toContainText(why);
    await expect(button(page, "换一个文件")).toBeVisible();
    await button(page, "知道了").click();
    await expect(chapters(page)).toHaveCount(0);
  }

  // 看过预览、改过章名，又不导了。
  await choose(app, fixture(data, "word/revised.docx"));
  await expect(button(page, "确认导入")).toBeEnabled();
  await chapters(page).first().fill("哨兵章");
  await chapters(page).first().blur();
  await button(page, "取消").click();
  await expect(button(page, "选择文件")).toBeVisible();
  await expect(alert).toBeHidden();
  await app.stop();
  expectNothing(data);
  expectUnsaid(data, [
    "哨兵",
    words,
    basename(broken),
    "revised",
    EXPECTED["revised.docx"]!.clean[3]!,
  ]);
});
