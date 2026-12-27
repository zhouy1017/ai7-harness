// 文档页：正式的整个界面，服务是假的（`page.ts`）。这里只管编辑看得见的和会丢字、会写错篇的地方。

import { expect, type Page, test } from "@playwright/test";
import { LINE_END } from "../support/keys";

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const list = (page: Page) =>
  page.getByRole("complementary", { name: "这本书的文档" });
const row = (page: Page, title: string) =>
  list(page).getByRole("button", { name: new RegExp(`^${title}\\s*第`) });
const para = (page: Page) => page.getByRole("textbox", { name: "导语的一段" });
const saved = (page: Page) => page.locator(".ai7-doc-saved");
const chat = (page: Page) =>
  page.getByRole("textbox", { name: "和 AI 改这一篇" });

/** 收到过的某种请求。 */
const calls = (page: Page, name: string) =>
  page.evaluate(
    (name) =>
      window.fake.calls.flatMap((call) =>
        call.op.name === name
          ? [
              {
                id: call.mode === "write" ? call.write_id : undefined,
                params: (call.op as { params: unknown }).params as Record<
                  string,
                  never
                >,
              },
            ]
          : [],
      ),
    name,
  );
const writes = (page: Page) =>
  page.evaluate(() =>
    window.fake.calls.flatMap((call) =>
      call.mode === "write" ? [call.op.name] : [],
    ),
  );

async function open(page: Page): Promise<void> {
  await page.goto("/tests/documents/page.html");
  await expect(page.getByRole("status").first()).toHaveText("已保存");
  await page.evaluate(() => window.app.showsUnfinished.set(true));
  await button(page, "文档").click();
}

async function type(page: Page, text: string): Promise<void> {
  await para(page).click();
  await para(page).press(LINE_END);
  await page.keyboard.type(text);
}

const say = async (page: Page, text: string): Promise<void> => {
  await chat(page).fill(text);
  await chat(page).press("Enter");
};

const openDoc = (page: Page, title: string) => row(page, title).click();

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("清单分组写明第几版、谁改的、依据哪一稿；稿件改过的提醒，小改的注明不影响", async ({
  page,
}) => {
  await open(page);
  await expect(
    list(page).getByRole("list", { name: "宣传文案" }).getByRole("button"),
  ).toHaveText([
    /新闻稿第 2 版 · AI7 写的 · 依据第 1 稿$/,
    /新闻稿（二）.*此后稿件有改动/,
    /内容简介.*有小改，不影响/,
  ]);
  await expect(
    list(page).getByRole("list", { name: "报告" }).getByRole("button"),
  ).toHaveCount(1);
  // 引文核不上的要标出来。
  await expect(page.getByText("▲ 未核实")).toBeVisible();

  await openDoc(page, "新闻稿（二）");
  const stale = page.getByRole("region", { name: "稿件改过了" });
  await expect(stale).toContainText("不会自动重写");
  await stale.getByRole("button", { name: "核对引文" }).click();
  await expect(page.getByRole("list", { name: "牵涉的地方" })).toContainText(
    "引的原文已经不在稿件里",
  );
  expect(await writes(page)).toEqual([]);
});

test("手改自动保存不增版，存为版本才增；存上以前不说已保存", async ({
  page,
}) => {
  await open(page);
  await row(page, "新闻稿").first().click();
  await page.evaluate(() => window.fake.hold("documents.save"));
  await type(page, "加一句。");
  await expect(saved(page)).toHaveText("正在保存手改…");
  await page.evaluate(() => window.fake.release("documents.save"));
  await expect(saved(page)).toHaveText("手改已自动保存，还没存成版本");
  await expect(para(page)).toHaveValue("新闻稿第二版。加一句。");
  expect(
    await page.evaluate(() => window.server.doc("press").versions.length),
  ).toBe(2);
  // 动过的那一节记成编辑改定的。
  const [sent] = await calls(page, "documents.save");
  expect(sent!.params).toMatchObject({
    body: { sections: [{ set_by: "editor" }] },
  });

  await button(page, "第 2 版 · 版本").click();
  await page.getByRole("textbox", { name: "版本的名字" }).fill("送营销前");
  await button(page, "存为版本").click();
  await expect(button(page, "第 3 版 · 版本")).toBeVisible();
  await expect(page.getByRole("list", { name: "全部版本" })).toContainText(
    "第 3 版 · 送营销前",
  );
  await expect(saved(page)).toHaveText("已保存");
});

test("输入法组字时不打断，组完了才存", async ({ page }) => {
  await open(page);
  await row(page, "新闻稿").first().click();
  await para(page).click();
  await para(page).press(LINE_END);
  const session = await page.context().newCDPSession(page);
  await session.send("Input.imeSetComposition", {
    text: "ni",
    selectionStart: 2,
    selectionEnd: 2,
  });
  await page.waitForTimeout(900);
  expect(await calls(page, "documents.save")).toEqual([]);
  // 组字中间来了新的数据，框里的拼音不能被换掉。
  await page.evaluate(() => window.fake.change("documents", "first"));
  await page.waitForTimeout(200);
  await expect(para(page)).toHaveValue("新闻稿第二版。ni");
  await session.send("Input.insertText", { text: "你" });
  await expect(saved(page)).toHaveText("手改已自动保存，还没存成版本");
  await expect(para(page)).toHaveValue("新闻稿第二版。你");
});

test("没存上的字：换篇、换书、重新装入都在，接上只存一次", async ({ page }) => {
  await open(page);
  await row(page, "新闻稿").first().click();
  await page.evaluate(() => window.fake.hold("documents.save"));
  await type(page, "没交完的字");
  await openDoc(page, "内容简介");
  await row(page, "新闻稿").first().click();
  await expect(para(page)).toHaveValue("新闻稿第二版。没交完的字");
  await expect(row(page, "新闻稿").first()).toContainText("手改还没存上");

  // 窗口没了再开：服务里没有收到，本机记着的接着交。
  await page.reload();
  await open(page);
  await row(page, "新闻稿").first().click();
  await expect(para(page)).toHaveValue("新闻稿第二版。没交完的字");
  await expect(saved(page)).toHaveText("手改已自动保存，还没存成版本");
  expect(await calls(page, "documents.save")).toHaveLength(1);
  expect(
    await page.evaluate(() => window.server.doc("press").working!.body),
  ).toMatchObject({
    sections: [{ blocks: [{ text: "新闻稿第二版。没交完的字" }, {}, {}] }],
  });
});

test("交出去没有回音：不说存上了，接上以后用原来的写号查", async ({ page }) => {
  await open(page);
  await row(page, "新闻稿").first().click();
  await page.evaluate(() => window.fake.hold("documents.save"));
  await type(page, "断开时打的。");
  await expect.poll(() => calls(page, "documents.save")).toHaveLength(1);
  await page.evaluate(() => window.fake.disconnect());
  await expect(para(page)).toHaveValue("新闻稿第二版。断开时打的。");
  await page.evaluate(() => window.fake.release("documents.save"));
  await expect(saved(page)).toHaveText("手改已自动保存，还没存成版本");
  const all = await calls(page, "documents.save");
  expect(new Set(all.map(({ id }) => id)).size).toBe(1);
});

test("还没存上时 AI 已经出了新的一版：两份都留着，编辑定", async ({ page }) => {
  await open(page);
  await row(page, "新闻稿").first().click();
  await page.evaluate(() => window.fake.hold("documents.save"));
  await type(page, "我写的。");
  await expect.poll(() => calls(page, "documents.save")).toHaveLength(1);
  await page.evaluate(() => {
    window.server.elsewhere("press", "AI 的新一版。");
    window.fake.release("documents.save");
  });
  const conflict = page.locator(".ai7-doc-conflict");
  await expect(conflict).toBeVisible();
  await expect(para(page)).toHaveValue("新闻稿第二版。我写的。");
  await page.waitForTimeout(900);
  expect(await calls(page, "documents.save")).toHaveLength(1);

  await button(page, "用我写的这一份").click();
  await expect(conflict).toBeHidden();
  await expect(saved(page)).toHaveText("手改已自动保存，还没存成版本");
  expect(
    await page.evaluate(() => window.server.doc("press").versions.length),
  ).toBe(3);
});

test("让 AI 接着改以前，手改先存成一版，字不被盖掉", async ({ page }) => {
  await open(page);
  await row(page, "新闻稿").first().click();
  await type(page, "手改的一句。");
  await say(page, "短一点");
  await expect(page.getByText("这一篇正在写。写完或者取消")).toBeVisible();
  expect(await writes(page)).toEqual([
    "documents.save",
    "documents.save_version",
    "tasks.start",
  ]);
  const [start] = await calls(page, "tasks.start");
  expect(start!.params["request"]).toMatchObject({
    kind: "revise",
    document: "press",
    base: { version: 3, edits: 0 },
    how: { kind: "continue", asked: "短一点" },
  });
  const kept = await page.evaluate(
    () => window.server.doc("press").versions[2]!,
  );
  expect(kept.meta.source).toBe("editor");
  expect(kept.body.sections[0]!.blocks[0]).toMatchObject({
    text: "新闻稿第二版。手改的一句。",
  });
  // 在写时不收新要求，正文也不能改。
  await chat(page).fill("换个开头");
  await expect(button(page, "发送")).toBeDisabled();
  await chat(page).press("Enter");
  await expect(para(page)).toHaveCount(0);
  expect(await calls(page, "tasks.start")).toHaveLength(1);
});

test("点名的不是开着的那一篇、说第几篇、第几版对不上：都先问", async ({
  page,
}) => {
  await open(page);
  await row(page, "新闻稿").first().click();
  for (const asked of [
    "把内容简介改短一点",
    "把第二篇新闻稿改短一点",
    "把第 1 版的导语改一改",
  ]) {
    await say(page, asked);
    await expect(chat(page)).toHaveValue("");
  }
  const talk = page.getByRole("list", { name: "和 AI 说过的" });
  await expect(talk).toContainText("不是同一篇");
  await expect(talk).toContainText("改哪一篇？");
  await expect(talk).toContainText("“新闻稿”现在是第 2 版");
  expect(await writes(page)).toEqual([]);

  await talk.getByRole("button", { name: "打开第 1 版" }).click();
  await expect(page.getByRole("region", { name: "正在看旧版" })).toContainText(
    "第 1 版",
  );
  await page.keyboard.press("Escape");
  await talk.getByRole("button", { name: "内容简介", exact: true }).click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  const [start] = await calls(page, "tasks.start");
  expect(start!.params["request"]).toMatchObject({ document: "synopsis" });
});

test("再写一篇一律新建，不动已有的；卡片写第几版就打开第几版", async ({
  page,
}) => {
  await open(page);
  await row(page, "新闻稿").first().click();
  await say(page, "再写一篇");
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  const [start] = await calls(page, "tasks.start");
  const request = start!.params["request"] as unknown as Record<string, string>;
  expect(request["kind"]).toBe("write");
  expect(request["what"]).toBe("press");
  expect(request["document"]).not.toBe("press");
  await expect(
    page.locator(".ai7-documents > main").getByText("在写…"),
  ).toBeVisible();

  // 写着的时候换到别的页、别的书，写完回来，归在原处。
  await button(page, "稿件").click();
  await page.evaluate(() => window.app.go({ page: "library" }));
  const task = start!.params["task"] as unknown as string;
  await page.evaluate((task) => window.server.finish(task, "第一稿。"), task);
  await page.evaluate(() =>
    window.app.go({ page: "documents", book: "first" as never }),
  );
  await expect(para(page)).toHaveValue("第一稿。");
  const card = page.locator(".ai7-doc-card");
  await expect(card).toContainText("已存至文档 · 新的一篇 · 第 1 版");

  // 又改出第二版以后，第 1 版那张卡打开的还是第 1 版。
  await page.evaluate(
    (id) => window.server.elsewhere(id, "第二稿。"),
    request["document"]!,
  );
  await expect(para(page)).toHaveValue("第二稿。");
  await card.getByRole("button", { name: "打开第 1 版" }).click();
  await expect(page.locator(".ai7-documents > main")).toContainText("第一稿。");
  await expect(page.getByRole("region", { name: "正在看旧版" })).toContainText(
    "第 1 版",
  );
  expect(
    await page.evaluate(() => window.server.doc("press").versions.length),
  ).toBe(2);
});

test("从别处指着第几版过来就开那一版，空着是最新的；每本书各记各的", async ({
  page,
}) => {
  await open(page);
  const go = (document?: string, version?: number) =>
    page.evaluate(
      ([document, version]) =>
        window.app.go({
          page: "documents",
          book: "first" as never,
          ...(document && { document: document as never }),
          ...(version && { version: version as number }),
        }),
      [document, version] as const,
    );
  await go("press", 1);
  await expect(page.locator(".ai7-documents > main")).toContainText(
    "新闻稿第一版。",
  );
  await go("press");
  await expect(para(page)).toHaveValue("新闻稿第二版。");

  const enter = (nth: number) =>
    page.evaluate(
      (nth) => window.app.open(window.fake.books[nth]!.summary, "documents"),
      nth,
    );
  await enter(1);
  await expect(para(page)).toHaveValue("渡口书讯。");
  await button(page, "稿件").click();
  await enter(0);
  await expect(para(page)).toHaveValue("新闻稿第二版。");
});

test("恢复旧版不抹掉提醒；按改动更新要看过确认框才开始", async ({ page }) => {
  await open(page);
  await openDoc(page, "新闻稿（二）");
  await type(page, "改过。");
  await button(page, "第 1 版 · 版本").click();
  await page
    .getByRole("list", { name: "全部版本" })
    .getByRole("button", { name: /第 1 版/ })
    .click();
  await button(page, "恢复到这一版").click();
  await button(page, "确认恢复").click();
  // 手改先成第 2 版，恢复出第 3 版。
  await expect(button(page, "第 3 版 · 版本")).toBeVisible();
  await expect(page.getByRole("region", { name: "稿件改过了" })).toBeVisible();

  await button(page, "按改动更新另起一版").click();
  const box = page.getByRole("dialog");
  await expect(box).toContainText("sample-large");
  expect(await calls(page, "tasks.start")).toEqual([]);
  await box.getByRole("button", { name: "开始" }).click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  const [start] = await calls(page, "tasks.start");
  expect(start!.params["request"]).toMatchObject({
    base: { version: 3, edits: 0 },
    how: { kind: "update" },
  });
});

test("新建：确认框里开始写，取消以后不出版本", async ({ page }) => {
  await open(page);
  await button(page, "新建").click();
  const box = page.getByRole("dialog", { name: "新建文档" });
  await box.getByLabel("书讯").check();
  await box.getByLabel("给谁看").fill("书店");
  await box.getByRole("button", { name: "开始写" }).click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  const [start] = await calls(page, "tasks.start");
  expect(start!.params["request"]).toMatchObject({
    kind: "write",
    what: "book_news",
    audience: "书店",
    channel: "external",
  });
  await page
    .locator(".ai7-documents > main")
    .getByRole("button", { name: "取消任务" })
    .click();
  await expect.poll(() => calls(page, "tasks.change")).toHaveLength(1);
});

test("存版本没有回音：给查一下结果，不说存好了，也不自己再点", async ({
  page,
}) => {
  await open(page);
  await row(page, "新闻稿").first().click();
  await button(page, "第 2 版 · 版本").click();
  await page.evaluate(() => window.fake.hold("documents.save_version"));
  await page.getByRole("textbox", { name: "版本的名字" }).fill("送审");
  await button(page, "存为版本").click();
  await expect
    .poll(() => calls(page, "documents.save_version"))
    .toHaveLength(1);
  await page.evaluate(() => window.fake.disconnect());
  const check = button(page, "查一下结果");
  await expect(check).toBeVisible();
  await expect(page.getByRole("textbox", { name: "版本的名字" })).toHaveValue(
    "送审",
  );
  await page.waitForTimeout(500);
  expect(await calls(page, "documents.save_version")).toHaveLength(1);
  await page.evaluate(() => window.fake.release("documents.save_version"));
  await check.click();
  await expect(button(page, "第 3 版 · 版本")).toBeVisible();
  const all = await calls(page, "documents.save_version");
  expect(all[1]!.id).toBe(all[0]!.id);
});

test("手改还没存上时，不让 AI 开始改；写开始没开始说不准时不自己再发", async ({
  page,
}) => {
  await open(page);
  await row(page, "新闻稿").first().click();
  await page.evaluate(() =>
    window.fake.on("documents.save", () => {
      throw window.fake.refusal("DOCUMENT_REFUSED", "from_old_version");
    }),
  );
  await type(page, "存不上的字");
  await expect(page.getByRole("alert")).toContainText("手改还没有存上");
  await say(page, "短一点");
  await expect(page.getByRole("list", { name: "和 AI 说过的" })).toContainText(
    "手头的字还没有存上",
  );
  await expect(chat(page)).toHaveValue("短一点");
  await expect(para(page)).toHaveValue("新闻稿第二版。存不上的字");
  expect(await calls(page, "tasks.start")).toEqual([]);

  await openDoc(page, "内容简介");
  await page.evaluate(() => window.fake.hold("tasks.start"));
  await say(page, "短一点");
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  await page.evaluate(() => window.fake.disconnect());
  await expect(button(page, "查一下结果")).toBeVisible();
  await expect(chat(page)).toHaveValue("");
  await page.waitForTimeout(500);
  expect(await calls(page, "tasks.start")).toHaveLength(1);
});

for (const size of [
  { width: 1024, height: 720 },
  { width: 1920, height: 1080 },
]) {
  test(`${size.width}×${size.height}：看得见、点得着，键盘走得通`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await open(page);
    await row(page, "新闻稿").first().focus();
    await page.keyboard.press("Enter");
    await expect(para(page)).toBeInViewport();
    if (size.width < 1280) {
      await expect(chat(page)).toHaveCount(0);
      await button(page, "和 AI 改这一篇").focus();
      await page.keyboard.press("Enter");
    }
    await expect(chat(page)).toBeInViewport();
    await expect(button(page, "新建")).toBeInViewport();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await chat(page).focus();
    await page.keyboard.type("短一点");
    await page.keyboard.press("Enter");
    await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  });
}
