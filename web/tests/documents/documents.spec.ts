// 文档页：正式的整个界面，服务是假的（`page.ts`）。这里管清单、手改、版本：编辑看得见的和会丢字的地方。
// 和 AI 说话的在 `talk.spec.ts`，强行结束的在 `crash.spec.ts`。

import { expect, type Page, test } from "@playwright/test";
import { LINE_END } from "../support/keys";
import {
  button,
  calls,
  chat,
  compose,
  left,
  list,
  main,
  open,
  openDoc,
  para,
  row,
  saved,
  say,
  type,
  versionRow,
  writes,
} from "./helpers";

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

const conflict = (page: Page) => page.locator(".ai7-doc-conflict");
/** 服务里“新闻稿”没存成版的手改。 */
const working = (page: Page) =>
  page.evaluate(() => window.server.doc("press").working);

for (const [how, now] of [
  ["AI 写好的新一版", "AI 写好的第三版。"],
  ["刚恢复的那一版", "新闻稿第一版。"],
] as const) {
  test(`正组着字，${how}读到了：框不动；组完说对不上，两份都留着`, async ({
    page,
  }) => {
    await open(page);
    await openDoc(page, "新闻稿");
    const restored = how === "刚恢复的那一版";
    if (restored) {
      await button(page, "第 2 版 · 版本").click();
      await versionRow(page, 1).click();
      await button(page, "恢复到这一版").click();
      await page.evaluate(() => window.fake.hold("documents.restore"));
      await button(page, "确认恢复").click();
      await expect.poll(() => calls(page, "documents.restore")).toHaveLength(1);
      // 恢复好了，新的内容还没有读到：正文里摆着的是第 2 版的字。
      await page.evaluate(() => {
        window.fake.hold("documents.one");
        window.fake.release("documents.restore");
      });
    }
    await expect(para(page)).toHaveValue("新闻稿第二版。");
    await para(page).click();
    await para(page).press(LINE_END);
    const ime = await compose(page, "ni hao");
    await page.evaluate((restored) => {
      const { fake, server } = window;
      if (restored) return fake.release("documents.one");
      server.elsewhere("press", "AI 写好的第三版。");
      // 小节也重排过：照新的画，正组字的框就给拆掉了。
      const { sections } = server.doc("press").versions.at(-1)!.body;
      sections[0]!.key = "rewritten";
      sections.unshift({ ...sections[0]!, key: "added", title: "新的一节" });
      sections[0]!.blocks = [];
    }, restored);
    await expect(row(page, "新闻稿")).toContainText("第 3 版");
    await page.waitForTimeout(300);
    await expect(para(page)).toHaveValue("新闻稿第二版。ni hao");
    await ime.commit("你好");
    await expect(conflict(page)).toBeVisible();
    await expect(para(page)).toHaveValue("新闻稿第二版。你好");
    expect(await working(page)).toBeUndefined();
    await button(page, "不要我写的，看现在的").click();
    await expect(para(page)).toHaveValue(now);
  });
}

test("正组着字，新的一版读到了，又不打了：当场换成新的，不算改过", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await para(page).click();
  await para(page).press(LINE_END);
  const ime = await compose(page, "ni");
  await page.evaluate(() => window.server.elsewhere("press", "别处的第三版。"));
  await expect(row(page, "新闻稿")).toContainText("第 3 版");
  await page.waitForTimeout(300);
  await expect(para(page)).toHaveValue("新闻稿第二版。ni");
  await ime.cancel();
  await expect(para(page)).toHaveValue("别处的第三版。");
  await page.waitForTimeout(900);
  await expect(conflict(page)).toHaveCount(0);
  expect(await calls(page, "documents.save")).toEqual([]);
});

test("正组着字，给带去看旧版再回来：摆的是现在最新的一版，不是组字那时的", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  const look = (version?: number) =>
    page.evaluate(
      (version) =>
        window.app.go({
          page: "documents",
          book: "first" as never,
          document: "press" as never,
          ...(version && { version }),
        }),
      version,
    );
  await look(1);
  await expect(main(page)).toContainText("新闻稿第一版。");
  await look();
  await para(page).click();
  await para(page).press(LINE_END);
  await compose(page, "ni");
  await look(1);
  await expect(main(page)).toContainText("新闻稿第一版。");
  await page.evaluate(() => window.server.elsewhere("press", "别处的第三版。"));
  await expect(row(page, "新闻稿")).toContainText("第 3 版");
  await look();
  await expect(para(page)).toHaveValue("别处的第三版。");
  await expect(conflict(page)).toHaveCount(0);
});

test("正组着字，这一篇开始写了：不打断；写完了说对不上，两份都留着", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await para(page).click();
  await para(page).press(LINE_END);
  const ime = await compose(page, "ni hao");
  const writing = (task: string | null) =>
    page.evaluate((task) => {
      const press = window.server.doc("press");
      press.summary = { ...press.summary, writing: task as never };
      window.fake.change("documents", "first");
    }, task);
  await writing("somebody");
  await expect(row(page, "新闻稿")).toContainText("在改…");
  await expect(para(page)).toHaveValue("新闻稿第二版。ni hao");
  await ime.commit("你好");
  // 组完了才不让改。
  await expect(para(page)).toHaveCount(0);
  await expect(main(page)).toContainText("新闻稿第二版。你好");
  await page.evaluate(() => window.server.elsewhere("press", "写好的第三版。"));
  await writing(null);
  await expect(conflict(page)).toBeVisible();
  await expect(para(page)).toHaveValue("新闻稿第二版。你好");
  expect(await working(page)).toBeUndefined();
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
  // 两本书各点一篇不在清单头上的，来回换，各回各的。
  await openDoc(page, "新闻稿（二）");
  await page.evaluate(() => {
    const one = structuredClone(window.server.doc("other"));
    one.summary.id = "other2" as never;
    one.summary.title = "渡口简介";
    one.versions[0]!.title = "渡口简介";
    one.versions[0]!.body.sections[0]!.blocks = [
      { kind: "paragraph", text: "渡口的第二篇。" },
    ];
    window.server.docs.push(one);
  });
  await enter(1);
  await openDoc(page, "渡口简介");
  await expect(para(page)).toHaveValue("渡口的第二篇。");
  await button(page, "稿件").click();
  await enter(0);
  await expect(para(page)).toHaveValue("另一篇。");
  await enter(1);
  await expect(para(page)).toHaveValue("渡口的第二篇。");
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
  await expect(box).toContainText("第 3 版");
  expect(await calls(page, "tasks.start")).toEqual([]);
  // 确认框开着的时候别处又出了一版：框里写着的还是第 3 版，点了不动第 4 版。
  await page.evaluate(() => {
    const one = window.server.doc("press2");
    const last = structuredClone(one.versions.at(-1)!);
    last.meta.number = 4;
    one.versions.push(last);
    one.summary = { ...one.summary, at: { version: 4, edits: 0 } };
    window.fake.change("documents", "first");
  });
  await expect(button(page, "第 4 版 · 版本")).toBeVisible();
  await expect(box).toContainText("第 3 版");
  await box.getByRole("button", { name: "开始" }).click();
  await expect(page.getByText("刚刚到了第 4 版").first()).toBeVisible();
  expect(await calls(page, "tasks.start")).toEqual([]);

  await button(page, "按改动更新另起一版").click();
  await expect(box).toContainText("第 4 版");
  await box.getByRole("button", { name: "开始" }).click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  const [start] = await calls(page, "tasks.start");
  expect(start!.params["request"]).toMatchObject({
    base: { version: 4, edits: 0 },
    how: { kind: "update" },
  });
});

test("恢复的是点中的那一版，不是最新一版", async ({ page }) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await button(page, "第 2 版 · 版本").click();
  await page
    .getByRole("list", { name: "全部版本" })
    .getByRole("button", { name: /第 1 版/ })
    .click();
  await button(page, "恢复到这一版").click();
  await button(page, "确认恢复").click();
  await expect(button(page, "第 3 版 · 版本")).toBeVisible();
  const [restored] = await calls(page, "documents.restore");
  expect(restored!.params).toMatchObject({
    version: 1,
    base: { version: 2, edits: 0 },
  });
  await expect(para(page)).toHaveValue("新闻稿第一版。");
  const third = await page.evaluate(
    () => window.server.doc("press").versions[2]!,
  );
  expect(third.body.sections[0]!.blocks[0]).toMatchObject({
    text: "新闻稿第一版。",
  });
});

for (const composing of [false, true]) {
  test(`没点过清单就在头一篇上打字，清单头上多出一篇：不换篇，字不丢${
    composing ? "（组字中）" : ""
  }`, async ({ page }) => {
    await page.goto("/tests/documents/page.html");
    await expect(page.getByRole("status").first()).toHaveText("已保存");
    await page.evaluate(() => {
      const [report, press] = window.server.docs;
      Object.assign(window, { report });
      window.server.docs = [press!];
      window.app.showsUnfinished.set(true);
    });
    await button(page, "文档").click();
    await expect(para(page)).toHaveValue("新闻稿第二版。");
    const arrive = () =>
      page.evaluate(() => {
        const { report } = window as unknown as {
          report: Window["server"]["docs"][number];
        };
        window.server.docs.unshift(report);
        window.fake.change("documents", "first");
      });
    await type(page, "前半句");
    const ime = await page.context().newCDPSession(page);
    if (composing) {
      await ime.send("Input.imeSetComposition", {
        text: "houban",
        selectionStart: 6,
        selectionEnd: 6,
      });
    }
    await arrive();
    await expect(row(page, "内部审稿报告")).toBeVisible();
    if (composing) await ime.send("Input.insertText", { text: "后半句" });
    else await page.keyboard.type("后半句");
    await expect(para(page)).toHaveValue("新闻稿第二版。前半句后半句");
    await expect
      .poll(() =>
        page.evaluate(
          () => window.server.doc("press").working?.body.sections[0]!.blocks[0],
        ),
      )
      .toMatchObject({ text: "新闻稿第二版。前半句后半句" });
    await button(page, "稿件").click();
    await button(page, "文档").click();
    await expect(para(page)).toHaveValue("新闻稿第二版。前半句后半句");
  });
}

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
  // 原来断言用同一个写入号再交一次。第 245 条定了“查一下结果”只读不写：没存成的，由编辑自己再点。
  await check.click();
  await expect(page.locator(".ai7-notice")).toContainText("没有存成版本");
  expect(await calls(page, "documents.save_version")).toHaveLength(1);
  await button(page, "存为版本").click();
  await expect(button(page, "第 3 版 · 版本")).toBeVisible();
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

/** 库换成了备份：版本号一样，字不一样。 */
const backup = () => {
  const press = window.server.doc("press");
  const { sections } = press.versions[1]!.body;
  sections[0]!.blocks[0] = { kind: "paragraph", text: "备份里的第二版。" };
  press.summary = { ...press.summary, writing: null };
};

test("还没存上就从备份恢复，服务重启了：人在书库也不拿没存上的盖掉库里的，回来编辑定", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  // 服务说清了不收的，不是没有回音。
  await page.evaluate(() => {
    const press = window.server.doc("press");
    press.summary = { ...press.summary, writing: "somebody" as never };
  });
  await type(page, "没存上的");
  await expect.poll(() => calls(page, "documents.save")).toHaveLength(1);
  await expect(
    page.getByRole("alert").filter({ hasText: "手改还没有存上" }),
  ).toBeVisible();
  await page.evaluate(() => {
    window.app.go({ page: "library" });
    window.app.release("first" as never);
  });
  await page.evaluate(backup);
  await page.evaluate(() => {
    window.app.swapped(true);
    window.app.cache.missed();
    window.fake.disconnect();
  });
  await page.waitForTimeout(1200);
  expect(await working(page)).toBeUndefined();

  await page.evaluate(() =>
    window.app.open(window.fake.books[0]!.summary, "documents"),
  );
  await expect(conflict(page)).toBeVisible();
  await expect(para(page)).toHaveValue("新闻稿第二版。没存上的");
  expect(await working(page)).toBeUndefined();
  expect(await calls(page, "documents.save")).toHaveLength(1);
});

test("软件关着的时候库换成了备份：本机记着没存上的，打开时不盖掉库里的，编辑定", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await page.evaluate(() => window.fake.hold("documents.save"));
  await type(page, "没存上的");
  await expect.poll(() => left(page)).toMatchObject([{ stored: true }]);
  await open(page, backup);
  await openDoc(page, "新闻稿");
  await expect(conflict(page)).toBeVisible();
  await expect(para(page)).toHaveValue("新闻稿第二版。没存上的");
  await page.waitForTimeout(900);
  expect(await working(page)).toBeUndefined();
  expect(await calls(page, "documents.save")).toEqual([]);
});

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
  // 上次记着的也读不出来，一样要说。
  await expect(
    page.getByRole("alert").filter({ hasText: "记着的字这次没有读出来" }),
  ).toBeVisible();
});

test("刚打开时本机记着的一两次读不出来：接着读，不当成没有", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await page.evaluate(() => window.fake.hold("documents.save"));
  await type(page, "没交完的字");
  await expect.poll(() => left(page)).toMatchObject([{ stored: true }]);
  // 强行结束以后就是这样：localStorage 没落盘，库头一次打不开。
  await page.addInitScript(() => {
    localStorage.clear();
    const real = IDBFactory.prototype.open;
    let failed = 0;
    IDBFactory.prototype.open = function (...asked) {
      if (++failed <= 2) throw new DOMException("打不开", "UnknownError");
      return real.apply(this, asked);
    };
  });
  await open(page);
  await openDoc(page, "新闻稿");
  await expect(para(page)).toHaveValue("新闻稿第二版。没交完的字");
  await expect(
    page.getByRole("alert").filter({ hasText: "记着的字这次没有读出来" }),
  ).toHaveCount(0);
});

test("本机记着的还没读回来：正文先不让改；读回来以后，上次没存上的还在", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await page.evaluate(() => window.fake.hold("documents.save"));
  await type(page, "上次没存上的一大段");
  await expect.poll(() => left(page)).toMatchObject([{ stored: true }]);
  // 强行结束以后就是这样：localStorage 没落盘，库打开得又慢。
  await page.addInitScript(() => {
    localStorage.clear();
    const opened = new Promise<void>((resolve) =>
      Object.assign(window, { letOpen: resolve }),
    );
    const real = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (...asked) {
      const request = real.apply(this, asked);
      if (asked[0] !== "ai7-document-drafts") return request;
      Object.defineProperty(request, "onsuccess", {
        set(tell: () => void) {
          const ready = new Promise((resolve) =>
            request.addEventListener("success", resolve),
          );
          void Promise.all([ready, opened]).then(tell);
        },
      });
      return request;
    };
  });
  await open(page);
  await openDoc(page, "新闻稿");
  await expect(main(page)).toContainText("新闻稿第二版。");
  await expect(saved(page)).toHaveText("正在重新读这一篇…");
  await expect(para(page)).toHaveCount(0);
  await page.evaluate(() =>
    (window as unknown as { letOpen: () => void }).letOpen(),
  );
  await expect(para(page)).toHaveValue("新闻稿第二版。上次没存上的一大段");
  await expect(saved(page)).toHaveText("手改已自动保存，还没存成版本");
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

/** “新闻稿”的两版各依据一稿：第 1 版第 1 稿，第 2 版第 2 稿。 */
const twoRounds = () => {
  const { fake, server } = window;
  const press = server.doc("press");
  press.versions[1]!.meta.round = "round-2" as never;
  press.summary = {
    ...press.summary,
    round: "round-2" as never,
    round_number: 2,
  };
  const round = (number: number) => ({
    id: `round-${number}` as never,
    number,
    name: null,
    version: `v${number}` as never,
    source: null,
    received_at: 1_766_000_000 + number,
  });
  fake.on("versions.rounds", () => ({
    items: [round(2), round(1)],
    unreadable: [],
    next: null,
  }));
};

test("看旧版：依据的是那一版的稿次；和现在比，去掉的红、加上的绿", async ({
  page,
}) => {
  await open(page, twoRounds);
  await openDoc(page, "新闻稿");
  await expect(main(page)).toContainText("依据第 2 稿");
  await button(page, "第 2 版 · 版本").click();
  await expect(versionRow(page, 1)).toContainText("依据第 1 稿");
  await versionRow(page, 1).click();
  await expect(main(page)).toContainText("依据第 1 稿");
  await expect(main(page)).not.toContainText("依据第 2 稿");
  await button(page, "和现在比较").click();
  await expect(main(page).locator("del")).toHaveText(["新闻稿第一版。"]);
  await expect(main(page).locator("ins")).toHaveText(["新闻稿第二版。"]);
});

test("“跳到原文”到稿件里那一处；重新装入以后，开着的还是上次那一篇", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿（二）");
  await button(page, "跳到原文").click();
  await expect
    .poll(() => page.evaluate(() => getSelection()?.toString()))
    .toBe("船要绕到对岸才能靠");
  await page.reload();
  await open(page);
  await expect(para(page)).toHaveValue("另一篇。");
});

for (const rail of ["版本那一栏开着", "右栏收着"] as const) {
  test(`手改存不上时点恢复、存版（${rail}）：没有做，缘由就在眼前`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 720 });
    await open(page);
    await openDoc(page, "新闻稿");
    await page.evaluate(() =>
      window.fake.on("documents.save", () => {
        throw window.fake.refusal("DOCUMENT_REFUSED", "from_old_version");
      }),
    );
    await type(page, "存不上的字");
    await expect(
      page.getByRole("alert").filter({ hasText: "手改还没有存上" }),
    ).toBeVisible();
    const why = page
      .getByRole("alert")
      .filter({ hasText: "手头的字还没有存上，先没有做" });
    await button(page, "第 2 版 · 版本").click();
    if (rail === "版本那一栏开着") {
      await page.getByRole("textbox", { name: "版本的名字" }).fill("送审");
      await button(page, "存为版本").click();
      await expect(why).toBeInViewport({ ratio: 1 });
      await button(page, "知道了").click();
      await expect(why).toHaveCount(0);
    }
    await versionRow(page, 1).click();
    if (rail === "右栏收着") await button(page, "收起").click();
    // 键盘走得通：光标跟到“确认恢复”上，不恢复又回来。
    await button(page, "恢复到这一版").focus();
    await page.keyboard.press("Enter");
    await expect(button(page, "确认恢复")).toBeFocused();
    await button(page, "不恢复").click();
    await expect(button(page, "恢复到这一版")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(button(page, "确认恢复")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(why).toBeInViewport({ ratio: 1 });
    expect(await calls(page, "documents.restore")).toEqual([]);
    expect(await calls(page, "documents.save_version")).toEqual([]);
    await button(page, "回到现在").click();
    await expect(para(page)).toHaveValue("新闻稿第二版。存不上的字");
  });
}

test("文档超过一页：自动保存以后清单重读，正打字、正组字的框不拆", async ({
  page,
}) => {
  await open(page, () => {
    const { fake, server } = window;
    fake.on("documents.page", ({ manuscript, after }) => {
      const mine = server.docs.filter((one) => one.manuscript === manuscript);
      const items = after ? mine.slice(2) : mine.slice(0, 2);
      return {
        items: items.map(({ summary }) => summary),
        unreadable: [],
        next: after ? null : ("more" as never),
      };
    });
  });
  await openDoc(page, "新闻稿（二）");
  await type(page, "甲");
  await para(page).evaluate((one) => one.setAttribute("data-same", "yes"));
  // 第二页很慢：清单半天拼不齐。
  await page.evaluate(() => (window.fake.delay = 150));
  for (const one of "乙丙丁戊己庚") {
    await page.keyboard.type(one);
    await page.waitForTimeout(700);
  }
  const ime = await page.context().newCDPSession(page);
  await ime.send("Input.imeSetComposition", {
    text: "xin",
    selectionStart: 3,
    selectionEnd: 3,
  });
  await page.waitForTimeout(1200);
  await ime.send("Input.insertText", { text: "辛" });
  await expect(para(page)).toHaveValue("另一篇。甲乙丙丁戊己庚辛");
  await expect(para(page)).toHaveAttribute("data-same", "yes");
  expect((await calls(page, "documents.save")).length).toBeGreaterThan(1);
  await expect(saved(page)).toHaveText("手改已自动保存，还没存成版本");
});

/** 换了服务进程，这一篇一时还读不回来。 */
const restart = () => {
  window.fake.hold("documents.one");
  window.fake.disconnect();
};

test("换了服务进程、还没重读：摆着刚存上的字，不说已保存，先不让改；读回来接着改不冲突", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  // 存上了，可是还没来得及重读，服务就断了。
  await page.evaluate(() => window.fake.hold("documents.one"));
  await type(page, "刚存上的。");
  await expect(saved(page)).toHaveText("手改已自动保存，还没存成版本");
  await chat(page).focus();
  await page.evaluate(restart);
  await expect(saved(page)).toHaveText("正在重新读这一篇…");
  await expect(main(page)).toContainText("新闻稿第二版。刚存上的。");
  await expect(para(page)).toHaveCount(0);

  await page.evaluate(() => window.fake.release("documents.one"));
  await expect(saved(page)).toHaveText("手改已自动保存，还没存成版本");
  await type(page, "再打的。");
  await expect
    .poll(() => page.evaluate(() => window.server.doc("press").working?.body))
    .toMatchObject({
      sections: [
        { blocks: [{ text: "新闻稿第二版。刚存上的。再打的。" }, {}, {}] },
      ],
    });
  await expect(page.locator(".ai7-doc-conflict")).toHaveCount(0);
});

test("换了服务进程，读回来的比刚存上的还旧：摆库里的，不拿手里的说已保存", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await type(page, "刚存上的。");
  await expect(saved(page)).toHaveText("手改已自动保存，还没存成版本");
  await page.evaluate(() => {
    const press = window.server.doc("press");
    delete press.working;
    press.summary = { ...press.summary, at: { version: 2, edits: 0 } };
  });
  await page.evaluate(restart);
  await page.evaluate(() => window.fake.release("documents.one"));
  await expect(saved(page)).toHaveText("已保存");
  await expect(para(page)).toHaveValue("新闻稿第二版。");
});

test("换了服务进程时正组着字：不打断，交以前先对一次，不冲突也不丢", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await page.evaluate(() => window.fake.hold("documents.one"));
  await type(page, "刚存上的。");
  await expect(saved(page)).toHaveText("手改已自动保存，还没存成版本");
  const ime = await page.context().newCDPSession(page);
  await ime.send("Input.imeSetComposition", {
    text: "hai",
    selectionStart: 3,
    selectionEnd: 3,
  });
  await page.evaluate(restart);
  await expect(saved(page)).toHaveText("正在重新读这一篇…");
  await ime.send("Input.insertText", { text: "还在打" });
  await page.waitForTimeout(800);
  await page.evaluate(() => window.fake.release("documents.one"));
  await expect(saved(page)).toHaveText("手改已自动保存，还没存成版本");
  await expect(para(page)).toHaveValue("新闻稿第二版。刚存上的。还在打");
  await expect(page.locator(".ai7-doc-conflict")).toHaveCount(0);
  expect(
    await page.evaluate(() => window.server.doc("press").working?.body),
  ).toMatchObject({
    sections: [
      { blocks: [{ text: "新闻稿第二版。刚存上的。还在打" }, {}, {}] },
    ],
  });
});

test("换了服务进程，库也换回了旧的，编辑的光标还在正文里：照旧画面打的字不盖掉库里的", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await para(page).click();
  await para(page).press(LINE_END);
  await page.evaluate(backup);
  await page.evaluate(restart);
  await expect(saved(page)).toHaveText("正在重新读这一篇…");
  await page.keyboard.type("照旧画面打的");
  await page.waitForTimeout(800);
  await page.evaluate(() => window.fake.release("documents.one"));
  await expect(page.locator(".ai7-doc-conflict")).toBeVisible();
  await expect(para(page)).toHaveValue("新闻稿第二版。照旧画面打的");
  expect(await calls(page, "documents.save")).toEqual([]);
});

test("换了服务进程，库也换回了旧的，正组着字时读到了：组完的字不盖掉库里的", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await para(page).click();
  await para(page).press(LINE_END);
  const ime = await compose(page, "ni hao");
  await page.evaluate(backup);
  await page.evaluate(restart);
  await expect(saved(page)).toHaveText("正在重新读这一篇…");
  await page.evaluate(() => window.fake.release("documents.one"));
  await expect(saved(page)).toHaveText("已保存");
  await ime.commit("你好");
  await expect(conflict(page)).toBeVisible();
  await expect(para(page)).toHaveValue("新闻稿第二版。你好");
  expect(await calls(page, "documents.save")).toEqual([]);
});

test("没看过的那一篇，换了服务进程以后再打开：旧画面不让改，等读到新的", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "内容简介");
  await openDoc(page, "新闻稿");
  await page.evaluate(() => {
    window.server.elsewhere("synopsis", "别处改过的简介。");
    window.fake.hold("documents.one");
    window.fake.disconnect();
  });
  await openDoc(page, "内容简介");
  await expect(main(page)).toContainText("简介。");
  await expect(saved(page)).toHaveText("正在重新读这一篇…");
  await expect(para(page)).toHaveCount(0);
  await page.evaluate(() => window.fake.release("documents.one"));
  await expect(para(page)).toHaveValue("别处改过的简介。");
});

test("要看的那一篇一时不在，顶上来的那一篇上已经动了手：它到了也不换走", async ({
  page,
}) => {
  await open(page);
  await page.evaluate(() => {
    const { server, app } = window;
    const late = server.docs.splice(3, 1);
    Object.assign(window, { late });
    window.fake.change("documents", "first");
    app.go({
      page: "documents",
      book: "first" as never,
      document: "synopsis" as never,
    });
  });
  await expect(page.getByText("要看的那一篇已经不在了。")).toBeVisible();
  await type(page, "前半");
  await page.evaluate(() => {
    const { late } = window as unknown as { late: Window["server"]["docs"] };
    window.server.docs.push(...late);
    window.fake.change("documents", "first");
  });
  await expect(row(page, "内容简介")).toBeVisible();
  await page.keyboard.type("后半");
  await expect(para(page)).toHaveValue("报告第一版。前半后半");
});

test("给外壳的出口：哪几篇有没存上的字，这台电脑上记下了没有", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  expect(await left(page)).toEqual([]);
  await page.evaluate(() => window.fake.hold("documents.save"));
  await type(page, "没存上的字");
  const one = { manuscript: "first-manuscript", document: "press" };
  await expect
    .poll(() => left(page))
    .toEqual([{ ...one, title: "新闻稿", stored: true }]);
  // 关了再开，文档页还没有打开过，也答得出来。
  await page.goto("/tests/documents/page.html");
  await expect(page.getByRole("status").first()).toHaveText("已保存");
  await page.evaluate(() => window.fake.hold("documents.save"));
  await expect
    .poll(() => left(page))
    .toEqual([{ ...one, title: "新闻稿", stored: true }]);
  await page.evaluate(() => window.fake.release("documents.save"));
  await expect.poll(() => left(page)).toEqual([]);

  // 本机记不下的，如实说。
  await page.evaluate(() => {
    IDBDatabase.prototype.transaction = () => {
      throw new DOMException("盘满了", "QuotaExceededError");
    };
    window.fake.hold("documents.save");
    window.app.showsUnfinished.set(true);
  });
  await button(page, "文档").click();
  await type(page, "记不下");
  await expect
    .poll(() => left(page))
    .toEqual([{ ...one, title: "新闻稿", stored: false }]);
});
