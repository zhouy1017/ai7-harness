// 审稿报告上改评分、只重写评语。服务是假的（`page.ts`），真的由 T-429 接上再验：这里只管页面交的是什么、
// 照读到的摆，断开、晚到、别处换过以后不丢编辑填的，也不替编辑再交一遍。

import { expect, type Page, test } from "@playwright/test";
import { asksAbout, close, notice } from "../library/open";
import {
  button,
  calls,
  main,
  open,
  openDoc,
  row,
  saved,
  started,
  type,
  versionRow,
  writes,
} from "./helpers";

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

/** 报告带上评分：头一项程序算了 14.5，有一条扣分的；第二项编辑定过 16.5；一样高风险没有复核。 */
const scored = () => {
  const { fake, server } = window;
  const sheet = structuredClone(fake.reply("documents.one", "report").score!);
  const [first, second] = sheet.items;
  Object.assign(first!, { full: 200, computed: 145, edited: null });
  Object.assign(second!, { full: 200, computed: 140, edited: 165 });
  server.doc("report").versions[0]!.score = sheet;
};

async function report(page: Page, title = "内部审稿报告"): Promise<void> {
  await open(page, scored);
  await openDoc(page, title);
  await expect(scores(page)).toBeVisible();
}

const scores = (page: Page) => page.getByRole("region", { name: "评分" });
const item = (page: Page, name: string) =>
  scores(page).getByRole("group", { name, exact: true });
const box = (page: Page, name: string) => page.getByLabel(`“${name}”定几分`);
const set = (page: Page, name: string) =>
  item(page, name).getByRole("button", { name: "定下" });
const conclude = (page: Page, name: string) =>
  scores(page)
    .getByRole("group", { name: "结论" })
    .getByRole("button", { name });
const changes = async (page: Page) =>
  (await calls(page, "documents.score")).map(
    ({ params }) => params["changes"] as unknown,
  );
const hold = (page: Page, answered = false) =>
  page.evaluate(
    (answered) => window.fake.hold("documents.score", { answered }),
    answered,
  );
/** 断开，等接上新的服务进程。 */
async function reconnect(page: Page): Promise<void> {
  await page.evaluate(() => window.fake.disconnect());
  await expect
    .poll(() =>
      page.evaluate(() => {
        const link = window.app.link.value;
        return link.state === "ready" && link.epoch;
      }),
    )
    .toBe("epoch-2");
}

test("定一项的分：半分照十分之一分交，编辑定的为准，总分照服务算的摆；能退回程序算的", async ({
  page,
}) => {
  await report(page);
  await expect(scores(page)).toContainText("总分 73 ");
  await box(page, "主题").fill("16.5");
  await box(page, "主题").press("Enter");
  await expect(item(page, "主题")).toContainText("主题：16.5 / 20");
  await expect(item(page, "主题")).toContainText("编辑定的分");
  // 165+165+140×3，没有让页面自己加。
  await expect(scores(page)).toContainText("总分 75 ");
  await expect(box(page, "主题")).toHaveValue("");
  expect(await calls(page, "documents.score")).toMatchObject([
    {
      params: {
        manuscript: "first-manuscript",
        document: "report",
        base: { version: 1, edits: 0 },
        changes: [{ kind: "score", item: "theme", score: 165 }],
      },
    },
  ]);
  await item(page, "主题")
    .getByRole("button", { name: "退回程序算的 14.5 分" })
    .click();
  await expect(item(page, "主题")).toContainText("主题：14.5 / 20");
  await expect(item(page, "主题")).not.toContainText("编辑定的分");
  expect((await changes(page)).at(-1)).toEqual([
    { kind: "score", item: "theme", score: null },
  ]);
});

test("总分照服务答的摆，页面不自己加", async ({ page }) => {
  // 答什么要在打开文档页以前定好：页面一打开就读，读完再改，它不会再问。
  await open(page, () => {
    const { fake, server } = window;
    const score = structuredClone(fake.reply("documents.one", "report").score!);
    Object.assign(score, { total: 615, grade: "adequate" });
    server.doc("report").versions[0]!.score = score;
  });
  await openDoc(page, "内部审稿报告");
  await expect(scores(page)).toContainText("总分 61.5 · 合格");
});

for (const text of ["14.35", "20.1", "-1", "十五", "1e1"]) {
  test(`填的不在满分以内、小数不止一位的（${text}）：不交，说清楚，字留着`, async ({
    page,
  }) => {
    await report(page);
    await box(page, "主题").fill(text);
    await set(page, "主题").click();
    await expect(item(page, "主题").getByRole("alert")).toContainText(
      "0 到 20 之间",
    );
    await expect(box(page, "主题")).toHaveValue(text);
    expect(await changes(page)).toEqual([]);
  });
}

test("填分到十分之一分都收（第 159 条）：14.3 照 143 交", async ({ page }) => {
  await report(page);
  await box(page, "主题").fill("14.3");
  await set(page, "主题").click();
  await expect(item(page, "主题")).toContainText("主题：14.3 / 20");
  expect(await changes(page)).toEqual([
    [{ kind: "score", item: "theme", score: 143 }],
  ]);
});

test("推翻一条扣分依据，再恢复；长处不给推翻", async ({ page }) => {
  await report(page);
  const theme = item(page, "主题");
  await theme.locator("summary").click();
  const over = (name: string) =>
    theme.getByRole("button", { name, exact: true });
  await expect(over("推翻“主题”的第 1 条依据")).toHaveCount(0);
  await over("推翻“主题”的第 2 条依据").click();
  await expect(over("恢复“主题”的第 2 条依据")).toBeVisible();
  // 还了几分是服务说的。
  await expect(theme).toContainText("主题：16.5 / 20");
  await over("恢复“主题”的第 2 条依据").click();
  await expect(theme).toContainText("主题：14.5 / 20");
  expect(await changes(page)).toEqual([
    [{ kind: "evidence", item: "theme", number: 2, overruled: true }],
    [{ kind: "evidence", item: "theme", number: 2, overruled: false }],
  ]);
});

test("高风险没有复核，服务不许推荐出版，照它说的写；标成复核过再选就行", async ({
  page,
}) => {
  await report(page);
  await conclude(page, "建议出版").click();
  await expect(notice(page)).toContainText("还有高风险的地方没有复核");
  await expect(conclude(page, "建议出版")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(conclude(page, "修改后再议")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const risk = scores(page).getByRole("listitem").filter({ hasText: "高风险" });
  await expect(risk).toContainText("未复核");
  await risk.getByRole("button", { name: "标成已人工复核" }).click();
  await expect(risk).toContainText("已人工复核");
  await conclude(page, "建议出版").click();
  await expect(scores(page)).toContainText("建议出版（你定的）");
  expect((await changes(page)).slice(1)).toEqual([
    [{ kind: "risk", risk: "policy", reviewed: true }],
    [{ kind: "conclude", conclusion: "recommend" }],
  ]);
});

test("填了没有定下的：换篇、换页回来还在，关窗口要问，说回去就摆出来", async ({
  page,
}) => {
  await report(page);
  await box(page, "主题").fill("16");
  await openDoc(page, "新闻稿");
  await button(page, "稿件").click();
  await asksAbout(page, "报告里“主题”填的分", "还没有存好");
  await button(page, "回去接着填").click();
  await expect(box(page, "主题")).toHaveValue("16");
  await box(page, "主题").fill("");
  await close(page);
  await expect
    .poll(() => page.evaluate(() => window.fake.closeAnswers.at(-1)))
    .toBe(true);
});

test("写下了、回话没送到：查一下只读不再交，查到就清掉框里的", async ({
  page,
}) => {
  await report(page);
  await hold(page, true);
  await box(page, "主题").fill("16.5");
  await set(page, "主题").click();
  await expect.poll(() => changes(page)).toHaveLength(1);
  await reconnect(page);
  const look = notice(page).getByRole("button", { name: "查一下结果" });
  await expect(notice(page)).toContainText(
    "还不知道有没有把“主题”定成 16.5 分",
  );
  await expect(box(page, "主题")).toHaveValue("16.5");
  const before = (await writes(page)).length;
  await look.click();
  // 点下去提示先收走，读到了才说话。
  await page.waitForTimeout(400);
  await expect(notice(page)).toBeHidden();
  await expect(box(page, "主题")).toHaveValue("");
  await expect(item(page, "主题")).toContainText("主题：16.5 / 20");
  expect(await writes(page)).toHaveLength(before);
});

test("没有写下、回话也没有：查到没有定，填的留着，不替编辑再交", async ({
  page,
}) => {
  await report(page);
  await hold(page);
  await box(page, "主题").fill("16.5");
  await set(page, "主题").click();
  await expect.poll(() => changes(page)).toHaveLength(1);
  await reconnect(page);
  await page.evaluate(() => window.fake.release("documents.score"));
  await notice(page).getByRole("button", { name: "查一下结果" }).click();
  await expect(notice(page)).toContainText("没有把“主题”定成 16.5 分");
  await expect(box(page, "主题")).toHaveValue("16.5");
  await expect(item(page, "主题")).toContainText("主题：14.5 / 20");
  expect(await changes(page)).toHaveLength(1);
});

for (const [what, moved, words] of [
  [
    "已经换了一版，那一版的分正好也一样",
    () => {
      const { server } = window;
      server.elsewhere("report", "另出的一版。", false);
      const report = server.doc("report");
      const score = structuredClone(report.versions[0]!.score!);
      score.items[0]!.edited = 165;
      report.versions[1]!.score = score;
    },
    "报告现在是第 2 版",
  ],
  [
    "恢复过备份",
    () =>
      window.fake.operation("r", {
        kind: { name: "backup.restore" },
        status: { state: "ended", end: { result: "succeeded" } },
      }),
    "恢复或者合并过备份",
  ],
] as const) {
  test(`改分没有回音，查的时候${what}：说查不准，填的留着，不当成改好了，也不叫人再点`, async ({
    page,
  }) => {
    await report(page);
    await hold(page);
    await box(page, "主题").fill("16.5");
    await set(page, "主题").click();
    await expect.poll(() => changes(page)).toHaveLength(1);
    await page.evaluate(moved);
    await reconnect(page);
    await page.evaluate(() => window.fake.release("documents.score"));
    await notice(page).getByRole("button", { name: "查一下结果" }).click();
    await expect(notice(page)).toContainText(words);
    await expect(notice(page)).not.toContainText("再点一次");
    await expect(notice(page)).not.toContainText("查过了，没有");
    await expect(box(page, "主题")).toHaveValue("16.5");
    expect(await changes(page)).toHaveLength(1);
  });
}

test("回话晚到，途中框里又改成了别的：新填的留着", async ({ page }) => {
  await report(page);
  await hold(page, true);
  await box(page, "主题").fill("16.5");
  await set(page, "主题").click();
  await expect.poll(() => changes(page)).toHaveLength(1);
  await box(page, "主题").fill("18");
  // 前一次还没有回话，不收第二次。
  await expect(set(page, "主题")).toBeDisabled();
  await page.evaluate(() => window.fake.release("documents.score"));
  await expect(item(page, "主题")).toContainText("主题：16.5 / 20");
  await expect(box(page, "主题")).toHaveValue("18");
  await set(page, "主题").click();
  await expect(item(page, "主题")).toContainText("主题：18 / 20");
  await expect(box(page, "主题")).toHaveValue("");
});

test("报告已经换了一版、画面还不知道：服务不收，填的留着，看过新的再定", async ({
  page,
}) => {
  await report(page);
  await box(page, "主题").fill("16.5");
  // 换了一版，变动的消息还没有到。
  await page.evaluate(() =>
    window.server.elsewhere("report", "AI 另写的一版。", false),
  );
  await set(page, "主题").click();
  await expect(notice(page)).toBeVisible();
  await expect(box(page, "主题")).toHaveValue("16.5");
  expect(
    await page.evaluate(
      () => window.server.doc("report").versions[1]!.score!.items[0]!.edited,
    ),
  ).toBeNull();
  await page.evaluate(() => window.fake.change("documents", "first"));
  await expect(row(page, "内部审稿报告")).toContainText("第 2 版");
  await set(page, "主题").click();
  await expect(item(page, "主题")).toContainText("主题：16.5 / 20");
  expect((await calls(page, "documents.score")).at(-1)!.params["base"]).toEqual(
    { version: 2, edits: 0 },
  );
});

test("新的一版没有那一项了：填的说出来，能清掉，不留一个看不见的", async ({
  page,
}) => {
  await report(page);
  await box(page, "主题").fill("16.5");
  await page.evaluate(() => {
    const { server, fake } = window;
    server.elsewhere("report", "另一套评分。");
    const { score } = server.doc("report").versions[1]!;
    const next = structuredClone(score!);
    next.items.shift();
    server.doc("report").versions[1]!.score = next;
    fake.change("documents", "first");
  });
  const stray = main(page)
    .getByRole("alert")
    .filter({ hasText: "没有“主题”这一项" });
  await expect(stray).toContainText("16.5");
  await stray.getByRole("button", { name: "不要了" }).click();
  await expect(stray).toHaveCount(0);
  await close(page);
  await expect
    .poll(() => page.evaluate(() => window.fake.closeAnswers.at(-1)))
    .toBe(true);
});

test("自己刚手改过正文：先等手改存上，照存上以后的那一份改分", async ({
  page,
}) => {
  await report(page);
  await type(page, "手改");
  await box(page, "主题").fill("16.5");
  await set(page, "主题").click();
  await expect(item(page, "主题")).toContainText("主题：16.5 / 20");
  await expect(saved(page)).toHaveText("手改已自动保存，还没存成版本");
  expect((await calls(page, "documents.score")).at(-1)!.params["base"]).toEqual(
    { version: 1, edits: 1 },
  );
});

test("看旧版的时候只能看分，不能改", async ({ page }) => {
  await report(page);
  await page.evaluate(() => window.server.elsewhere("report", "第二版。"));
  await button(page, "第 2 版 · 版本").click();
  await versionRow(page, 1).click();
  await expect(scores(page)).toBeVisible();
  await expect(box(page, "主题")).toHaveCount(0);
  await expect(button(page, "只重写评语")).toHaveCount(0);
});

// ---- 只重写评语

test("只重写评语：稿件没有改过也能用，只交这一种，确认过才交，别的什么也不写", async ({
  page,
}) => {
  await report(page);
  await expect(page.getByRole("region", { name: "稿件改过了" })).toHaveCount(0);
  await button(page, "只重写评语").click();
  const ask = page.getByRole("dialog", { name: "只重写评语" });
  await expect(ask).toContainText("内部审稿报告");
  expect(await writes(page)).toEqual([]);
  await ask.getByRole("button", { name: "开始" }).click();
  expect(await started(page)).toEqual({
    kind: "revise",
    document: "report",
    base: { version: 1, edits: 0 },
    how: { kind: "comments" },
  });
  await page.waitForTimeout(300);
  expect(await writes(page)).toEqual(["tasks.start"]);
  const [shown] = await calls(page, "tasks.preview");
  expect(shown!.params["request"]).toMatchObject({ how: { kind: "comments" } });
  // 写着的时候不能再来一次。
  await expect(button(page, "只重写评语")).toBeDisabled();
});

test("只重写评语没有回音，查了没有开始：编辑没说过话，不说“你说的还在”", async ({
  page,
}) => {
  await report(page);
  await page.evaluate(() => window.fake.hold("tasks.start"));
  await button(page, "只重写评语").click();
  await page.getByRole("dialog").getByRole("button", { name: "开始" }).click();
  await started(page);
  await page.evaluate(() =>
    window.fake.on("tasks.one", () => {
      throw window.failure({ code: "NOT_FOUND", reason: { kind: "task" } });
    }),
  );
  await reconnect(page);
  await page.evaluate(() => window.fake.release("tasks.start"));
  await notice(page).getByRole("button", { name: "查一下结果" }).click();
  await expect(notice(page)).toContainText("查过了，没有开始。");
  await expect(notice(page)).toContainText("再点一次“只重写评语”");
  await expect(page.getByText("你说的还在")).toHaveCount(0);
  await started(page);
});

test("只重写评语开始了、回话没送到，自动查又断开：不说没有做，留着“查一下结果”，不能再点一次", async ({
  page,
}) => {
  await report(page);
  await page.evaluate(() => {
    window.fake.hold("tasks.start", { answered: true });
    window.fake.hold("tasks.one");
  });
  await button(page, "只重写评语").click();
  await page.getByRole("dialog").getByRole("button", { name: "开始" }).click();
  await started(page);
  await reconnect(page);
  await expect
    .poll(async () => (await calls(page, "tasks.one")).length)
    .toBeGreaterThan(0);
  await page.evaluate(() => window.fake.disconnect());
  await expect(notice(page)).toContainText(
    "刚才查过，没有查出来：后台服务断开了。先别再做一次，过一会儿再查。",
  );
  for (const words of ["没有做", "没有改动", "再试一次"]) {
    await expect(page.getByText(words)).toHaveCount(0);
  }
  await expect(
    notice(page).getByRole("button", { name: "查一下结果" }),
  ).toBeVisible();
  await expect(button(page, "只重写评语")).toBeDisabled();
  await started(page);
});

test("只重写评语以前要先把手改存成一版，回话在路上恢复过备份：不开始，说清楚", async ({
  page,
}) => {
  await report(page);
  await type(page, "手改的一句。");
  await expect(saved(page)).toHaveText("手改已自动保存，还没存成版本");
  await page.evaluate(() =>
    window.fake.hold("documents.save_version", { answered: true }),
  );
  await button(page, "只重写评语").click();
  await page.getByRole("dialog").getByRole("button", { name: "开始" }).click();
  await expect
    .poll(() => calls(page, "documents.save_version"))
    .toHaveLength(1);
  await page.evaluate(() => {
    window.fake.operation("r", {
      kind: { name: "backup.restore" },
      status: { state: "ended", end: { result: "succeeded" } },
    });
    window.fake.release("documents.save_version");
  });
  await expect(notice(page)).toContainText("恢复或者合并过备份");
  await expect(notice(page)).toContainText("再点一次“只重写评语”");
  await page.waitForTimeout(300);
  expect(await calls(page, "tasks.start")).toEqual([]);
});

test("有填了没有定下的分：先不让重写评语，说清为什么；定下以后再重写，编辑定的分还在", async ({
  page,
}) => {
  await report(page);
  await box(page, "主题").fill("16.5");
  await expect(button(page, "只重写评语")).toBeDisabled();
  await expect(scores(page)).toContainText("有填了还没有定下的分");
  await set(page, "主题").click();
  await button(page, "只重写评语").click();
  await page.getByRole("dialog").getByRole("button", { name: "开始" }).click();
  await started(page);
  await page.evaluate(() =>
    window.server.finish(window.server.started[0]!.task),
  );
  await expect(row(page, "内部审稿报告")).toContainText("第 2 版");
  await expect(item(page, "主题")).toContainText("主题：16.5 / 20");
  await expect(item(page, "主题")).toContainText("编辑定的分");
});

test("只重写评语的确认框开着时恢复过备份，再点开始：不在换上来的库里开始，说清楚", async ({
  page,
}) => {
  await report(page);
  await button(page, "只重写评语").click();
  const go = page.getByRole("dialog").getByRole("button", { name: "开始" });
  await expect(go).toBeEnabled();
  await page.evaluate(() =>
    window.fake.operation("r", {
      kind: { name: "backup.restore" },
      status: { state: "ended", end: { result: "succeeded" } },
    }),
  );
  // 刚换过的那一会儿本来就不让开始，等它过去。
  await page.waitForTimeout(1000);
  await go.click();
  await page.waitForTimeout(300);
  expect(await calls(page, "tasks.start")).toEqual([]);
  await expect(notice(page)).toContainText("恢复或者合并过备份");
  await expect(notice(page)).toContainText("再点一次“只重写评语”");
});
