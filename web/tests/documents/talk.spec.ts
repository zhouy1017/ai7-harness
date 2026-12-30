// 文档页右栏“和 AI 改这一篇”：发出去的永远是框旁边写着的那一篇那一版；话里明说了别的，先问。

import { expect, type Page, test } from "@playwright/test";
import type { DocumentSummary } from "../../src/generated/DocumentSummary";
import {
  aim,
  button,
  calls,
  chat,
  compose,
  main,
  open,
  openDoc,
  para,
  row,
  say,
  started,
  talk,
  type,
  versionRow,
  writes,
} from "./helpers";

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

const swap = (page: Page) => button(page, "换一篇，或者另写");
const targets = (page: Page) =>
  page.getByRole("list", { name: "这句话对哪一篇做" });
const here = /^就改开着的这篇：/;

/** 书里有三篇都叫“新闻稿”：给谁看不同的一篇，什么都一样的两篇。 */
const sameNames = () => {
  const { server, fake } = window;
  const two = server.doc("press2");
  two.summary = {
    ...two.summary,
    title: "新闻稿",
    audience: "书店",
    channel: "internal",
  };
  two.versions.at(-1)!.title = "新闻稿";
  const three = structuredClone(two);
  three.summary.id = "press3" as never;
  server.docs.push(three);
  fake.change("documents", "first");
};

test("框旁边一直写着改哪一篇哪一版，重名的也分得清；换成别的篇，话带过去，发出去的就是写着的", async ({
  page,
}) => {
  await open(page, sameNames);
  // 清单里重名的也写着是哪一篇。
  await expect(
    page
      .getByRole("list", { name: "宣传文案" })
      .getByRole("button", { name: /^新闻稿/ }),
  ).toHaveText([
    /^新闻稿对外第 2 版/,
    /^新闻稿给书店看 · 对内 · .+改过 · 一样的第 1 篇第 1 版/,
    /^新闻稿给书店看 · 对内 · .+改过 · 一样的第 2 篇第 1 版/,
  ]);
  await openDoc(page, "内容简介");
  await expect(aim(page)).toContainText("会改：内容简介 · 对外 · 第 1 版");
  await chat(page).fill("短一点");
  await swap(page).click();
  await expect(targets(page).getByRole("button")).toHaveText([
    "另写一篇",
    "内部审稿报告 · 对内 · 第 1 版",
    "新闻稿 · 对外 · 第 2 版",
    /^新闻稿 · 给书店看 · 对内 · .+改过 · 一样的第 1 篇 · 第 1 版$/,
    /^新闻稿 · 给书店看 · 对内 · .+改过 · 一样的第 2 篇 · 第 1 版$/,
  ]);
  await targets(page)
    .getByRole("button", { name: /第 2 篇/ })
    .click();
  // 写着的、开着的是同一篇，话和光标都跟过来了。
  await expect(aim(page)).toContainText("一样的第 2 篇 · 第 1 版");
  await expect(para(page)).toHaveValue("另一篇。");
  await expect(chat(page)).toHaveValue("短一点");
  await expect(chat(page)).toBeFocused();
  await page.keyboard.press("Enter");
  expect(await started(page)).toMatchObject({
    kind: "revise",
    document: "press3",
    base: { version: 1, edits: 0 },
    how: { kind: "continue", asked: "短一点" },
  });
  await expect(chat(page)).toHaveValue("");
});

test("换过去的那一篇有自己没发的话：两边的都留着", async ({ page }) => {
  await open(page);
  await openDoc(page, "内容简介");
  await chat(page).fill("简介的话");
  await openDoc(page, "新闻稿");
  await chat(page).fill("新闻稿的话");
  await swap(page).click();
  await targets(page)
    .getByRole("button", { name: /^内容简介/ })
    .click();
  await expect(chat(page)).toHaveValue("简介的话");
  await openDoc(page, "新闻稿");
  await expect(chat(page)).toHaveValue("新闻稿的话");
});

test("看着旧版说话：写明改的是现在这一版；正在写的、只能看的换不过去", async ({
  page,
}) => {
  await open(page, () => {
    const { server } = window;
    server.doc("synopsis").summary.read_only = true;
    server.doc("press2").summary.writing = "somebody" as never;
  });
  await page.evaluate(() =>
    window.app.go({
      page: "documents",
      book: "first" as never,
      document: "press" as never,
      version: 1,
    }),
  );
  await expect(page.getByRole("region", { name: "正在看旧版" })).toBeVisible();
  await expect(aim(page)).toContainText(
    "会改：新闻稿 · 对外 · 第 2 版（现在的样子，不是正看着的第 1 版）",
  );
  await swap(page).click();
  await expect(
    targets(page).getByRole("button", { name: /（正在写）$/ }),
  ).toBeDisabled();
  await expect(
    targets(page).getByRole("button", { name: /（只能看）$/ }),
  ).toBeDisabled();
});

test("写着第几版就只改第几版：那一篇已经到了下一版的，不动，话还在框里", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await expect(aim(page)).toContainText("第 2 版");
  // 别处刚写出第 3 版，通知还没有到。
  await page.evaluate(() => {
    const one = window.server.doc("press");
    const last = structuredClone(one.versions.at(-1)!);
    last.meta.number = 3;
    one.versions.push(last);
    one.summary = { ...one.summary, at: { version: 3, edits: 0 } };
  });
  await say(page, "短一点");
  await expect(talk(page)).toContainText("刚刚到了第 3 版");
  await expect(chat(page)).toHaveValue("短一点");
  expect(await writes(page)).toEqual([]);
  // 清单跟上以后，写着的是第 3 版，再发就是第 3 版。
  await page.evaluate(() => window.fake.change("documents", "first"));
  await expect(aim(page)).toContainText("第 3 版");
  await chat(page).press("Enter");
  expect(await started(page)).toMatchObject({ base: { version: 3, edits: 0 } });
});

test("手改刚存成一版，别处又出了一版：AI 不在那上面改", async ({ page }) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await type(page, "手改的一句。");
  await page.evaluate(() => window.fake.hold("documents.save_version"));
  await say(page, "短一点");
  await expect
    .poll(() => calls(page, "documents.save_version"))
    .toHaveLength(1);
  await page.evaluate(() => {
    window.fake.hold("documents.one");
    window.fake.release("documents.save_version");
  });
  await expect
    .poll(() => page.evaluate(() => window.server.doc("press").versions.length))
    .toBe(3);
  await page.evaluate(() => {
    window.server.elsewhere("press", "别处写的。");
    window.fake.release("documents.one");
  });
  await expect(talk(page)).toContainText("刚刚到了第 4 版");
  await expect(chat(page)).toHaveValue("短一点");
  expect(await calls(page, "tasks.start")).toEqual([]);
});

test("让 AI 接着改：手改先存成一版，AI 另出一版，原来的各版都没动，都找得回来", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  const versions = () =>
    page.evaluate(() =>
      window.server
        .doc("press")
        .versions.map(({ meta, body }) => [
          meta.number,
          meta.source,
          (body.sections[0]!.blocks[0] as { text: string }).text,
        ]),
    );
  const before = await versions();
  await type(page, "手改的一句。");
  await expect(aim(page)).toContainText("第 2 版，连同你的手改");
  await say(page, "短一点");
  expect(await started(page)).toMatchObject({
    kind: "revise",
    document: "press",
    base: { version: 3, edits: 0 },
    how: { kind: "continue", asked: "短一点" },
  });
  expect(await writes(page)).toEqual([
    "documents.save",
    "documents.save_version",
    "tasks.start",
  ]);
  await expect(talk(page)).toContainText("你的手改先存成了第 3 版");
  // 在写时不收新要求，正文也不能改。
  await expect(page.getByText("这一篇正在写。写完或者取消")).toBeVisible();
  await chat(page).fill("换个开头");
  await expect(button(page, "发送")).toBeDisabled();
  await chat(page).press("Enter");
  await expect(para(page)).toHaveCount(0);
  await page.waitForTimeout(700);
  expect(await calls(page, "tasks.start")).toHaveLength(1);

  await page.evaluate(() => {
    const [one] = window.server.started;
    window.server.finish(one!.task, "AI 改坏了。");
  });
  await expect(para(page)).toHaveValue("AI 改坏了。");
  const mine = "新闻稿第二版。手改的一句。";
  expect(await versions()).toEqual([
    ...before,
    [3, "editor", mine],
    [4, "ai7", "AI 改坏了。"],
  ]);
  await button(page, "第 4 版 · 版本").click();
  await versionRow(page, 3).click();
  await expect(main(page)).toContainText(mine);
  await button(page, "恢复到这一版").click();
  await button(page, "确认恢复").click();
  await expect(para(page)).toHaveValue(mine);
});

const doubts = (page: Page, open: string, said: string[]) =>
  page.evaluate(
    async ([open, said]) => {
      const path = "/src/pages/documents/intent.ts";
      const { doubtOf } = (await import(
        /* @vite-ignore */ path
      )) as typeof import("../../src/pages/documents/intent");
      const all: DocumentSummary[] = window.server.docs.map(
        (one) => one.summary,
      );
      const here = all.find((one) => one.id === open)!;
      return said.map((text) => {
        const got = doubtOf(text, all, here);
        if (!got) return "照写着的做";
        if (got.about === "other") return got.docs.map(({ id }) => id).join();
        return got.about === "new" ? "另写" : `第 ${got.want} 版`;
      });
    },
    [open, said] as const,
  );

test("话里只认三样：明说新写一篇、点了另一篇的名、说了另一个版本号；别的照框旁边写的做", async ({
  page,
}) => {
  await open(page, () => {
    const { server } = window;
    // 起了别的名字的，说它是哪一种也算点名。
    server.doc("other").summary.title = "渡口消息";
  });
  const each = async (open: string, cases: [string, string][]) => {
    const got = await doubts(
      page,
      open,
      cases.map(([said]) => said),
    );
    expect(got.map((one, nth) => [cases[nth]![0], one])).toEqual(cases);
  };
  await each("press", [
    ["再写一篇", "另写"],
    ["写一篇新闻稿，对内用", "另写"],
    ["新建 2 篇", "另写"],
    ["别再写一篇了，短一点", "另写"],
    ["把内容简介改短一点", "synopsis"],
    ["把新闻稿（二）改短", "press2"],
    ["把 新闻稿(二) 改短", "press2"],
    ["新闻稿二：短一点", "press2"],
    ["照内部审稿报告和内容简介改", "report,synopsis"],
    ["把审稿报告里的话删掉", "report"],
    ["把书讯改短", "other"],
    ["把第 1 版的导语改一改", "第 1 版"],
    ["照第一个版本改", "第 1 版"],
    ["第 2 版的开头换成第１版的", "第 1 版"],
    ["把第十二版的开头改一改", "第 12 版"],
    ["把第 2 版改短", "照写着的做"],
    ["把新闻稿改短", "照写着的做"],
    ["短一点", "照写着的做"],
    ["再写一个结尾", "照写着的做"],
    ["重写这篇", "照写着的做"],
    ["改一版短的", "照写着的做"],
    ["把推荐语改短", "照写着的做"],
  ]);
  await each("press2", [
    ["把新闻稿（二）改短", "照写着的做"],
    ["把新闻稿改短", "press"],
  ]);
  // 两篇都叫“新闻稿”：点了一篇的名，也就点了另一篇的，怎么说都先问。
  await page.evaluate(sameNames);
  await each("press", [
    ["把给书店看的新闻稿改短一点", "press2,press3"],
    ["把新闻稿改短", "press2,press3"],
    ["短一点", "照写着的做"],
  ]);
});

test("三样都先问，总有一个“就改开着的这篇”；认不出来的照写着的直接做", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  for (const [said, asks, labels] of [
    ["再写一篇", "听着是要另写一篇", ["另写一篇"]],
    [
      "把内容简介改短一点",
      "话里提到了书里的另一篇",
      ["内容简介 · 对外 · 第 1 版"],
    ],
    ["把第 1 版的导语改一改", "“新闻稿”现在是第 2 版", ["打开第 1 版"]],
  ] as const) {
    await say(page, said);
    const question = talk(page).getByRole("listitem").last();
    await expect(question).toContainText(asks);
    await expect(chat(page)).toHaveValue("");
    for (const name of labels) {
      await expect(
        question.getByRole("button", { name, exact: true }),
      ).toBeVisible();
    }
    await expect(question.getByRole("button", { name: here })).toHaveText(
      "就改开着的这篇：新闻稿 · 对外 · 第 2 版",
    );
  }
  expect(await writes(page)).toEqual([]);
  // 连点两下，只开一个任务。
  await talk(page).getByRole("button", { name: here }).nth(1).dblclick();
  expect(await started(page)).toMatchObject({
    document: "press",
    base: { version: 2, edits: 0 },
    how: { asked: "把内容简介改短一点" },
  });
  await page.waitForTimeout(500);
  expect(await calls(page, "tasks.start")).toHaveLength(1);
  // 点过的变灰；正在写的时候，另外两句也点不了。
  for (const nth of [0, 1, 2]) {
    await expect(
      talk(page).getByRole("button", { name: here }).nth(nth),
    ).toBeDisabled();
  }
  // 写完了，没答过的两句又能点；答过的那一句一直是灰的，不会照同一句话再改一遍。
  await page.evaluate(() =>
    window.server.finish(window.server.started[0]!.task),
  );
  await expect(
    talk(page).getByRole("button", { name: here }).nth(0),
  ).toHaveText("就改开着的这篇：新闻稿 · 对外 · 第 3 版");
  for (const [nth, able] of [true, false, true].entries()) {
    await expect(
      talk(page).getByRole("button", { name: here }).nth(nth),
    ).toBeEnabled({ enabled: able });
  }

  await openDoc(page, "内容简介");
  await say(page, "把推荐语改短");
  expect(await started(page, 2)).toMatchObject({ document: "synopsis" });
});

test("追问里选了篇还要核版本；打开旧版只是看", async ({ page }) => {
  await open(page);
  await openDoc(page, "内容简介");
  await say(page, "把新闻稿第 1 版改短");
  await talk(page)
    .getByRole("button", { name: /^新闻稿 · /, exact: true })
    .first()
    .click();
  await expect(talk(page)).toContainText("“新闻稿”现在是第 2 版");
  await expect(aim(page)).toContainText("会改：新闻稿 · 对外 · 第 2 版");
  expect(await writes(page)).toEqual([]);
  await button(page, "打开第 1 版").click();
  await expect(page.getByRole("region", { name: "正在看旧版" })).toContainText(
    "第 1 版",
  );
  await page.keyboard.press("Escape");
  await talk(page).getByRole("button", { name: here }).click();
  expect(await started(page)).toMatchObject({
    document: "press",
    base: { version: 2, edits: 0 },
    how: { asked: "把新闻稿第 1 版改短" },
  });
});

test("再写一篇：在框上面选，默认对外，对内要自己点；一律新建，不动已有的", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await say(page, "再写一篇书讯，对内用，不要带社内的意见");
  await button(page, "另写一篇").click();
  // 话回到框里，文种照话里的先选上；对内对外从不猜。
  await expect(chat(page)).toHaveValue(
    "再写一篇书讯，对内用，不要带社内的意见",
  );
  await expect(aim(page)).toContainText("会另写一篇：书讯，对外用。");
  await expect(aim(page).getByLabel("书讯")).toBeFocused();
  expect(await writes(page)).toEqual([]);
  await aim(page).getByLabel("给谁看").fill("书店");
  await aim(page).getByLabel("对内").check();
  await expect(aim(page)).toContainText("会另写一篇：书讯，给书店看，对内用。");
  // 连点两下只写一篇。
  await button(page, "开始写").dblclick();
  const request = await started(page);
  expect(request).toMatchObject({
    kind: "write",
    what: "book_news",
    audience: "书店",
    channel: "internal",
    asked: "再写一篇书讯，对内用，不要带社内的意见",
  });
  await page.waitForTimeout(300);
  expect(await calls(page, "tasks.start")).toHaveLength(1);
  // 编辑没有在写别的，换到新的一篇。
  await expect(main(page).getByText("在写…")).toBeVisible();

  // 写着的时候换到别的页、别的书，写完回来，归在原处。
  await button(page, "稿件").click();
  await page.evaluate(() => window.app.go({ page: "library" }));
  await page.evaluate(() => {
    const [one] = window.server.started;
    window.server.finish(one!.task, "第一稿。");
  });
  await page.evaluate(() =>
    window.app.go({ page: "documents", book: "first" as never }),
  );
  await expect(para(page)).toHaveValue("第一稿。");
  const card = page.locator(".ai7-doc-card");
  await expect(card).toContainText("已存至文档 · 新的一篇 · 第 1 版");

  // 又改出第二版以后，第 1 版那张卡打开的还是第 1 版。
  await page.evaluate(
    (id) => window.server.elsewhere(id, "第二稿。"),
    request["document"] as string,
  );
  await expect(para(page)).toHaveValue("第二稿。");
  await card.getByRole("button", { name: "打开第 1 版" }).click();
  await expect(main(page)).toContainText("第一稿。");
  await expect(page.getByRole("region", { name: "正在看旧版" })).toContainText(
    "第 1 版",
  );
  expect(
    await page.evaluate(() => window.server.doc("press").versions.length),
  ).toBe(2);
  // 叫它写的那一篇旁边，框已经换回来了，也留着那张卡。
  await openDoc(page, "新闻稿");
  await expect(aim(page)).toContainText("会改：新闻稿 · 对外 · 第 2 版");
  await expect(card).toContainText("已存至文档 · 新的一篇 · 第 1 版");
});

test("从框旁边换成另写：不提要求也能开始，空着碰回车不算；不另写了能换回来", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "内容简介");
  await swap(page).click();
  await targets(page).getByRole("button", { name: "另写一篇" }).click();
  await expect(aim(page)).toContainText("会另写一篇：内容简介，对外用。");
  await button(page, "不另写了，改开着的这篇").click();
  await expect(aim(page)).toContainText("会改：内容简介 · 对外 · 第 1 版");
  await expect(chat(page)).toBeFocused();
  await swap(page).click();
  await targets(page).getByRole("button", { name: "另写一篇" }).click();
  await chat(page).press("Enter");
  await page.waitForTimeout(300);
  expect(await writes(page)).toEqual([]);
  await button(page, "开始写").click();
  expect(await started(page)).toMatchObject({
    kind: "write",
    what: "synopsis",
    audience: null,
    channel: "external",
    asked: null,
  });
  // 换到新的一篇，光标还在说话的框里。
  await expect(main(page).getByText("在写…")).toBeVisible();
  await expect(chat(page)).toBeFocused();
});

test("没有开始成的：说的话、选好的都放回框里，不用重来", async ({ page }) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await page.evaluate(() =>
    window.fake.on("tasks.start", () => {
      throw window.fake.refusal("TASK_REFUSED", "no_model");
    }),
  );
  await say(page, "再写一篇，五百字");
  await button(page, "另写一篇").click();
  await aim(page).getByLabel("书讯").check();
  await aim(page).getByLabel("给谁看").fill("书店");
  await aim(page).getByLabel("对内").check();
  await button(page, "开始写").click();
  await expect(
    talk(page).getByRole("button", { name: "去设置里配模型" }),
  ).toBeVisible();
  await expect(chat(page)).toHaveValue("再写一篇，五百字");
  await expect(aim(page)).toContainText("会另写一篇：书讯，给书店看，对内用。");
  await expect(row(page, "新闻稿")).toHaveAttribute("aria-current", "true");

  // 改这一篇的也是。
  await openDoc(page, "内容简介");
  await say(page, "短一点");
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(2);
  await expect(chat(page)).toHaveValue("短一点");
});

/** 收着的开始，这时才答没有开始成。 */
const refuse = () => {
  const { fake } = window;
  fake.on("tasks.start", () => {
    throw fake.refusal("TASK_REFUSED", "no_model");
  });
  fake.release("tasks.start");
};

for (const later of ["又打了别的", "又改成另写一篇"] as const) {
  test(`说了一句，等回话时框里${later}，先前那句没有开始成：后来的不动，先前的看得见`, async ({
    page,
  }) => {
    await open(page);
    await openDoc(page, "新闻稿");
    await page.evaluate(() => window.fake.hold("tasks.start"));
    await say(page, "短一点");
    await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
    const typed = later === "又打了别的" ? "后来又打的一长段" : "";
    if (typed) await chat(page).fill(typed);
    else {
      await swap(page).click();
      await targets(page).getByRole("button", { name: "另写一篇" }).click();
      await aim(page).getByLabel("书讯").check();
    }
    await page.evaluate(refuse);
    await expect(
      talk(page).getByRole("button", { name: "去设置里配模型" }),
    ).toBeVisible();
    await expect(chat(page)).toHaveValue(typed);
    await expect(aim(page)).toContainText(
      typed ? "会改：新闻稿" : "会另写一篇：书讯，对外用。",
    );
    await expect(talk(page).getByRole("listitem").first()).toHaveText("短一点");
  });
}

/** “新建”那个框。 */
const created = (page: Page) => page.getByRole("dialog", { name: "新建文档" });
/** 把“新建”填好。 */
const fillNew = async (page: Page): Promise<void> => {
  await button(page, "新建").click();
  await created(page).getByLabel("书讯").check();
  await created(page).getByLabel("给谁看").fill("书店");
  await created(page).getByLabel("对内").check();
  await created(page).getByLabel("要求").fill("要突出校注者三十年的功夫");
};
/** 框摆着，填的一样不少。 */
const filled = async (page: Page): Promise<void> => {
  await expect(created(page).getByLabel("要求")).toHaveValue(
    "要突出校注者三十年的功夫",
  );
  await expect(created(page).getByLabel("书讯")).toBeChecked();
  await expect(created(page).getByLabel("给谁看")).toHaveValue("书店");
  await expect(created(page).getByLabel("对内")).toBeChecked();
};

for (const [where, why] of [
  ["书里一篇也没有", "没有配模型"],
  ["右栏的框里空着", "没有配模型"],
  ["右栏的框里有没发的话", "服务断开了"],
  ["右栏里正选着另写一篇", "没有配模型"],
  ["开着的那一篇只能看", "服务断开了"],
] as const) {
  test(`“新建”没有开始成（${where}，${why}）：框再摆出来，填的都在，右栏里的不动`, async ({
    page,
  }) => {
    await open(page, () => {
      window.server.doc("synopsis").summary.read_only = true;
    });
    const none = where === "书里一篇也没有";
    const readOnly = where === "开着的那一篇只能看";
    if (none) {
      await page.evaluate(() => {
        window.server.docs.length = 0;
        window.fake.change("documents", "first");
      });
      await expect(page.getByText("还没有文档。")).toBeVisible();
    } else await openDoc(page, readOnly ? "内容简介" : "新闻稿");
    const typed = where === "右栏的框里有没发的话" ? "先记一句" : "";
    if (typed) await chat(page).fill(typed);
    const drafting = where === "右栏里正选着另写一篇";
    if (drafting) {
      await swap(page).click();
      await targets(page).getByRole("button", { name: "另写一篇" }).click();
      await aim(page).getByLabel("编辑推荐语").check();
    }
    await fillNew(page);
    const go = created(page).getByRole("button", { name: "开始写" });
    await expect(go).toBeEnabled();
    await page.evaluate((cut) => {
      const { fake } = window;
      fake.on("tasks.start", () => {
        throw fake.refusal("TASK_REFUSED", "no_model");
      });
      // 没有接上时交的，真的壳就这样答：没有交出去。
      const error = {
        code: "SERVICE_INTERRUPTED",
        reason: { kind: "nothing_written" },
        next: "reconnect",
        retryable: true,
        scope: "service",
      };
      if (cut) fake.send = () => Promise.reject(error);
    }, why === "服务断开了");
    await go.click();
    await expect(created(page)).toContainText("上回没有开始写，填的都还在。");
    await filled(page);
    if (!none && !readOnly) {
      await expect(chat(page)).toHaveValue(typed);
      await expect(aim(page)).toContainText(
        drafting ? "会另写一篇：编辑推荐语" : "会改：新闻稿",
      );
    }
    // 编辑说了不要，才算不要。
    await created(page).getByRole("button", { name: "取消" }).click();
    await button(page, "新建").click();
    await expect(created(page).getByLabel("要求")).toHaveValue("");
  });
}

test("“新建”叫了以后回正文组着字，才知道没有开始成：不打断；写明还留着，再点“新建”都在", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await page.evaluate(() => window.fake.hold("tasks.start"));
  await fillNew(page);
  await created(page).getByRole("button", { name: "开始写" }).click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  await type(page, "接着改，");
  const ime = await compose(page, "ni hao");
  await page.evaluate(refuse);
  const kept = page.getByText("上回“新建”里填的没有开始写，还留着。");
  await expect(kept).toBeVisible();
  await expect(created(page)).toHaveCount(0);
  await ime.commit("你好");
  await expect(para(page)).toHaveValue("新闻稿第二版。接着改，你好");
  await button(page, "新建").click();
  await filled(page);
  await expect(kept).toHaveCount(0);
});

test("“新建”没有开始成的时候人在别的页，或者从框里去了设置：回来框还摆着，填的都在", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await page.evaluate(() => window.fake.hold("tasks.start"));
  await fillNew(page);
  await created(page).getByRole("button", { name: "开始写" }).click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  await button(page, "稿件").click();
  await page.evaluate(() => {
    const sample = window.fake.reply("tasks.preview", "no_model");
    window.fake.on("tasks.preview", () => ({ ...sample, review: null }));
  });
  // 看不见的时候不摆：摆了又收、收了又摆，会一直转下去。
  const drawn = await page.evaluateHandle(() => {
    const seen = { dialogs: 0 };
    new MutationObserver((all) => {
      for (const { addedNodes } of all) {
        for (const one of addedNodes) {
          if (one instanceof HTMLDialogElement) seen.dialogs += 1;
        }
      }
    }).observe(document.querySelector(".ai7-documents")!, { childList: true });
    return seen;
  });
  await page.evaluate(refuse);
  await expect(button(page, "知道了")).toBeVisible();
  await page.waitForTimeout(300);
  expect(await drawn.jsonValue()).toEqual({ dialogs: 0 });
  await button(page, "文档").click();
  await filled(page);
  // 照提示去配模型，配好回来接着写。
  await created(page).getByRole("button", { name: "去设置里配模型" }).click();
  await expect(created(page)).toHaveCount(0);
  await page.evaluate(() =>
    window.app.go({ page: "documents", book: "first" as never }),
  );
  await filled(page);
});

test("叫另写一篇没有回音：在原来那一篇旁边说清楚，不换篇，查到了再给卡", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await swap(page).click();
  await targets(page).getByRole("button", { name: "另写一篇" }).click();
  // 服务那边已经开始了，只是回话没有送到。
  await page.evaluate(() =>
    window.fake.hold("tasks.start", { answered: true }),
  );
  // 清单这时也读不到：不然看得见已经在写，用不着编辑去查。
  await page.evaluate(() => window.fake.hold("documents.page"));
  await say(page, "五百字");
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  await page.evaluate(() => window.fake.disconnect());
  await expect(talk(page)).toContainText("有没有开始还说不准");
  await expect(row(page, "新闻稿")).toHaveAttribute("aria-current", "true");
  await expect(chat(page)).toHaveValue("");
  await expect(page.locator(".ai7-doc-card")).toHaveCount(0);

  await page.evaluate(() => window.fake.release("tasks.start"));
  await button(page, "查一下结果").click();
  await expect(talk(page)).toContainText("查到开始了。");
  await expect(page.locator(".ai7-doc-card")).toBeVisible();
  // 原来断言用同一个写入号再交一次。第 245 条定了只读不写。
  expect(await calls(page, "tasks.start")).toHaveLength(1);
});

test("没有回音的，查了才知道没有开始：说的话、选好的还给他", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await page.evaluate(() => window.fake.hold("tasks.start"));
  await swap(page).click();
  await targets(page).getByRole("button", { name: "另写一篇" }).click();
  await aim(page).getByLabel("书讯").check();
  await say(page, "五百字");
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  await page.evaluate(() => {
    const { fake } = window;
    fake.on("tasks.start", () => {
      throw fake.refusal("TASK_REFUSED", "no_model");
    });
    fake.disconnect();
    fake.release("tasks.start");
  });
  await expect(talk(page)).toContainText("有没有开始还说不准");
  await expect(chat(page)).toHaveValue("");
  await button(page, "查一下结果").click();
  await expect(chat(page)).toHaveValue("五百字");
  await expect(aim(page)).toContainText("会另写一篇：书讯，对外用。");
  // 原来是再交一次，由那一次的拒绝说缺模型。现在只看不交（第 245 条），再说一遍时才说得出缘由。
  await expect(talk(page)).toContainText("查过了，没有开始。");
  expect(await calls(page, "tasks.start")).toHaveLength(1);
  await chat(page).press("Enter");
  await expect(
    talk(page).getByRole("button", { name: "去设置里配模型" }),
  ).toBeVisible();
});

for (const [doing, words] of [
  ["在正文里接着打字", ""],
  ["在正文里正组着字", "zheng"],
  ["又在框里打字", ""],
] as const) {
  test(`新的一篇开始得慢，编辑${doing}：不换篇，字不丢`, async ({ page }) => {
    await open(page);
    await openDoc(page, "新闻稿");
    await page.evaluate(() => window.fake.hold("tasks.start"));
    await swap(page).click();
    await targets(page).getByRole("button", { name: "另写一篇" }).click();
    await say(page, "五百字");
    await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
    const ime = await page.context().newCDPSession(page);
    const box = doing === "又在框里打字" ? chat(page) : para(page);
    if (doing === "又在框里打字") await box.pressSequentially("前半");
    else await type(page, "前半");
    if (words) {
      await ime.send("Input.imeSetComposition", {
        text: words,
        selectionStart: words.length,
        selectionEnd: words.length,
      });
    }
    await page.evaluate(() => window.fake.release("tasks.start"));
    // 清单里有了，右栏里有卡，人还在原来那一篇。
    await expect(
      page.getByRole("button", { name: /^新的一篇\s*在写/ }),
    ).toBeVisible();
    await expect(page.locator(".ai7-doc-card")).toBeVisible();
    await expect(row(page, "新闻稿")).toHaveAttribute("aria-current", "true");
    if (words) await ime.send("Input.insertText", { text: "后半" });
    else await page.keyboard.type("后半");
    await expect(box).toHaveValue(/前半后半$/);
  });
}

test("任务停下了：说为什么，给去那个任务的按钮", async ({ page }) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await say(page, "短一点");
  await started(page);
  const card = page.locator(".ai7-doc-card");
  await expect(card.getByRole("button", { name: "取消任务" })).toBeVisible();
  await expect(card.getByRole("button", { name: "看那个任务" })).toHaveCount(0);
  const task = await page.evaluate(() => {
    const { fake, server } = window;
    const [one] = server.started;
    const detail = server.tasks.get(one!.task)!;
    const stopped = fake.reply("tasks.one", "result_unknown").summary;
    const summary = {
      ...detail.summary,
      state: stopped.state,
      group: stopped.group,
      why: stopped.why,
      changed_at: detail.summary.changed_at + 10,
    };
    server.tasks.set(one!.task, { ...detail, summary });
    fake.change("tasks", "first");
    return one!.task;
  });
  await expect(card).toContainText("不知道服务商收到没有");
  // 右栏收着的，正文上面也有。
  await expect(
    main(page).getByRole("button", { name: "看那个任务" }),
  ).toBeVisible();
  await card.getByRole("button", { name: "看那个任务" }).click();
  expect(await page.evaluate(() => window.app.route.value)).toMatchObject({
    page: "tasks",
    task,
  });
});

for (const size of [
  { width: 1024, height: 720 },
  { width: 1920, height: 1080 },
]) {
  test(`${size.width}×${size.height}：说了好几句，回话、追问、框和按钮都还看得见；上面多出提示也一样`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await open(page);
    await openDoc(page, "新闻稿");
    if (size.width < 1280) await button(page, "和 AI 改这一篇").click();
    const seen = async () => {
      const last = talk(page).getByRole("listitem").last();
      await expect(last).toBeInViewport({ ratio: 1 });
      await expect(last.getByRole("button", { name: here })).toBeInViewport({
        ratio: 1,
      });
      await expect(aim(page)).toBeInViewport({ ratio: 1 });
      await expect(chat(page)).toBeInViewport({ ratio: 1 });
      await expect(button(page, "发送")).toBeInViewport({ ratio: 1 });
    };
    for (let nth = 0; nth < 8; nth++) {
      await say(page, `把内容简介改短一点，第 ${nth + 1} 回说`);
      await expect(talk(page).getByRole("listitem")).toHaveCount(2 * (nth + 1));
      await seen();
    }
    // 往上翻着看以前的，说了新的一句也翻回最后。
    await talk(page).getByRole("listitem").first().scrollIntoViewIfNeeded();
    await expect(talk(page).getByRole("listitem").last()).not.toBeInViewport();
    await say(page, "把内容简介改短一点，再说一回");
    await expect(talk(page).getByRole("listitem")).toHaveCount(18);
    await seen();
    await page.evaluate(() =>
      window.app.notice.set({
        text: "别处的一条提示。".repeat(20),
        buttons: [["知道了", () => {}]],
      }),
    );
    await seen();
    // 换篇再回来，还在最后一句。
    await openDoc(page, "内容简介");
    await openDoc(page, "新闻稿");
    await seen();
    // 另写一篇时框更高，也点得着。
    await swap(page).click();
    await targets(page).getByRole("button", { name: "另写一篇" }).click();
    await expect(aim(page)).toBeInViewport({ ratio: 1 });
    await expect(button(page, "开始写")).toBeInViewport({ ratio: 1 });
  });
}

test("键盘走得通：换篇、另写、选文种、开始", async ({ page }) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await swap(page).focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect(
    targets(page).getByRole("button", { name: "另写一篇" }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(aim(page).getByLabel("新闻稿")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(aim(page)).toContainText("会另写一篇：内容简介，对外用。");
  await page.keyboard.press("Tab");
  await page.keyboard.type("书店");
  await page.keyboard.press("Tab");
  await expect(aim(page).getByLabel("对外")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(aim(page)).toContainText("内容简介，给书店看，对内用。");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(chat(page)).toBeFocused();
  await page.keyboard.type("短一点");
  await page.keyboard.press("Enter");
  expect(await started(page)).toMatchObject({
    what: "synopsis",
    audience: "书店",
    channel: "internal",
  });
});

test("新建：确认框里开始写，取消以后不出版本", async ({ page }) => {
  await open(page);
  await button(page, "新建").click();
  const box = page.getByRole("dialog", { name: "新建文档" });
  await expect(box.getByLabel("对外")).toBeChecked();
  await box.getByLabel("书讯").check();
  await box.getByLabel("给谁看").fill("书店");
  await box.getByRole("button", { name: "开始写" }).click();
  expect(await started(page)).toMatchObject({
    kind: "write",
    what: "book_news",
    audience: "书店",
    channel: "external",
  });
  await main(page).getByRole("button", { name: "取消任务" }).click();
  await expect.poll(() => calls(page, "tasks.change")).toHaveLength(1);
});

test("手改还没存上时，不让 AI 开始改；写开始没开始说不准时不自己再发", async ({
  page,
}) => {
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
  await say(page, "短一点");
  await expect(talk(page)).toContainText("手头的字还没有存上");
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
  await expect(talk(page)).toContainText("有没有开始还说不准");
  await expect(talk(page)).not.toContainText("另出一版");
  await expect(page.locator(".ai7-doc-card")).toHaveCount(0);
});

test("一篇上的事还没有回话：再说一句不收，连点存版只存一次", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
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
  await openDoc(page, "新闻稿");
  await chat(page).fill("没发的话");
  await openDoc(page, "内容简介");
  await expect(chat(page)).toHaveValue("");
  await openDoc(page, "新闻稿");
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
  await open(page, () => {
    const { fake } = window;
    const sample = fake.reply("tasks.preview", "sent_before_and_unknown");
    fake.on("tasks.preview", () => ({ ...sample, review: null }));
    fake.on("tasks.start", ({ resend }) => {
      if (resend.length === 0) {
        throw fake.refusal("TASK_REFUSED", "resend_unconfirmed");
      }
    });
  });
  await openDoc(page, "新闻稿");
  await say(page, "短一点");
  const box = page.getByRole("dialog");
  await expect(box).toContainText("新闻稿 · 对外 · 第 2 版");
  const go = box.getByRole("button", { name: "开始" });
  // 等核对完再看：还在核对的时候按钮本来就是灰的。
  const agree = box.getByRole("checkbox");
  await expect(agree).toBeVisible();
  await expect(go).toBeDisabled();
  await agree.check();
  await go.click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(2);
  const [, again] = await calls(page, "tasks.start");
  const unknown = await page.evaluate(() =>
    window.fake
      .reply("tasks.preview", "sent_before_and_unknown")
      .unknown.map(({ attempt }) => attempt),
  );
  expect(again!.params["resend"]).toEqual(unknown);
  await expect(chat(page)).toHaveValue("");
});

for (const [which, words] of [
  ["no_model", "还没有配"],
  ["ask_without_tools", "缺这件事要用的能力"],
] as const) {
  test(`模型用不了的（${which}）：新建和改都开始不了`, async ({ page }) => {
    await open(page);
    await page.evaluate((which) => {
      const sample = window.fake.reply("tasks.preview", which);
      window.fake.on("tasks.preview", () => ({ ...sample, review: null }));
    }, which);
    await button(page, "新建").click();
    const box = page.getByRole("dialog", { name: "新建文档" });
    await expect(box).toContainText(words);
    await expect(box.getByRole("button", { name: "开始写" })).toBeDisabled();
    await box.getByRole("button", { name: "取消" }).click();
    await openDoc(page, "新闻稿（二）");
    await button(page, "整篇重写").click();
    const again = page.getByRole("dialog", { name: "整篇重写" });
    await expect(again).toContainText(words);
    await expect(again.getByRole("button", { name: "开始" })).toBeDisabled();
  });
}
