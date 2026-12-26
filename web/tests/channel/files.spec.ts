import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page } from "@playwright/test";
import { App, test } from "../scenarios/support/app";
import { bookIds, query } from "../scenarios/support/database";
import { readDocx } from "../scenarios/support/docx";
import { filePath, fixture, publicBook } from "../scenarios/support/files";

// 网页测试的地基：选的文件服务认得，存的文件写得出来，测试自己看得到存下了什么。

const button = (page: Page, name: string) => page.getByRole("button", { name });
const EXPECTED = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL("../../../tests/fixtures09/word/expected.json", import.meta.url),
    ),
    "utf8",
  ),
).files["revised.docx"];

async function toImport(page: Page): Promise<void> {
  await button(page, "导入新书").click();
  await expect(button(page, "选择文件")).toBeVisible();
}

// 服务先认令牌，不认得的说文件用不了。认得以后是出预览还是报别的错，随导入做到哪一步，这里不管。
test("选一个真文件，服务认得这个令牌", async ({ app }) => {
  await toImport(app.page);
  await expect(app.page.getByRole("alert")).toBeHidden();
  app.shell.choose(publicBook(app.data, "luxun-zhaohua-xishi.docx"));
  await button(app.page, "选择文件").click();
  const alert = app.page.getByRole("alert");
  // 等服务答复了，两样总会出来一样。
  await expect(alert.or(button(app.page, "确认导入")).first()).toBeVisible();
  await expect(alert.filter({ hasText: "刚才选的文件用不了了" })).toHaveCount(
    0,
  );
  expect(app.shell.sent).toContainEqual(
    expect.objectContaining({
      call: expect.objectContaining({
        op: expect.objectContaining({ name: "import.open" }),
      }),
    }),
  );
});

// 服务按 LOCALAPPDATA、HOME 找旧版。这台电脑上的默认位置可能有真书稿，测试里的服务只许在自己的数据目录里找。
// 不用 `app`：它一起来就会找一次，要先把环境换成假的。
test("外面摆着旧版书库，测试起的服务也看不见", async ({ context }) => {
  const app = new App(() => context.newPage());
  const outside = filePath(app.data, "outside");
  for (const root of ["", "Library/Application Support"]) {
    const store = join(outside, root, "ai7/production/store");
    mkdirSync(store, { recursive: true });
    writeFileSync(join(store, "ai7.sqlite"), "");
  }
  const before = ["LOCALAPPDATA", "HOME"].map(
    (name) => [name, process.env[name]] as const,
  );
  try {
    for (const [name] of before) process.env[name] = outside;
    await app.start();
    await button(app.page, "设置").click();
    // 这两句都要等服务答复了才有，先等出来一句。
    const none = app.page.getByText("没有找到旧版的书稿");
    const some = app.page.getByText("在这台电脑上找到了旧版的书稿：");
    await expect(none.or(some)).toBeVisible();
    await expect(none).toBeVisible();
  } finally {
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await app.stop();
    app.data.remove();
  }
});

test("空书库开始，同一个数据目录关掉再开，书还在", async ({ app }) => {
  const books = () => query(app.data, "library", "SELECT title FROM books");
  expect(books()).toEqual([]);
  expect(bookIds(app.data)).toEqual([]);

  await app.restart("luxun-zhaohua-xishi.docx");
  await expect(app.page.locator(".ai7-editor p")).toHaveCount(372);
  expect(books()).toEqual([{ title: "luxun-zhaohua-xishi" }]);
  const [book] = bookIds(app.data);
  const paragraphs = () =>
    query(
      app.data,
      { book: book! },
      "SELECT text FROM paragraphs WHERE part = 'body' ORDER BY place",
    );
  const saved = paragraphs();
  expect(saved).toHaveLength(372);
  expect(saved[0]).toEqual({ text: "朝花夕拾" });

  await app.restart();
  expect(books()).toEqual([{ title: "luxun-zhaohua-xishi" }]);
  expect(paragraphs()).toEqual(saved);
});

for (const [what, forge] of [
  ["自己编的令牌", "made_up"],
  ["选来写的令牌拿去读", "for_writing"],
] as const) {
  test(`${what}，服务不认`, async ({ app }) => {
    await toImport(app.page);
    // 在页面和壳之间做手脚：文件是真选了的，页面拿去用的不是那张读的令牌。
    await app.page.evaluate((forge) => {
      const real = window.toShell;
      window.toShell = async (message) => {
        if (message.command !== "pick_file") return real(message);
        if (forge === "for_writing") {
          return real({ ...message, command: "pick_save", name: "" });
        }
        const reply = await real(message);
        const value = reply.value as { token: string };
        return { value: { ...value, token: crypto.randomUUID() } };
      };
    }, forge);
    app.shell.choose(fixture(app.data, "word/chapters.docx"));
    await button(app.page, "选择文件").click();
    await expect(app.page.getByRole("alert")).toContainText(
      "刚才选的文件用不了了",
    );
    await expect(button(app.page, "确认导入")).toHaveCount(0);
    expect(query(app.data, "library", "SELECT title FROM books")).toEqual([]);
  });
}

test("没有吩咐选哪个，就是编辑取消了", async ({ app }) => {
  await toImport(app.page);
  await button(app.page, "选择文件").click();
  await expect(button(app.page, "选择文件")).toBeVisible();
  await expect(app.page.getByRole("alert")).toBeHidden();
});

test("存到测试指定的地方", async ({ app }) => {
  const to = filePath(app.data, "备份.zip");
  await button(app.page, "设置").click();
  app.shell.choose(to);
  await button(app.page, "写备份").click();
  await expect
    .poll(() => statSync(to, { throwIfNoEntry: false })?.size ?? 0, {
      timeout: 30_000,
    })
    .toBeGreaterThan(0);
});

test("解开 .docx 看到的段落、修订和批注，和样例写明的一样", async ({ app }) => {
  const read = await readDocx(app.page, fixture(app.data, "word/revised.docx"));
  // 样例写的是导入后该有的字：组合字符合成一个，制表符成空格。这里读到的是文件里原样的。
  const imported = (all: string[]) =>
    all.map((one) => one.normalize("NFC").replaceAll("\t", " "));
  expect(imported(read.accepted)).toEqual(EXPECTED.clean);
  expect(imported(read.rejected)).toEqual(EXPECTED.original);
  expect(read.revisions.slice(0, 2)).toEqual([
    { kind: "del", author: "样例编辑", text: "表" },
    { kind: "ins", author: "样例编辑", text: "怀表" },
  ]);
  expect(read.revisions.filter(({ kind }) => kind === "format")).toHaveLength(
    2,
  );
  expect(read.comments.map(({ author, text }) => [author, text])).toEqual(
    EXPECTED.comments.map((one: { author: string; body: string }) => [
      one.author,
      one.body,
    ]),
  );
  expect(read.comments[0]!.quote).toBe("看了看表怀表，差");
  expect(read.comments[2]!.quote).toBe("靠岸了。\n第二条船");
  expect(read.comments[3]!.quote).toBe("𠮷丁👍🏽");
});
