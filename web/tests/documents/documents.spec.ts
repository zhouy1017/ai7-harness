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
  await page.waitForTimeout(700);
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
  const [restored] = await calls(page, "documents.restore");
  expect(restored!.params).toMatchObject({
    version: 1,
    base: { version: 1, edits: 1 },
  });
  await expect(para(page)).toHaveValue("另一篇。");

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
  const talk = page.getByRole("list", { name: "和 AI 说过的" });
  await expect(talk).toContainText("有没有开始还说不准");
  await expect(talk).not.toContainText("开始了。");
  await expect(talk).not.toContainText("样子上改");
  await expect(page.locator(".ai7-doc-card")).toHaveCount(0);
});

/** 库整个换回了较早的样子：从备份恢复过。 */
const rewind = () => {
  const one = window.server.doc("press");
  delete one.working;
  one.summary = {
    ...one.summary,
    at: { version: 2, edits: 0 },
    last_by: "ai7",
  };
  window.fake.receipts.clear();
  window.app.go({ page: "library" });
  window.app.release("first" as never);
};

for (const restarts of [true, false]) {
  test(`从备份恢复以后（服务${restarts ? "重启了" : "没有重启"}）：画面、存版和让 AI 改都照库里的`, async ({
    page,
  }) => {
    await open(page);
    await row(page, "新闻稿").first().click();
    await type(page, "备份以后写的");
    await expect(saved(page)).toHaveText("手改已自动保存，还没存成版本");

    await page.evaluate(rewind);
    await page.evaluate((restarts) => {
      window.app.swapped(restarts);
      window.app.cache.missed();
      if (restarts) window.fake.disconnect();
      else window.fake.change("documents", "first");
    }, restarts);
    await page.waitForTimeout(300);
    await page.evaluate(() =>
      window.app.open(window.fake.books[0]!.summary, "documents"),
    );
    await expect(para(page)).toHaveValue("新闻稿第二版。");
    await expect(saved(page)).toHaveText("已保存");

    await say(page, "短一点");
    await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
    const [start] = await calls(page, "tasks.start");
    expect(start!.params["request"]).toMatchObject({
      base: { version: 2, edits: 0 },
    });
    expect(await calls(page, "documents.save_version")).toEqual([]);
  });
}

test("连着打字不停手，也隔一会儿交一次", async ({ page }) => {
  await open(page);
  await row(page, "新闻稿").first().click();
  await para(page).click();
  await para(page).press(LINE_END);
  for (let nth = 0; nth < 22; nth++) {
    await page.keyboard.type("字");
    await page.waitForTimeout(200);
  }
  expect((await calls(page, "documents.save")).length).toBeGreaterThan(0);
});

test("本机记不下的，说出来", async ({ page }) => {
  await page.addInitScript(() => {
    IDBDatabase.prototype.transaction = () => {
      throw new DOMException("盘满了", "QuotaExceededError");
    };
  });
  await open(page);
  await row(page, "新闻稿").first().click();
  await page.evaluate(() => window.fake.hold("documents.save"));
  await type(page, "记不下的字");
  await expect(
    page.getByRole("alert").filter({ hasText: "没有记下这些字" }),
  ).toBeVisible();
});

test("话里指着别的篇、说了要另写、说了第几版：认得出来，不直接改开着的", async ({
  page,
}) => {
  await open(page);
  const judge = (here: string, said: string[]) =>
    page.evaluate(
      async ([here, said]) => {
        const path = "/src/pages/documents/intent.ts";
        const { intentOf } = await import(/* @vite-ignore */ path);
        const all = window.server.docs.map((one) => one.summary);
        const at = all.find((one) => one.id === here)!;
        return (said as string[]).map((text) => {
          const got = intentOf(text, all, at);
          const what =
            got.op === "new"
              ? got.kind
              : got.op === "which"
                ? got.choices.map((one: { id: string }) => one.id).join("+")
                : got.op === "oldVersion"
                  ? String(got.want)
                  : "";
          return `${text} → ${got.op} ${what}`.trim();
        });
      },
      [here, said] as const,
    );
  const each = async (here: string, cases: [string, string][]) =>
    expect(
      await judge(
        here,
        cases.map(([said]) => said),
      ),
    ).toEqual(cases.map(([said, want]) => `${said} → ${want}`));

  await each("press", [
    ["新建一篇", "askKind"],
    ["新建一篇新闻稿", "new press"],
    ["再写两篇新闻稿", "new press"],
    ["再写一篇", "new press"],
    ["再写", "new press"],
    ["再做一篇", "new press"],
    ["再要一篇", "new press"],
    ["再给我一篇新闻稿", "new press"],
    ["再生成一篇新闻稿", "new press"],
    ["再写新闻稿", "new press"],
    ["另写新闻稿", "new press"],
    ["再来一个", "new press"],
    ["照这篇再写一篇", "new press"],
    ["写个书讯", "new book_news"],
    ["把第二份新闻稿改短一点", "which press+press2"],
    ["把新闻稿(二)改短", "which press2+press"],
    ["把新闻稿（二）改短", "which press2+press"],
    ["把新闻稿二改短", "which press+press2"],
    ["第二个新闻稿", "which press+press2"],
    ["另一份新闻稿", "which press+press2"],
    ["另一个改短一点", "which report+press+press2+synopsis+other"],
    ["两篇新闻稿都改短一点", "which press+press2"],
    ["把内容简介和新闻稿都改短", "which synopsis+press"],
    ["那份也改一下", "which report+press+press2+synopsis+other"],
    ["把第十二版的开头改一改", "oldVersion 12"],
    ["把第１版的导语改一改", "oldVersion 1"],
    ["照初版改", "oldVersion 1"],
    ["把推荐语改短", "none"],
    ["把简介改短一点", "which synopsis+press"],
    // 说的就是这一篇：照直改。
    ["短一点", "revise"],
    ["换个开头", "revise"],
    ["再写一个结尾", "revise"],
    ["另写个开头", "revise"],
    ["另起一段说说作者", "revise"],
    ["把这一篇改短", "revise"],
    ["把这篇新闻稿的第二个小标题改一下", "revise"],
    ["第二段太长，缩一下篇幅", "revise"],
    ["把前两段合并", "revise"],
    ["加一句：本书初版于2001年", "revise"],
    ["新闻稿八百字以内", "revise"],
    ["新闻稿200字左右", "revise"],
    ["新闻稿三句话就够", "revise"],
  ]);
  await each("synopsis", [
    ["把内容简介和新闻稿都改短", "which press+synopsis"],
    ["把内容简介改短", "revise"],
  ]);
});

test("重名的两篇：追问的按钮分得出是哪一篇", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const one = window.server.doc("press2");
    one.summary = { ...one.summary, title: "新闻稿", audience: "书店" };
    one.versions.at(-1)!.title = "新闻稿";
    window.fake.change("documents", "first");
  });
  await row(page, "内容简介").click();
  await say(page, "把新闻稿改短");
  const talk = page.getByRole("list", { name: "和 AI 说过的" });
  await expect(talk.getByRole("button")).toHaveText([
    /^新闻稿（第 2 版，.*改过）$/,
    /^新闻稿（第 1 版，给书店看，.*改过）$/,
    "改开着的这篇：内容简介",
  ]);
});

test("点名别的文种、没有这一种：先问；追问里选了篇还要核版本", async ({
  page,
}) => {
  await open(page);
  await row(page, "内容简介").click();
  const talk = page.getByRole("list", { name: "和 AI 说过的" });
  await say(page, "把推荐语改短");
  await expect(talk).toContainText("这本书还没有编辑推荐语");
  await say(page, "把新闻稿第 1 版改短");
  await expect(talk).toContainText("不是同一篇");
  await talk.getByRole("button", { name: "新闻稿", exact: true }).click();
  await expect(talk).toContainText("“新闻稿”现在是第 2 版");
  await page.waitForTimeout(500);
  expect(await writes(page)).toEqual([]);
});

test("追问的按钮连点两下，只开一个任务；点过的变灰", async ({ page }) => {
  await open(page);
  await row(page, "新闻稿").first().click();
  await say(page, "写一篇短的");
  const talk = page.getByRole("list", { name: "和 AI 说过的" });
  const pick = talk.getByRole("button", { name: "书讯", exact: true });
  await pick.dblclick();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  await page.waitForTimeout(500);
  expect(await calls(page, "tasks.start")).toHaveLength(1);
  await row(page, "新闻稿").first().click();
  await expect(pick).toBeDisabled();
});

test("一篇上的事还没有回话：再说一句不收，连点存版只存一次", async ({
  page,
}) => {
  await open(page);
  await row(page, "新闻稿").first().click();
  await page.evaluate(() => window.fake.hold("tasks.start"));
  await say(page, "短一点");
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  await chat(page).fill("换个开头");
  await expect(button(page, "发送")).toBeDisabled();
  await chat(page).press("Enter");
  await page.waitForTimeout(500);
  expect(await calls(page, "tasks.start")).toHaveLength(1);
  // 发出去以后框里又打的字留着。
  await page.evaluate(() => window.fake.release("tasks.start"));
  await expect(page.getByText("这一篇正在写。写完或者取消")).toBeVisible();
  await expect(chat(page)).toHaveValue("换个开头");

  await openDoc(page, "内容简介");
  await button(page, "第 1 版 · 版本").click();
  await page.evaluate(() => window.fake.hold("documents.save_version"));
  await page.getByRole("textbox", { name: "版本的名字" }).fill("送审");
  await button(page, "存为版本").dblclick();
  await page.waitForTimeout(500);
  expect(await calls(page, "documents.save_version")).toHaveLength(1);
});

test("没发出去的话各篇分开；组字时的回车不发", async ({ page }) => {
  await open(page);
  await row(page, "新闻稿").first().click();
  await chat(page).fill("没发的话");
  await openDoc(page, "内容简介");
  await expect(chat(page)).toHaveValue("");
  await row(page, "新闻稿").first().click();
  await expect(chat(page)).toHaveValue("没发的话");
  await chat(page).dispatchEvent("keydown", {
    key: "Enter",
    isComposing: true,
  });
  await page.waitForTimeout(500);
  await expect(chat(page)).toHaveValue("没发的话");
  expect(await writes(page)).toEqual([]);
});

test("以前发过、结果不明的：同意了才重发，带上重发的号", async ({ page }) => {
  await open(page);
  await row(page, "新闻稿").first().click();
  await page.evaluate(() => {
    const sample = window.fake.reply(
      "tasks.preview",
      "sent_before_and_unknown",
    );
    window.fake.on("tasks.preview", () => ({ ...sample, review: null }));
    window.fake.on("tasks.start", ({ resend }) => {
      if (resend.length === 0) {
        throw window.fake.refusal("TASK_REFUSED", "resend_unconfirmed");
      }
    });
  });
  await say(page, "短一点");
  const box = page.getByRole("dialog");
  const go = box.getByRole("button", { name: "开始" });
  await expect(go).toBeDisabled();
  await box.getByRole("checkbox").check();
  await go.click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(2);
  const [, again] = await calls(page, "tasks.start");
  const unknown = await page.evaluate(() =>
    window.fake
      .reply("tasks.preview", "sent_before_and_unknown")
      .unknown.map(({ attempt }) => attempt),
  );
  expect(again!.params["resend"]).toEqual(unknown);
});

test("没有配模型：新建和改都开始不了", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const sample = window.fake.reply("tasks.preview", "no_model");
    window.fake.on("tasks.preview", () => ({ ...sample, review: null }));
  });
  await button(page, "新建").click();
  const box = page.getByRole("dialog", { name: "新建文档" });
  await expect(box).toContainText("还没有配");
  await expect(box.getByRole("button", { name: "开始写" })).toBeDisabled();
});

test("稿件改得要更新的、看旧版时，提醒都在；旧版带来的只能看", async ({
  page,
}) => {
  await open(page);
  await page.evaluate(() => {
    const press = window.server.doc("press");
    press.summary = { ...press.summary, standing: "needs_update" };
    const synopsis = window.server.doc("synopsis");
    synopsis.summary = { ...synopsis.summary, read_only: true };
    window.fake.change("documents", "first");
  });
  await row(page, "新闻稿").first().click();
  const stale = page.getByRole("region", { name: "稿件改过了" });
  await expect(stale).toBeVisible();
  await button(page, "第 2 版 · 版本").click();
  await page
    .getByRole("list", { name: "全部版本" })
    .getByRole("button", { name: /第 1 版/ })
    .click();
  await expect(page.getByRole("region", { name: "正在看旧版" })).toBeVisible();
  await expect(stale).toBeVisible();

  await openDoc(page, "内容简介");
  await expect(page.getByText("旧版带来的，只能看和导出。")).toBeVisible();
  await expect(page.locator(".ai7-documents > main textarea")).toHaveCount(0);
  await expect(chat(page)).toHaveCount(0);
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
