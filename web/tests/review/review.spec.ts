import { expect, type Locator, type Page, test } from "@playwright/test";
import type { BriefNow } from "../../src/generated/BriefNow";
import type { Coverage } from "../../src/generated/Coverage";
import type { CoverageState } from "../../src/generated/CoverageState";
import type { Finding } from "../../src/generated/Finding";
import type { Mark } from "../../src/generated/Mark";
import { FAILURES } from "../../src/generated/replies";
import type { ReadOp } from "../../src/generated/ReadOp";
import type { Schemes } from "../../src/generated/Schemes";
import type { ServiceError } from "../../src/generated/ServiceError";
import type { TaskDetail } from "../../src/generated/TaskDetail";
import type { TaskPreview } from "../../src/generated/TaskPreview";
import type { TaskSummary } from "../../src/generated/TaskSummary";
import { gapWords } from "../../src/features/why/words";
import { errorText } from "../../src/shell/errorText";
import { swapping } from "../tasks/swaps";
import {
  at,
  BOOK,
  button,
  chapter,
  chapterList,
  CHAPTERS,
  COVERAGE_BOOK,
  dialog,
  DONE_TASK,
  EARLIER,
  finding,
  FINDINGS,
  gap,
  GAPS,
  head,
  headTitle,
  landed,
  MANUSCRIPT,
  MARK,
  mount,
  order,
  preview,
  QUOTE,
  sample,
  sent,
  settle,
  stages,
  task,
} from "./page";

test("三种看法不发请求、不丢条目、条数不相加", async ({ page }) => {
  await mount(page);
  const views = page.getByRole("group", { name: "看法" });
  await expect(views.getByRole("button", { name: /要和作者谈的/ })).toHaveText(
    "要和作者谈的1",
  );
  await expect(page.getByText("理由f1")).toBeVisible();
  await expect(page.getByText(/共 1 条，还等着处置的 1 条/)).toBeVisible();

  const before = await page.evaluate(() => window.fake.calls.length);
  await views.getByRole("button", { name: /逐章要改的/ }).click();
  // 同一句里的两条合在一起，那一句只引一次，展开看各条。
  await expect(page.getByText(/共 3 条，还等着处置的 2 条/)).toBeVisible();
  const sentence = page.getByRole("button", { name: /这一句 2 条/ });
  await sentence.click();
  await expect(page.locator(".ai7-finding")).toHaveCount(3);
  await views.getByRole("button", { name: /机械类/ }).click();
  await expect(page.locator(".ai7-finding")).toHaveCount(1);
  await views.getByRole("button", { name: /要和作者谈的/ }).click();
  await expect(page.locator(".ai7-finding")).toHaveCount(1);
  expect(await page.evaluate(() => window.fake.calls.length)).toBe(before);
  // 页签上各写各的，没有哪里写 1 + 3 + 1。
  await expect(page.locator(".ai7-review")).not.toContainText("5 条");
});

test("从条目跳回稿件里的那一句，选中它", async ({ page }) => {
  await mount(page);
  await button(page, QUOTE).click();
  await expect(page.locator(".ai7-editor:visible")).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => getSelection()!.toString()))
    .toBe(QUOTE);
});

test("在总览里处置，走批注那一套写入", async ({ page }) => {
  await mount(page);
  await button(page, "已处理").click();
  await expect.poll(() => sent(page, "marks.change")).toHaveLength(1);
  const [change] = await sent(page, "marks.change");
  expect(change!.params.changes[0]).toMatchObject({
    kind: "decide",
    mark: "m1",
    state: "resolved",
  });
});

test("停在哪一章照第一张没做完的工单，几处的数一致，续审接着原来的任务", async ({
  page,
}) => {
  await mount(page);
  const head = page.getByRole("region", { name: "审阅进度" });
  await expect(head.locator("h2")).toHaveText(
    "已审 1 / 3 章 · 停在《二　渡口》",
  );
  await expect(head.getByRole("listitem")).toHaveCount(3);
  await expect(
    head.getByRole("listitem", { name: "2　二　渡口 · 停在这里" }),
  ).toBeVisible();
  await button(page, "覆盖与缺口").click();
  await expect(page.getByRole("region", { name: "各章" })).toContainText(
    "各章：已审 1 / 3 章",
  );

  await head.getByRole("button", { name: "接着做" }).click();
  await expect.poll(() => sent(page, "tasks.change")).toHaveLength(1);
  expect((await sent(page, "tasks.change"))[0]!.params).toEqual({
    manuscript: MANUSCRIPT,
    task: "t1",
    change: { kind: "continue" },
  });

  await button(page, "开始审阅").click();
  await dialog(page).getByRole("radio", { name: /续审/ }).check();
  await dialog(page).getByRole("button", { name: "接着做" }).click();
  await expect.poll(() => sent(page, "tasks.change")).toHaveLength(2);
  const [fromHead, fromBox] = await sent(page, "tasks.change");
  expect(fromBox!.params).toEqual(fromHead!.params);
  expect(await sent(page, "tasks.start")).toHaveLength(0);
  await expect(page.getByText("接着审了。")).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
});

test("缺口点得开，只补那一处，改动后未查的单列", async ({ page }) => {
  await mount(page);
  await button(page, "覆盖与缺口").click();
  await expect(page.getByText("沿用旧稿结论，未复核")).toBeVisible();
  await expect(page.getByText("未复核的低把握 2 条")).toBeVisible();
  const changed = page.getByRole("region", { name: "改动以后没查的段落" });
  await expect(changed.locator("h3")).toHaveText("改动以后没查的段落：7 段");
  await expect(changed.getByRole("listitem")).toHaveCount(1);
  const rest = page.getByRole("region", { name: "还有缺口的地方" });
  await expect(rest.getByRole("listitem")).toHaveCount(2);
  await expect(rest).toContainText("同样的错连着出了几次");

  await rest.getByRole("button", { name: "补查这一部分" }).click();
  await expect(dialog(page)).toContainText("只补《二　渡口》");
  await expect(dialog(page)).toContainText("补 2 处缺口");
  await dialog(page).getByRole("button", { name: "开始补查" }).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  expect((await sent(page, "tasks.start"))[0]!.params.request).toMatchObject({
    kind: "review",
    range: { kind: "gaps", chapters: ["c2"], states: ["unchecked"] },
  });
  // 等这一笔有了回话、框收起来，再开下一处。
  await expect(dialog(page)).toHaveCount(0);

  await rest.getByRole("button", { name: "复核把握不大的" }).click();
  await dialog(page).getByRole("button", { name: "开始补查" }).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(2);
  expect(
    (await sent(page, "tasks.start"))[1]!.params.request.range,
  ).toMatchObject({ states: ["low"] });

  await rest.getByRole("button", { name: "看原文" }).first().click();
  await expect(page.locator(".ai7-editor:visible")).toBeVisible();
});

test("确认框写明要做多少；大改要编辑选；没填标准不挡着开始", async ({
  page,
}) => {
  await mount(page, {
    tasks: [],
    preview: "review_after_a_big_change",
    standard: false,
  });
  await expect(page.getByRole("region", { name: "审阅进度" })).toContainText(
    "还没有审过 · 共 3 章",
  );
  await button(page, "开始审阅").click();
  const box = dialog(page);
  await expect(box).toContainText(
    "按改动更新 3 章，重读 1 章，其余 20 章沿用。",
  );
  const start = box.getByRole("button", { name: "开始审阅" });
  await expect(start).toBeDisabled();
  await box.getByRole("radio", { name: /沿用以前的，并标明没有复核/ }).check();
  await expect(start).toBeEnabled();
  await start.click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  const params = (await sent(page, "tasks.start"))[0]!.params;
  expect(params).toMatchObject({
    manuscript: MANUSCRIPT,
    routes: [],
    resend: [],
    request: {
      kind: "review",
      range: { kind: "book" },
      reread: "reuse_unchecked",
    },
  });
  await expect(box).toBeHidden();
});

test("五种范围里的所选章和只审改动照选的交", async ({ page }) => {
  await mount(page, { tasks: [] });
  await button(page, "开始审阅").click();
  const box = dialog(page);
  const start = box.getByRole("button", { name: "开始审阅" });
  await box.getByRole("radio", { name: /所选章/ }).check();
  await expect(start).toBeDisabled();
  await box.getByRole("checkbox", { name: "三　信" }).check();
  await start.click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  // 对话框里有同名的按钮，等它收起再点页面上的。
  await expect(box).toBeHidden();
  await button(page, "开始审阅").click();
  await box.getByRole("radio", { name: /只审改动/ }).check();
  await start.click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(2);
  const ranges = (await sent(page, "tasks.start")).map(
    (one) => one.params.request.range,
  );
  expect(ranges).toEqual([
    { kind: "chapters", chapters: ["c3"] },
    { kind: "changes" },
  ]);
});

test("开始以后显示一行按什么标准审，点开就能改", async ({ page }) => {
  await mount(page);
  const line = page.getByRole("button", { name: /^审阅标准：/ });
  await expect(line).toHaveText(
    "审阅标准：这一次照的是轻度规范（AI7 判断的），因为：通篇用旧译名，前后一致。以后的还没有定，下次开工先定。",
  );
  await expect(dialog(page)).toHaveCount(0);
  await line.click();
  const form = page.getByRole("form", { name: "改审阅标准" });
  await form.getByRole("combobox").selectOption("contemporary");
  await form.getByRole("button", { name: "存下" }).click();
  await expect.poll(() => sent(page, "brief.set_standard")).toHaveLength(1);
  const params = (await sent(page, "brief.set_standard"))[0]!.params;
  expect(params.standard.book).toMatchObject({
    level: "contemporary",
    set_by: "editor",
  });
  expect(params.standard.parts).toHaveLength(2);
});

test("清单分三页的接着读完，中间那一页也一条不丢", async ({ page }) => {
  // 每页一条，中间那一页是：没查的一章，停下的那一步，单列的那处缺口，和别的合成一句的那条批注。
  await mount(page, {
    chapters: [
      chapter("c1", "一　桂花", "checked"),
      chapter("c2", "二　渡口", "unchecked"),
      chapter("c3", "三　信", "checked"),
    ],
    trouble: {
      paged: [
        "coverage.chapters",
        "tasks.orders",
        "coverage.gaps",
        "findings.page",
      ],
    },
  });
  await expect(headTitle(page)).toHaveText("已审 2 / 3 章 · 停在《二　渡口》");
  await expect(head(page).getByRole("listitem")).toHaveCount(3);
  await button(page, "逐章要改的2").click();
  await page.getByRole("button", { name: /这一句 2 条/ }).click();
  await expect(page.locator(".ai7-finding")).toHaveText([
    /理由f1/,
    /理由f2/,
    /理由f3/,
  ]);
  await button(page, "覆盖与缺口").click();
  await expect(chapterList(page).locator("h3")).toHaveText(
    "各章：已审 2 / 3 章",
  );
  await expect(chapterList(page).locator(".ai7-pill")).toHaveText([
    "已查",
    "还没查",
    "已查",
  ]);
  await expect(page.locator(".ai7-gap .ai7-pill")).toHaveText([
    "改动以后没查",
    "还没查",
    "把握不大，没有复核",
  ]);
});

test("上次发过、结果不明的，看过说明点了同意才能开始", async ({ page }) => {
  await mount(page, { tasks: [], preview: "sent_before_and_unknown" });
  await button(page, "开始审阅").click();
  const start = dialog(page).getByRole("button", { name: "开始审阅" });
  await expect(dialog(page)).toContainText("15 次以前发出去的，不知道结果");
  await expect(start).toBeDisabled();
  const agree = dialog(page).getByRole("checkbox", { name: /同意重发/ });
  await agree.check();
  await expect(start).toBeEnabled();
  // 又不同意了，就又不能开始。
  await agree.uncheck();
  await expect(start).toBeDisabled();
  await agree.check();
  await start.click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  const { resend } = (await sent(page, "tasks.start"))[0]!.params;
  expect(resend).toEqual(
    preview("sent_before_and_unknown").unknown.map(({ attempt }) => attempt),
  );
});

test("开始没有回话：不说成功，不自己再发；查结果只看，开始了才说开始了", async ({
  page,
}) => {
  await mount(page, { tasks: [] });
  await button(page, "开始审阅").click();
  await page.evaluate(() => window.fake.hold("tasks.start"));
  const box = dialog(page);
  await box.getByRole("button", { name: "开始审阅" }).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  await page.evaluate(() => window.fake.disconnect());
  await expect(page.getByText("还不知道办成没有").first()).toBeVisible();
  await expect(box).toBeVisible();
  await expect(box.getByRole("button", { name: "开始审阅" })).toBeDisabled();
  await expect(page.getByText("审阅开始了")).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(await sent(page, "tasks.start")).toHaveLength(1);

  await page.evaluate(() => window.fake.release("tasks.start"));
  // 原来断言用同一个写入号再交一次。第 245 条定了“查一下结果”只读不写。
  await button(page, "查一下结果").click();
  await expect(box).toBeHidden();
  await expect(page.getByText("审阅开始了")).toBeVisible();
  expect(await sent(page, "tasks.start")).toHaveLength(1);
});

test("开始没有回话，查了没有开始：照实说，框还开着，能再点一次", async ({
  page,
}) => {
  await mount(page, { tasks: [] });
  await button(page, "开始审阅").click();
  await page.evaluate(() => {
    window.fake.hold("tasks.start");
    window.fake.on("tasks.one", () => {
      throw window.failure({ code: "NOT_FOUND", reason: { kind: "task" } });
    });
  });
  const box = dialog(page);
  const start = box.getByRole("button", { name: "开始审阅" });
  await start.click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  await page.evaluate(() => {
    window.fake.disconnect();
    window.fake.release("tasks.start");
  });
  await button(page, "查一下结果").click();
  await expect(page.getByText("查过了，审阅没有开始。")).toBeVisible();
  await expect(page.getByText("审阅开始了")).toHaveCount(0);
  await expect(start).toBeEnabled();
  expect(await sent(page, "tasks.start")).toHaveLength(1);
});

for (const landed of [true, false]) {
  test(`改审阅标准没有回话，${landed ? "存下了" : "没有存下"}：查一下只看，照实说`, async ({
    page,
  }) => {
    await mount(page, { tasks: [] });
    await page.getByRole("button", { name: /审阅标准/ }).click();
    const form = page.getByRole("form", { name: "改审阅标准" });
    await form.getByRole("combobox").selectOption("contemporary");
    await page.evaluate((landed) => {
      window.fake.on("brief.set_standard", ({ standard }) => {
        window.served.brief.brief.standard = standard;
      });
      window.fake.hold("brief.set_standard", { answered: landed });
    }, landed);
    await form.getByRole("button", { name: "存下" }).click();
    await expect.poll(() => sent(page, "brief.set_standard")).toHaveLength(1);
    await page.evaluate(() => {
      window.fake.disconnect();
      window.fake.release("brief.set_standard");
    });
    await button(page, "查一下结果").click();
    if (landed) await expect(form).toHaveCount(0);
    else {
      await expect(page.getByText("审阅标准没有存下")).toBeVisible();
      await expect(form.getByRole("combobox")).toHaveValue("contemporary");
    }
    expect(await sent(page, "brief.set_standard")).toHaveLength(1);
  });
}

for (const [how, quit] of [
  [
    "点“关掉”",
    (page: Page) => dialog(page).getByRole("button", { name: "关掉" }).click(),
  ],
  ["按 Esc", (page: Page) => page.keyboard.press("Escape")],
] as const) {
  test(`开始交出去了还没回话，${how}再打开框：不能又开始一次`, async ({
    page,
  }) => {
    await mount(page, { tasks: [] });
    await page.evaluate(() => window.fake.hold("tasks.start"));
    await button(page, "开始审阅").click();
    const box = dialog(page);
    const start = box.getByRole("button", { name: "开始审阅" });
    await start.click();
    await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
    await quit(page);
    await expect(box).toHaveCount(0);
    await button(page, "开始审阅").click();
    // 要做多少已经算出来了，点不动只能是因为上一次还没有回话。
    await expect(box).toContainText("按改动更新 3 章");
    await expect(box).toContainText("正在交给服务…");
    await expect(start).toBeDisabled();
    await start.click({ force: true });
    await settle(page);
    expect(await sent(page, "tasks.start")).toHaveLength(1);
    await expect(page.getByText("审阅开始了")).toHaveCount(0);

    await page.evaluate(() => window.fake.release("tasks.start"));
    await expect(page.getByText("审阅开始了")).toBeVisible();
    await expect(box).toHaveCount(0);
    await settle(page);
    expect(await sent(page, "tasks.start")).toHaveLength(1);
  });
}

test("开始交出去了还没回话，又点了一处缺口：换过来的框也不能开始", async ({
  page,
}) => {
  await mount(page);
  await page.evaluate(() => window.fake.hold("tasks.start"));
  await button(page, "开始审阅").click();
  const box = dialog(page);
  await box.getByRole("button", { name: "开始审阅" }).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  await button(page, "覆盖与缺口").click();
  await page
    .getByRole("region", { name: "改动以后没查的段落" })
    .getByRole("button", { name: "补查这一部分" })
    .click();
  await expect(box).toContainText("只补《三　信》");
  await expect(box).toContainText("补 2 处缺口。");
  await expect(box.getByRole("button", { name: "开始补查" })).toBeDisabled();
  await page.evaluate(() => window.fake.release("tasks.start"));
  await expect(page.getByText("审阅开始了")).toBeVisible();
  expect(await sent(page, "tasks.start")).toHaveLength(1);
});

for (const [how, quit] of [
  [
    "关了框，再点“不查了”",
    async (page: Page) => {
      // 收了框不等于不要了：开始了没有还不知道，不能再开始一次。
      await dialog(page).getByRole("button", { name: "关掉" }).click();
      await expect(button(page, "查一下结果")).toBeVisible();
      await button(page, "开始审阅").click();
      await expect(
        dialog(page).getByRole("button", { name: "开始审阅" }),
      ).toBeDisabled();
      await button(page, "不查了").click();
    },
  ],
  ["点“不查了”", (page: Page) => button(page, "不查了").click()],
] as const) {
  test(`还不知道开始了没有，${how}：认了可能花两份钱，查结果的按钮才收走，能重新开始，只再交一次`, async ({
    page,
  }) => {
    await mount(page, { tasks: [] });
    await page.evaluate(() => window.fake.hold("tasks.start"));
    await button(page, "开始审阅").click();
    const box = dialog(page);
    const start = box.getByRole("button", { name: "开始审阅" });
    await start.click();
    await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
    await page.evaluate(() => window.fake.disconnect());
    await expect(button(page, "查一下结果")).toBeVisible();
    await quit(page);
    await expect(page.getByText("花两份钱")).toBeVisible();
    await expect(button(page, "查一下结果")).toBeVisible();
    await button(page, "认了，不查了").click();
    await expect(page.getByText("还不知道办成没有")).toHaveCount(0);
    // 留着它，重新开始以后再点，头一次的也会交下去，一本书就开了两个审阅。
    await expect(button(page, "查一下结果")).toHaveCount(0);
    await page.evaluate(() => window.fake.release("tasks.start"));
    if (!(await box.isVisible())) await button(page, "开始审阅").click();
    await start.click();
    await expect(page.getByText("审阅开始了")).toBeVisible();
    expect(await sent(page, "tasks.start")).toHaveLength(2);
  });
}

for (const [width, height] of [
  [1024, 720],
  [1920, 1080],
] as const) {
  test(`${width}×${height} 只用键盘能走通，左右不超出`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await mount(page);
    await button(page, "开始审阅").focus();
    await page.keyboard.press("Enter");
    await expect(dialog(page)).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(
      dialog(page).getByRole("radio", { name: /全书/ }),
    ).toBeFocused();
    await expect(
      dialog(page).getByRole("button", { name: "开始审阅" }),
    ).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await button(page, "覆盖与缺口").focus();
    await page.keyboard.press("Enter");
    const fill = button(page, "补查这一部分").first();
    await fill.focus();
    await expect(fill).toBeInViewport();
    await page.keyboard.press("Enter");
    await expect(dialog(page)).toBeInViewport();
    const { inner, outer } = await page.evaluate(() => ({
      inner: document.documentElement.scrollWidth,
      outer: document.documentElement.clientWidth,
    }));
    expect(inner).toBe(outer);
  });
}

/** 稿件里打两个字，扣住存盘：这时手头的字是没存好的。 */
const typeUnsaved = (page: Page) => async () => {
  await page.evaluate(() => window.fake.hold("manuscript.commit_edit"));
  await page.locator(".ai7-editor:visible p").first().click();
  await page.keyboard.type("新打");
};
const saveNow = (page: Page) =>
  page.evaluate(() => window.fake.release("manuscript.commit_edit"));

test("等手头的字存好时：点两下只交一次，范围和选项锁住", async ({ page }) => {
  await mount(page, { tasks: [] }, typeUnsaved(page));
  await button(page, "开始审阅").click();
  const box = dialog(page);
  const start = box.getByRole("button", { name: "开始审阅" });
  await start.click();
  await expect(box).toContainText("正在存手头的字…");
  await expect(start).toBeDisabled();
  await expect(box.getByRole("radio", { name: /只审改动/ })).toBeDisabled();
  await expect(box.getByLabel("审阅方案")).toBeDisabled();
  await expect(box.getByLabel("用哪个模型")).toBeDisabled();
  await expect(box.getByRole("checkbox", { name: /全部重读/ })).toBeDisabled();
  await start.click({ force: true });
  await saveNow(page);
  await expect(box).toBeHidden();
  await page.waitForTimeout(300);
  expect(await sent(page, "tasks.start")).toHaveLength(1);
});

for (const [how, quit] of [
  [
    "点“先不开始”",
    (page: Page) =>
      dialog(page).getByRole("button", { name: "先不开始" }).click(),
  ],
  ["按 Esc", (page: Page) => page.keyboard.press("Escape")],
] as const) {
  test(`等手头的字存好时${how}，一次也不交`, async ({ page }) => {
    await mount(page, { tasks: [] }, typeUnsaved(page));
    await button(page, "开始审阅").click();
    await dialog(page).getByRole("button", { name: "开始审阅" }).click();
    await expect(dialog(page)).toContainText("正在存手头的字…");
    await quit(page);
    await expect(dialog(page)).toHaveCount(0);
    await saveNow(page);
    await page.waitForTimeout(500);
    expect(await sent(page, "tasks.start")).toHaveLength(0);
    await expect(page.getByText("审阅开始了")).toHaveCount(0);
    // 不影响下一次。
    await button(page, "开始审阅").click();
    await dialog(page).getByRole("button", { name: "开始审阅" }).click();
    await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  });
}

test("等手头的字存好时又点了另一处缺口：先点的那一处不交", async ({ page }) => {
  await mount(page, {}, typeUnsaved(page));
  await button(page, "覆盖与缺口").click();
  const fill = (region: string) =>
    page
      .getByRole("region", { name: region })
      .getByRole("button", { name: "补查这一部分" })
      .click();
  const box = dialog(page);
  await fill("还有缺口的地方");
  await box.getByRole("button", { name: "开始补查" }).click();
  await expect(box).toContainText("正在存手头的字…");
  await fill("改动以后没查的段落");
  await expect(box).toContainText("只补《三　信》");
  await expect(box).not.toContainText("正在存手头的字…");
  await saveNow(page);
  await page.waitForTimeout(500);
  expect(await sent(page, "tasks.start")).toHaveLength(0);
  await box.getByRole("button", { name: "开始补查" }).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  expect((await sent(page, "tasks.start"))[0]!.params.request.range).toEqual({
    kind: "gaps",
    chapters: ["c3"],
    states: ["changed"],
  });
});

test("双击开始只交一次", async ({ page }) => {
  await mount(page, { tasks: [] });
  await button(page, "开始审阅").click();
  await dialog(page).getByRole("button", { name: "开始审阅" }).dblclick();
  await expect(dialog(page)).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(await sent(page, "tasks.start")).toHaveLength(1);
});

test("页面还没来得及变灰就点了第二下：接着做、改标准也只交一次", async ({
  page,
}) => {
  await mount(page);
  const twice = (name: string) =>
    button(page, name).evaluate((one: HTMLButtonElement) => {
      one.click();
      one.click();
    });
  await twice("接着做");
  await expect.poll(() => sent(page, "tasks.change")).toHaveLength(1);
  // 有了回话，才又点得动；没有以前别的也交不出去。
  await expect(button(page, "接着做")).toBeEnabled();
  await page.getByRole("button", { name: /^审阅标准：/ }).click();
  await twice("存下");
  await expect.poll(() => sent(page, "brief.set_standard")).toHaveLength(1);
  await settle(page);
  expect(await sent(page, "tasks.change")).toHaveLength(1);
  expect(await sent(page, "brief.set_standard")).toHaveLength(1);
});

test("字一直没存好：不开始，说清楚", async ({ page }) => {
  await mount(page, { tasks: [] }, typeUnsaved(page));
  await button(page, "开始审阅").click();
  const start = dialog(page).getByRole("button", { name: "开始审阅" });
  await start.click();
  await expect(dialog(page)).toContainText("还有字没有存好，先没有开始", {
    timeout: 10_000,
  });
  await expect(start).toBeEnabled();
  expect(await sent(page, "tasks.start")).toHaveLength(0);
});

test("同意重发只认看过的那几次，换了范围要重新同意", async ({ page }) => {
  const unknown = preview("sent_before_and_unknown").unknown;
  await mount(page, { tasks: [] }, () =>
    page.evaluate(
      ({ unknown, data }) => {
        window.fake.on("tasks.preview", ({ request }) => ({
          ...data,
          unknown:
            request.kind === "review" && request.range.kind === "gaps"
              ? unknown.slice(0, 1)
              : unknown,
          review: { ...data.review!, gaps: 2 },
        }));
      },
      { unknown, data: preview("review_again") },
    ),
  );
  await button(page, "开始审阅").click();
  const box = dialog(page);
  const agree = box.getByRole("checkbox", { name: /同意重发/ });
  await box.getByRole("radio", { name: /补查缺口/ }).check();
  await expect(box).toContainText("有 1 次以前发出去的");
  await agree.check();
  await box.getByRole("radio", { name: /全书/ }).check();
  await expect(box).toContainText("有 15 次以前发出去的");
  await expect(agree).not.toBeChecked();
  const start = box.getByRole("button", { name: "开始审阅" });
  await expect(start).toBeDisabled();
  await box.getByRole("radio", { name: /补查缺口/ }).check();
  await expect(box).toContainText("有 1 次以前发出去的");
  await agree.check();
  await box.getByRole("button", { name: "开始补查" }).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  expect((await sent(page, "tasks.start"))[0]!.params.resend).toEqual([
    unknown[0]!.attempt,
  ]);
});

test("有读不出来的章：页头和覆盖页都说没算在里面", async ({ page }) => {
  await mount(page, { tasks: [DONE_TASK] }, () =>
    page.evaluate(
      (items) => {
        window.fake.on("coverage.chapters", () => ({
          items,
          unreadable: ["c3"],
          next: null,
        }));
      },
      CHAPTERS.slice(0, 2),
    ),
  );
  const region = page.getByRole("region", { name: "审阅进度" });
  await expect(region).toContainText("有 1 章读不出来，没有算在里面");
  await button(page, "覆盖与缺口").click();
  await expect(chapterList(page).locator("h3")).toHaveText(
    "读得出来的 1 章里已审 1 章（有 1 章读不出来）",
  );
});

test("各章没有读全：不报“几章里审了几章”", async ({ page }) => {
  await mount(page, { tasks: [DONE_TASK] }, () =>
    page.evaluate(
      (items) => {
        window.fake.on("coverage.chapters", ({ after }) => {
          if (after)
            throw window.failure({
              code: "TIMED_OUT",
              reason: { kind: "nothing_written", limit_ms: 30000 },
            });
          return { items, unreadable: [], next: "2" as never };
        });
      },
      CHAPTERS.slice(0, 2),
    ),
  );
  await expect(headTitle(page)).toContainText("各章没有读全");
  await expect(headTitle(page)).not.toContainText("/");
  await button(page, "覆盖与缺口").click();
  await expect(chapterList(page).locator("h3")).toContainText("各章没有读全");
  await expect(chapterList(page).locator("h3")).not.toContainText("/");
});

test("各章还在读：不写 0 / 0，也不说篇名读不到", async ({ page }) => {
  await mount(page, {}, () =>
    page.evaluate(() => window.fake.hold("coverage.chapters")),
  );
  await expect(headTitle(page)).toHaveText("各章还在读 · 停下了");
  await button(page, "覆盖与缺口").click();
  await expect(chapterList(page).locator("h3")).toHaveText("各章还在读");
  await expect(page.locator(".ai7-review")).not.toContainText("读不到标题");
  await page.evaluate(() => window.fake.release("coverage.chapters"));
  await expect(headTitle(page)).toHaveText("已审 1 / 3 章 · 停在《二　渡口》");
});

const ONLY_CHANGED = [GAPS[1]!];

for (const [name, book] of [
  ["读不到", "fails"],
  ["还在读", "held"],
  ["写着 0 段", "zero"],
] as const) {
  test(`改动以后没查的总数${name}：条目照样列，不说没有缺口`, async ({
    page,
  }) => {
    await mount(page, {}, () =>
      page.evaluate(
        ({ book, gaps, coverage }) => {
          window.fake.on("coverage.gaps", () => ({
            items: gaps,
            unreadable: [],
            next: null,
          }));
          window.fake.on("coverage.book", () => {
            if (book === "fails") {
              throw window.failure({
                code: "TIMED_OUT",
                reason: { kind: "nothing_written", limit_ms: 30000 },
              });
            }
            return { ...coverage, changed: 0 };
          });
          if (book === "held") window.fake.hold("coverage.book");
        },
        { book, gaps: ONLY_CHANGED, coverage: COVERAGE_BOOK },
      ),
    );
    await button(page, "覆盖与缺口").click();
    const changed = page.getByRole("region", { name: "改动以后没查的段落" });
    await expect(changed.getByRole("listitem")).toHaveCount(1);
    await expect(changed.locator("h3")).toHaveText("改动以后没查的段落");
    const rest = page.getByRole("region", { name: "还有缺口的地方" });
    if (book === "zero") await expect(rest).toContainText("没有别的缺口");
    else await expect(rest).not.toContainText("没有别的缺口");
  });
}

test("缺口有读不出来的，不说没有别的缺口", async ({ page }) => {
  await mount(page, {}, () =>
    page.evaluate(() => {
      window.fake.on("coverage.gaps", () => ({
        items: [],
        unreadable: ["g1"],
        next: null,
      }));
    }),
  );
  await button(page, "覆盖与缺口").click();
  await expect(page.getByText("有 1 处缺口读不出来")).toBeVisible();
  await expect(page.getByText("没有别的缺口")).toHaveCount(0);
});

const COVERAGE_STATES: [
  CoverageState,
  "已查" | "有缺口" | "还没查" | "不用查",
  string,
][] = [
  ["checked", "已查", "已查"],
  ["updated", "已查", "按改动查过"],
  ["minor_kept", "已查", "只有小改，沿用以前的结果"],
  // 原来断言写“已查”：没有查过的写成查过，编辑会当成审完了（T-421 复核）。
  ["skipped", "不用查", "不用查"],
  ["unchecked", "还没查", "还没查"],
  ["changed", "有缺口", "改动以后没查"],
  ["low", "有缺口", "把握不大，没有复核"],
  ["kept_unchecked", "有缺口", "沿用旧稿的结论，没有复核"],
  ["refused", "有缺口", "服务商没有接受"],
  ["unknown", "有缺口", "不知道结果"],
  ["unplaced", "有缺口", "对不上稿件里的位置"],
  ["not_read_whole", "有缺口", "没有读全"],
  ["to_recheck", "有缺口", "要补查"],
];

test("每种覆盖状态：算不算审完，覆盖行写全", async ({ page }) => {
  const chapters = COVERAGE_STATES.map(([state], nth) =>
    chapter(`s${nth}`, `章${state}`, state),
  );
  const coverage: Coverage = {
    ...COVERAGE_BOOK,
    stages: [
      {
        stage: "read",
        unit: "paragraph",
        counts: COVERAGE_STATES.map(([state], nth) => ({
          state,
          count: nth + 1,
        })),
      },
    ],
  };
  await mount(page, { tasks: [] }, () =>
    page.evaluate(
      ({ chapters, coverage }) => {
        window.fake.on("coverage.chapters", () => ({
          items: chapters,
          unreadable: [],
          next: null,
        }));
        window.fake.on("coverage.book", () => coverage);
      },
      { chapters, coverage },
    ),
  );
  const region = page.getByRole("region", { name: "审阅进度" });
  await expect(region).toContainText("已审 3 / 12 章，另有 1 章不用查。");
  for (const [nth, [state, word]] of COVERAGE_STATES.entries()) {
    await expect(
      region.getByRole("listitem", {
        name: `${nth + 1}　章${state} · ${word}`,
        exact: true,
      }),
    ).toBeVisible();
  }
  await button(page, "覆盖与缺口").click();
  await expect(chapterList(page).locator("h3")).toHaveText(
    "各章：已审 3 / 12 章，另有 1 章不用查",
  );
  for (const [nth, [, word, says]] of COVERAGE_STATES.entries()) {
    await expect(
      chapterList(page).getByRole("listitem").nth(nth).locator(".ai7-pill"),
    ).toHaveText(word === "有缺口" ? says : word);
    await expect(
      page.getByRole("region", { name: "查到了哪里" }),
    ).toContainText(`${says} ${nth + 1} 段`);
  }
});

test("查了一半的章、有一个阶段没查完的章，都不算审完，缺的是哪几种写全", async ({
  page,
}) => {
  await mount(page, {
    tasks: [DONE_TASK],
    chapters: [
      chapter("c1", "一　桂花", {
        close_check: { checked: 30 },
        read: { checked: 30 },
      }),
      chapter("c2", "二　渡口", {
        close_check: { checked: 12, unchecked: 18 },
      }),
      chapter("c3", "三　信", {
        close_check: { checked: 30 },
        read: { checked: 20, changed: 6, low: 4 },
      }),
    ],
    coverage: {
      ...COVERAGE_BOOK,
      stages: stages({
        close_check: { checked: 72, unchecked: 18 },
        read: { checked: 50, changed: 6, low: 4 },
      }),
    },
  });
  await expect(headTitle(page)).toHaveText("已审 1 / 3 章 · 做完了");
  // 进度条上看得见的是颜色，字要指上去才有，两样都要对。
  for (const [name, color] of [
    ["1　一　桂花 · 已查", "done"],
    ["2　二　渡口 · 有缺口", "gap"],
    ["3　三　信 · 有缺口", "gap"],
  ] as const) {
    await expect(
      head(page).getByRole("listitem", { name, exact: true }),
    ).toHaveAttribute("data-state", color);
  }

  await button(page, "覆盖与缺口").click();
  await expect(chapterList(page).locator("h3")).toHaveText(
    "各章：已审 1 / 3 章",
  );
  await expect(chapterList(page).locator(".ai7-pill")).toHaveText([
    "已查",
    "还没查",
    "改动以后没查、把握不大，没有复核",
  ]);
  // 每个阶段各写各的，哪个阶段缺都看得见。
  const whole = page.getByRole("region", { name: "查到了哪里" });
  await expect(whole.locator("dt")).toHaveText(["分段细查", "通读段落"]);
  await expect(whole.locator("dd")).toHaveText([
    "已查 72 段 · 还没查 18 段",
    "已查 50 段 · 改动以后没查 6 段 · 把握不大，没有复核 4 段",
  ]);
});

test("一章里别的都查过，只要有一处没查到，不管哪种、在哪个阶段、排第几，都算有缺口", async ({
  page,
}) => {
  const gaps = COVERAGE_STATES.filter(
    ([, word]) => word !== "已查" && word !== "不用查",
  );
  const places = (state: CoverageState) => [
    { read: { checked: 20, [state]: 10 } },
    { read: { [state]: 10, checked: 20 } },
    { close_check: { checked: 30 }, read: { [state]: 30 } },
    { close_check: { [state]: 30 }, read: { checked: 30 } },
    {
      close_check: { checked: 20, [state]: 10 },
      read: { checked: 20, [state]: 10 },
    },
  ];
  // 几种都算查过的混在一章里，还是审完了。
  const done = {
    close_check: { checked: 10, updated: 8, minor_kept: 7, skipped: 5 },
    read: { updated: 30 },
  };
  const all = [done, ...gaps.flatMap(([state]) => places(state))];
  await mount(page, {
    tasks: [DONE_TASK],
    chapters: all.map((one, nth) => chapter(`s${nth}`, `章${nth}`, one)),
  });
  await expect(headTitle(page)).toHaveText(
    `已审 1 / ${all.length} 章 · 做完了`,
  );
  await button(page, "覆盖与缺口").click();
  await expect(chapterList(page).locator(".ai7-pill")).toHaveText([
    "已查",
    ...gaps.flatMap(([state, , says]) => places(state).map(() => says)),
  ]);
});

/** 头一条发现换成这样，它的批注也换成这样，再到审阅页。 */
const oneFinding = (
  page: Page,
  over: Partial<Finding>,
  mark: Partial<Mark> = {},
) =>
  mount(page, {}, () =>
    page.evaluate(
      ({ items, mark }) => {
        window.fake.on("findings.page", () => ({
          items,
          unreadable: [],
          next: null,
        }));
        window.fake.on("marks.page", () => ({
          items: [mark],
          unreadable: [],
          next: null,
        }));
        window.fake.on("marks.change", () => {});
      },
      {
        items: [
          finding("f1", { views: ["with_author"], ...landed("m1"), ...over }),
        ],
        mark: { ...MARK, ...mark },
      },
    ),
  );

const SUGGESTION: Partial<Mark> = {
  kind: "suggestion",
  replacement: "桂花开了大半",
};
const decided = async (page: Page) => {
  await expect.poll(() => sent(page, "marks.change")).toHaveLength(1);
  return (await sent(page, "marks.change"))[0]!.params.changes[0];
};

for (const [name, over, mark, press, state] of [
  ["批注不处理", {}, {}, "不处理", "rejected"],
  ["修改建议拒绝", { fix: "大半" }, SUGGESTION, "拒绝", "rejected"],
  ["修改建议接受", { fix: "大半" }, SUGGESTION, "接受", "accepted"],
  [
    "拒绝过的重新打开",
    { mark_state: "rejected" },
    { state: "rejected" },
    "重新打开",
    "open",
  ],
] as const) {
  test(`处置：${name}`, async ({ page }) => {
    await oneFinding(page, over, mark);
    await button(page, press).click();
    expect(await decided(page)).toMatchObject({
      kind: "decide",
      mark: "m1",
      state,
    });
  });
}

test("要处置的批注排在那一段的第三页：接着往下找，找到了再交", async ({
  page,
}) => {
  await oneFinding(page, {});
  await page.evaluate((mark) => {
    window.fake.on("marks.page", ({ after }) => ({
      items: [
        { ...mark, id: (after === "3" ? "m1" : `other${after}`) as never },
      ],
      unreadable: [],
      next: after === "3" ? null : after ? "3" : "2",
    }));
  }, MARK);
  await button(page, "不处理").click();
  expect(await decided(page)).toMatchObject({ mark: "m1", state: "rejected" });
});

test("认不准位置的修改建议不能接受", async ({ page }) => {
  await oneFinding(page, { fix: "大半" }, { ...SUGGESTION, placed: false });
  await button(page, "接受").click();
  await expect(page.getByText("现在不能直接接受")).toBeVisible();
  expect(await sent(page, "marks.change")).toHaveLength(0);
});

test("选了另一个方案就用它；设为本书默认交的是它", async ({ page }) => {
  // 样例里只有一个方案，再拼一个本社的。
  const schemes = sample<Schemes>("review.schemes", "house");
  const other = {
    ...schemes.schemes[0]!,
    id: "other-scheme" as never,
    name: "旧籍整理",
    built_in: false,
  };
  schemes.schemes.push(other);
  await mount(page, { tasks: [] }, () =>
    page.evaluate((schemes) => {
      window.fake.on("review.schemes", () => schemes);
      window.fake.on("review.choose_scheme", () => {});
    }, schemes),
  );
  await button(page, "开始审阅").click();
  const box = dialog(page);
  await box.getByRole("combobox", { name: /^审阅方案/ }).selectOption(other.id);
  await box.getByRole("button", { name: "设为本书默认" }).click();
  await expect.poll(() => sent(page, "review.choose_scheme")).toHaveLength(1);
  expect((await sent(page, "review.choose_scheme"))[0]!.params.choice).toEqual({
    for: "book",
    book: BOOK,
    scheme: other.id,
  });
  await box.getByRole("button", { name: "开始审阅" }).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  expect((await sent(page, "tasks.start"))[0]!.params.request.scheme).toBe(
    other.id,
  );
});

test("勾了全部重读就交全部重读", async ({ page }) => {
  await mount(page, { tasks: [] });
  await button(page, "开始审阅").click();
  await dialog(page)
    .getByRole("checkbox", { name: /全部重读/ })
    .check();
  await dialog(page).getByRole("button", { name: "开始审阅" }).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  expect((await sent(page, "tasks.start"))[0]!.params.request.reread).toBe(
    "everything",
  );
});

test("没有缺口就开不了补查", async ({ page }) => {
  await mount(page, {}, () =>
    page.evaluate((data) => {
      window.fake.on("tasks.preview", () => ({
        ...data,
        review: { ...data.review!, gaps: 0 },
      }));
    }, preview("review_again")),
  );
  await button(page, "覆盖与缺口").click();
  await button(page, "补查没查到的").click();
  await expect(dialog(page)).toContainText("没有要补的缺口");
  await expect(
    dialog(page).getByRole("button", { name: "开始补查" }),
  ).toBeDisabled();
});

const PLAN = { plan: "p1", state: "scheduled", continue_at: 1766628060 };

for (const [press, kind] of [
  ["现在就继续", "continue_now"],
  ["不自动继续", "cancel_plan"],
  ["恢复自动继续", "restore_plan"],
] as const) {
  test(`等额度的任务：“${press}”交对的那一种`, async ({ page }) => {
    const waiting: TaskSummary = {
      ...task,
      actions: [kind],
      plan: {
        ...sample<TaskDetail>("tasks.one", "waiting_for_quota").summary.plan!,
        ...(PLAN as object),
      },
    };
    await mount(page, { tasks: [waiting] });
    await button(page, press).click();
    await expect.poll(() => sent(page, "tasks.change")).toHaveLength(1);
    expect((await sent(page, "tasks.change"))[0]!.params.change).toEqual({
      kind,
      plan: "p1",
    });
  });
}

test("取消任务先问一声，确认了才交", async ({ page }) => {
  await mount(page);
  await button(page, "取消任务").click();
  // 点确定以前就看得见：已经发出去的取消不掉（FR-TSK-006）。
  await expect(page.getByRole("group", { name: "确认取消" })).toContainText(
    "正在发的请求可能照样计费",
  );
  await button(page, "不取消").click();
  await button(page, "取消任务").click();
  expect(await sent(page, "tasks.change")).toHaveLength(0);
  await button(page, "确定取消任务").click();
  await expect.poll(() => sent(page, "tasks.change")).toHaveLength(1);
  expect((await sent(page, "tasks.change"))[0]!.params.change).toEqual({
    kind: "cancel",
  });
});

test("超过 200 条的能一直看到底", async ({ page }) => {
  const many = Array.from({ length: 450 }, (_, nth) =>
    finding(`m${nth}`, { views: ["with_author"], seen: null }),
  );
  // 服务一页最多给 200 条，这么多条本来就要分几页。
  await mount(page, {
    findings: many,
    trouble: { paged: ["findings.page"] },
  });
  const rows = page.locator(".ai7-finding");
  await expect(rows).toHaveCount(200);
  await button(page, "再看 200 条（还有 250 条没摆出来）").click();
  await button(page, "再看 50 条（还有 50 条没摆出来）").click();
  await expect(rows).toHaveCount(450);
  await expect(page.getByRole("button", { name: /^再看/ })).toHaveCount(0);
});

/** 这个清单分两页；第二页先读不成。`window.afterPages` 记第二页被问过几次。 */
const brokenSecondPage = (
  page: Page,
  op: "findings.page" | "coverage.chapters" | "coverage.gaps" | "tasks.orders",
  items: readonly unknown[],
) =>
  page.evaluate(
    ({ op, items }) => {
      const w = window as unknown as { afterPages: number; broken: boolean };
      w.afterPages = 0;
      w.broken = true;
      window.fake.on(op, ({ after }) => {
        if (after) {
          w.afterPages += 1;
          if (w.broken) {
            throw window.failure({
              code: "TIMED_OUT",
              reason: { kind: "nothing_written", limit_ms: 30000 },
            });
          }
        }
        return {
          items: (after ? items.slice(1) : items.slice(0, 1)) as never,
          unreadable: [],
          next: after ? null : ("2" as never),
        };
      });
    },
    { op, items },
  );

const heal = (page: Page) =>
  page.evaluate(() => {
    (window as unknown as { broken: boolean }).broken = false;
  });
const afterPages = (page: Page) =>
  page.evaluate(() => (window as unknown as { afterPages: number }).afterPages);

/** 点“再试一次”：第二页再问一次；还不成就还能再点；成了报错收走。 */
async function retryUntilRead(page: Page, says: string) {
  const failed = page.locator(".ai7-failed").filter({ hasText: says });
  await expect(failed).toBeVisible();
  expect(await afterPages(page)).toBe(1);
  await failed.getByRole("button", { name: "再试一次" }).click();
  await expect.poll(() => afterPages(page)).toBe(2);
  await expect(failed).toBeVisible();
  await heal(page);
  await failed.getByRole("button", { name: "再试一次" }).click();
  await expect(page.locator(".ai7-failed")).toHaveCount(0);
  expect(await afterPages(page)).toBe(3);
}

test("批注后面一页没读成：再试一次接着读全", async ({ page }) => {
  await mount(page, {}, () =>
    brokenSecondPage(page, "findings.page", FINDINGS),
  );
  await button(page, "逐章要改的2").click();
  await expect(page.locator(".ai7-finding")).toHaveCount(1);
  await retryUntilRead(page, "批注没有读全");
  await page.getByRole("button", { name: /这一句 2 条/ }).click();
  await expect(page.locator(".ai7-finding")).toHaveCount(3);
});

test("各章后面一页没读成：再试一次接着读全", async ({ page }) => {
  await mount(page, { tasks: [DONE_TASK] }, () =>
    brokenSecondPage(page, "coverage.chapters", CHAPTERS),
  );
  await retryUntilRead(page, "各章没有读全");
  await expect(headTitle(page)).toHaveText("已审 1 / 3 章 · 做完了");
});

test("缺口后面一页没读成：再试一次接着读全", async ({ page }) => {
  await mount(page, {}, () => brokenSecondPage(page, "coverage.gaps", GAPS));
  await button(page, "覆盖与缺口").click();
  const rest = page.getByRole("region", { name: "还有缺口的地方" });
  await retryUntilRead(page, "缺口没有读全");
  await expect(rest.getByRole("listitem")).toHaveCount(2);
});

test("停在哪一章后面一页没读成：再试一次接着读全", async ({ page }) => {
  await mount(page, {}, () =>
    brokenSecondPage(page, "tasks.orders", [
      order("check-1", "c1", "done"),
      order("check-2", "c2", "interrupted"),
    ]),
  );
  await retryUntilRead(page, "停在哪一章没有读全");
  await expect(headTitle(page)).toHaveText("已审 1 / 3 章 · 停在《二　渡口》");
});

for (const [name, op, says, tab] of [
  ["批注", "findings.page", "批注没有读出来", "批注总览"],
  ["缺口", "coverage.gaps", "缺口没有读出来", "覆盖与缺口"],
] as const) {
  test(`${name}头一页就读不出来：说清楚，再试一次能读到`, async ({ page }) => {
    await mount(page, {}, () =>
      page.evaluate((op) => {
        window.fake.on(op, () => {
          throw window.failure({
            code: "TIMED_OUT",
            reason: { kind: "nothing_written", limit_ms: 30000 },
          });
        });
      }, op),
    );
    await button(page, tab).click();
    const failed = page.locator(".ai7-failed").filter({ hasText: says });
    await expect(failed).toBeVisible();
    await expect(page.getByText("这一类没有了")).toHaveCount(0);
    await expect(page.getByText("没有别的缺口")).toHaveCount(0);
    await page.evaluate((op) => {
      window.fake.on(op, () => ({ items: [], unreadable: [], next: null }));
    }, op);
    await failed.getByRole("button", { name: "再试一次" }).click();
    await expect(page.locator(".ai7-failed")).toHaveCount(0);
  });
}

for (const [where, press] of [
  [
    "开始审阅",
    async (page: Page) => {
      await button(page, "开始审阅").click();
      await dialog(page).getByRole("button", { name: "开始审阅" }).click();
    },
  ],
  [
    "框里续审",
    async (page: Page) => {
      await button(page, "开始审阅").click();
      await dialog(page).getByRole("radio", { name: /续审/ }).check();
      await dialog(page).getByRole("button", { name: "接着做" }).click();
    },
  ],
] as const) {
  test(`${where}被服务拒绝：框还在，说清原因，不说办成了`, async ({ page }) => {
    await mount(page);
    await page.evaluate(() => {
      for (const name of ["tasks.start", "tasks.change"] as const) {
        window.fake.on(name, () => {
          throw window.fake.refusal("TASK_REFUSED", "tool_missing");
        });
      }
    });
    await press(page);
    const refused = FAILURES.find(
      (one) =>
        one.code === "TASK_REFUSED" && one.reason.kind === "tool_missing",
    ) as unknown as ServiceError;
    await expect(page.getByText(errorText(refused).what)).toBeVisible();
    await expect(dialog(page)).toBeVisible();
    await expect(page.getByText("审阅开始了")).toHaveCount(0);
    await expect(page.getByText("接着审了")).toHaveCount(0);
  });
}

test("缺口上的“接着做”交的是接着做那个任务", async ({ page }) => {
  await mount(page, {}, () =>
    page.evaluate(
      (items) => {
        window.fake.on("coverage.gaps", () => ({
          items,
          unreadable: [],
          next: null,
        }));
      },
      [gap({ next: "continue" })],
    ),
  );
  await button(page, "覆盖与缺口").click();
  await page
    .getByRole("region", { name: "还有缺口的地方" })
    .getByRole("button", { name: "接着做" })
    .click();
  await expect.poll(() => sent(page, "tasks.change")).toHaveLength(1);
  expect((await sent(page, "tasks.change"))[0]!.params).toEqual({
    manuscript: MANUSCRIPT,
    task: "t1",
    change: { kind: "continue" },
  });
});

test("大改选“重新通读全书”，交的是重新通读", async ({ page }) => {
  await mount(page, { tasks: [], preview: "review_after_a_big_change" });
  await button(page, "开始审阅").click();
  await dialog(page)
    .getByRole("radio", { name: /重新通读全书/ })
    .check();
  await dialog(page).getByRole("button", { name: "开始审阅" }).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  expect((await sent(page, "tasks.start"))[0]!.params.request.reread).toBe(
    "book",
  );
});

test("页头的补查按钮打开的是补查缺口", async ({ page }) => {
  await mount(page, {
    tasks: [{ ...DONE_TASK, state: "done_with_gaps", actions: ["fill_gaps"] }],
  });
  await button(page, "补查没查到的").click();
  await expect(
    dialog(page).getByRole("radio", { name: /补查缺口/ }),
  ).toBeChecked();
  await dialog(page).getByRole("button", { name: "开始补查" }).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  expect((await sent(page, "tasks.start"))[0]!.params.request.range).toEqual({
    kind: "gaps",
    chapters: [],
    states: [],
  });
});

test("几页里读不出来的条数要报总数", async ({ page }) => {
  await mount(page, {}, () =>
    page.evaluate(() => {
      for (const name of [
        "findings.page",
        "coverage.chapters",
        "coverage.gaps",
      ] as const) {
        window.fake.on(name, ({ after }) => ({
          items: [],
          unreadable: after === "3" ? ["d"] : after ? ["b", "c"] : ["a"],
          next: after === "3" ? null : after ? "3" : "2",
        }));
      }
    }),
  );
  await expect(page.getByText("有 4 条批注读不出来")).toBeVisible();
  await button(page, "覆盖与缺口").click();
  await expect(page.getByText("有 4 处缺口读不出来")).toBeVisible();
  await expect(chapterList(page)).toContainText("有 4 章读不出来");
});

test("后面几页还没读完，不写“这一类没有了”", async ({ page }) => {
  await mount(page, {}, () =>
    page.evaluate((items) => {
      window.fake.on("findings.page", () => {
        // 头一页答过以后扣住，第二页迟迟不到。
        window.fake.hold("findings.page");
        return { items, unreadable: [], next: "2" as never };
      });
    }, FINDINGS.slice(2)),
  );
  await expect(page.getByText("还在往下读…")).toBeVisible();
  await expect(page.getByText("这一类没有了")).toHaveCount(0);
});

test("编辑改过标准以后，显示简报里的，不是任务开工时记下的", async ({
  page,
}) => {
  const brief = sample<BriefNow>("brief.read", "standard_by_editor");
  brief.brief.standard!.book.level = "original";
  await mount(page, {}, () =>
    page.evaluate((brief) => {
      window.fake.on("brief.read", () => brief);
    }, brief),
  );
  await expect(page.getByRole("button", { name: /^审阅标准：/ })).toContainText(
    "原貌保留（你定的）",
  );
});

test("别的稿子的审阅不算在这一稿上", async ({ page }) => {
  await mount(page, {
    tasks: [{ ...task, manuscript: "another-manuscript" as never }],
  });
  await expect(headTitle(page)).toHaveText("还没有审过 · 共 3 章");
  await expect(button(page, "接着做")).toHaveCount(0);
});

test("条目上写明改成什么、把握不大、未核实", async ({ page }) => {
  await oneFinding(page, { fix: "大半", low: true, basis: null }, SUGGESTION);
  const row = page.locator(".ai7-finding");
  await expect(row).toContainText("建议改为“大半”");
  await expect(row).toContainText("把握不大");
  await expect(row).toContainText("未核实");
});

test("确认框写明缺的能力和没配的模型", async ({ page }) => {
  const missing = { ...preview("no_model"), missing: ["tool_loop" as const] };
  await mount(page, { tasks: [] }, () =>
    page.evaluate((missing) => {
      window.fake.on("tasks.preview", () => missing);
    }, missing),
  );
  await button(page, "开始审阅").click();
  const box = dialog(page);
  await expect(box.getByText("还没有配模型")).toHaveCount(3);
  await expect(box).toContainText(
    gapWords({ kind: "tool_missing", need: "tool_loop" }).what,
  );
  await expect(
    box.getByRole("button", { name: "去设置里配模型" }),
  ).toBeVisible();
});

/** `tasks.page` 里这几组先读不成；`heal` 以后照常答。 */
const brokenGroups = (
  page: Page,
  groups: TaskSummary["group"][],
  tasks: TaskSummary[],
) =>
  page.evaluate(
    ({ groups, tasks }) => {
      const w = window as unknown as { broken: boolean };
      w.broken = true;
      window.fake.on("tasks.page", ({ group }) => {
        if (w.broken && groups.includes(group)) {
          throw window.failure({
            code: "TIMED_OUT",
            reason: { kind: "nothing_written", limit_ms: 30000 },
          });
        }
        return {
          items: tasks.filter((one) => one.group === group),
          unreadable: [],
          next: null,
        };
      });
    },
    { groups, tasks },
  );

const reviewsFailed = (page: Page) =>
  page.locator(".ai7-failed").filter({ hasText: "这本书的审阅任务没有" });

/** 框里选“续审”时，不能断定没有停下的。 */
async function resumeUnsure(page: Page) {
  await button(page, "开始审阅").click();
  await dialog(page).getByRole("radio", { name: /续审/ }).check();
  await expect(dialog(page)).toContainText("审阅任务还没读全");
  await expect(dialog(page)).not.toContainText("没有停下的审阅可以接着做");
  await dialog(page).getByRole("button", { name: "先不开始" }).click();
}

for (const [name, groups] of [
  ["停下的那一组", ["needs_editor"]],
  ["三组都", ["running", "needs_editor", "finished"]],
] as const) {
  test(`${name}读不成：不说做完了，说清楚，再试一次能读到`, async ({
    page,
  }) => {
    await mount(page, {}, () =>
      brokenGroups(page, [...groups], [EARLIER, task]),
    );
    await expect(reviewsFailed(page)).toBeVisible();
    await expect(headTitle(page)).toHaveText("审到哪里了还没读全");
    const head = page.getByRole("region", { name: "审阅进度" });
    await expect(head).not.toContainText("做完了");
    await expect(head).not.toContainText("还没有审过");
    await resumeUnsure(page);
    await heal(page);
    await reviewsFailed(page).getByRole("button", { name: "再试一次" }).click();
    await expect(headTitle(page)).toHaveText(
      "已审 1 / 3 章 · 停在《二　渡口》",
    );
    await expect(page.locator(".ai7-failed")).toHaveCount(0);
  });
}

test("读到过、后来核对没读成：不接着说做完了，说清楚，能重试", async ({
  page,
}) => {
  await mount(page, { tasks: [EARLIER] });
  await expect(headTitle(page)).toHaveText("已审 1 / 3 章 · 做完了");
  await brokenGroups(page, ["needs_editor"], [EARLIER, task]);
  await page.evaluate(() => window.fake.change("tasks", "first"));
  await expect(reviewsFailed(page)).toBeVisible();
  await expect(headTitle(page)).toHaveText("审到哪里了还没读全");
  await heal(page);
  await reviewsFailed(page).getByRole("button", { name: "再试一次" }).click();
  await expect(headTitle(page)).toHaveText("已审 1 / 3 章 · 停在《二　渡口》");
  await expect(page.locator(".ai7-failed")).toHaveCount(0);
});

test("停下的那一组还在读：先不拿早先做完的顶上", async ({ page }) => {
  await mount(page, {}, () =>
    page.evaluate((earlier) => {
      window.fake.on("tasks.page", ({ group }) => {
        // 正在做、需要处理两组答过，做完的那组还没到时扣住后面的。
        if (group === "running") window.fake.hold("tasks.page");
        return {
          items: group === "finished" ? [earlier] : [],
          unreadable: [],
          next: null,
        };
      });
    }, EARLIER),
  );
  await expect(headTitle(page)).toHaveText("正在看审到哪里了…");
  await resumeUnsure(page);
  await page.evaluate(() => window.fake.release("tasks.page"));
  await expect(headTitle(page)).toHaveText("已审 1 / 3 章 · 做完了");
});

test("任务还在读：不说还没有审过，读到了才说", async ({ page }) => {
  await mount(page, { tasks: [] }, () =>
    page.evaluate(() => window.fake.hold("tasks.page")),
  );
  await expect(headTitle(page)).toHaveText("正在看审到哪里了…");
  await expect(page.locator(".ai7-review")).not.toContainText("还没有审过");
  await resumeUnsure(page);
  await page.evaluate(() => window.fake.release("tasks.page"));
  await expect(headTitle(page)).toHaveText("还没有审过 · 共 3 章");
});

test("早先做完的和现在停下的都在：页头说停下的那一次", async ({ page }) => {
  await mount(page, { tasks: [EARLIER, task] });
  await expect(headTitle(page)).toHaveText("已审 1 / 3 章 · 停在《二　渡口》");
  await button(page, "接着做").click();
  await expect.poll(() => sent(page, "tasks.change")).toHaveLength(1);
  expect((await sent(page, "tasks.change"))[0]!.params.task).toBe("t1");
});

test("批注、缺口变了：几页都换成新的，旧的一条不留", async ({ page }) => {
  // 只换了头一页的话，旧的后几页接在新的后面，页面还当成读全了。
  await mount(page, { trouble: { paged: ["findings.page", "coverage.gaps"] } });
  await expect(page.getByText("理由f1")).toBeVisible();
  await button(page, "覆盖与缺口").click();
  const gaps = page.locator(".ai7-gap .ai7-pill");
  await expect(gaps).toHaveText([
    "改动以后没查",
    "还没查",
    "把握不大，没有复核",
  ]);
  await page.evaluate(
    (now) => {
      Object.assign(window.served, now);
      window.fake.change("findings", "first");
    },
    {
      findings: ["f7", "f8", "f9"].map((id) =>
        finding(id, { views: ["with_author"], seen: null }),
      ),
      gaps: [
        gap({ state: "refused" }),
        gap({ state: "unknown" }),
        gap({ state: "to_recheck" }),
      ],
    },
  );
  await expect(gaps).toHaveText(["服务商没有接受", "不知道结果", "要补查"]);
  await button(page, "批注总览").click();
  await expect(page.locator(".ai7-finding")).toHaveText([
    /理由f7/,
    /理由f8/,
    /理由f9/,
  ]);
});

test("只改档位存下：编辑定过的可以保留、从严和别的部分原样交回", async ({
  page,
}) => {
  const brief = sample<BriefNow>("brief.read", "standard_by_editor");
  const standard = brief.brief.standard!;
  standard.book = {
    ...standard.book,
    level: "light",
    allowed: ["旧译名"],
    strict: ["人名前后一致"],
  };
  await mount(page, {}, () =>
    page.evaluate((brief) => {
      window.fake.on("brief.read", () => brief);
    }, brief),
  );
  await page.getByRole("button", { name: /^审阅标准：/ }).click();
  const form = page.getByRole("form", { name: "改审阅标准" });
  await form.getByRole("combobox").selectOption("contemporary");
  await form.getByRole("button", { name: "存下" }).click();
  await expect.poll(() => sent(page, "brief.set_standard")).toHaveLength(1);
  expect((await sent(page, "brief.set_standard"))[0]!.params.standard).toEqual({
    parts: standard.parts,
    book: { ...standard.book, level: "contemporary", set_by: "editor" },
  });
});

test("没有章号的说清是哪里的：第一章以前、各卷之间、全书、没能定位的，不混成一样", async ({
  page,
}) => {
  await mount(page, {
    findings: [
      finding("a", {
        views: ["with_author"],
        chapter: null,
        ...landed("m1"),
      }),
      finding("b", { views: ["with_author"], chapter: null, seen: null }),
    ],
    gaps: [
      gap({ chapter: null, stage: "cross_check" }),
      gap({ chapter: null, stage: "reconcile", spans: [] }),
      gap({
        chapter: null,
        state: "unplaced",
        spans: [],
        finding: "b" as never,
      }),
      gap({ chapter: null }),
    ],
  });
  for (const name of ["第一章以前", "没能定位的"]) {
    await expect(
      page.getByRole("region", { name, exact: true }).locator(".ai7-finding"),
    ).toHaveCount(1);
  }
  await button(page, "覆盖与缺口").click();
  await expect(
    page.getByRole("region", { name: "还有缺口的地方" }).locator("strong"),
  ).toHaveText(["各卷之间", "全书", "没能定位的", "第一章以前"]);
});

test("跳回去的那一句已经改了：说一声，不把现在的字选中当成是它", async ({
  page,
}) => {
  await mount(page, {
    findings: [
      finding("f1", {
        views: ["with_author"],
        ...landed("m1"),
        seen: { at: at("first-p0", 4, 10), quote: "桂花谢了一半" },
      }),
    ],
  });
  await page.getByRole("button", { name: "桂花谢了一半" }).click();
  await expect(page.getByText("原来的那几个字已经改过了")).toBeVisible();
  expect(await page.evaluate(() => getSelection()?.toString())).toBe("");
});

test("说不准办成没有，上面的提示收走了：页里照样能查，查了只看", async ({
  page,
}) => {
  await mount(page, { tasks: [] });
  await button(page, "开始审阅").click();
  await page.evaluate(() => window.fake.hold("tasks.start"));
  await dialog(page).getByRole("button", { name: "开始审阅" }).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  await page.evaluate(() => {
    window.fake.disconnect();
    window.fake.release("tasks.start");
  });
  await expect(button(page, "查一下结果")).toBeVisible();
  await button(page, "知道了").click();
  await expect(page.getByText("上面的提示")).toHaveCount(0);
  await button(page, "查一下").click();
  await expect(page.getByText("审阅开始了")).toBeVisible();
  await expect(button(page, "查一下")).toHaveCount(0);
  expect(await sent(page, "tasks.start")).toHaveLength(1);
});

for (const [how, known, settleIt] of [
  ["点了“知道了”，再查一下", true, "查一下"],
  ["点了“知道了”，说不查了", true, "不查了"],
  ["上面的提示还摆着，在这里查一下", false, "查一下"],
  ["上面的提示还摆着，在这里说不查了", false, "不查了"],
] as const) {
  test(`改标准断开，${how}，又改成另一个值存成了：旧提示不在，别的任务的还在`, async ({
    page,
  }) => {
    await mount(page, { tasks: [] });
    // 别的任务也有一件说不准的。
    await page.evaluate(() => {
      window.app.fail(
        window.failure(
          { code: "OUTCOME_UNKNOWN", reason: { kind: "no_receipt" } },
          { next: "check_result", retryable: true },
        ),
        { check_result: () => {} },
        "别的任务还不知道重发了没有。",
      );
      window.fake.on("brief.set_standard", ({ standard }) => {
        window.served.brief.brief.standard = standard;
      });
      window.fake.touches("brief.set_standard", () => [["rules", "first"]]);
      window.fake.hold("brief.set_standard");
    });
    await page.getByRole("button", { name: /^审阅标准/ }).click();
    const form = page.getByRole("form", { name: "改审阅标准" });
    await form.getByRole("combobox").selectOption("contemporary");
    await form.getByRole("button", { name: "存下" }).click();
    await expect.poll(() => sent(page, "brief.set_standard")).toHaveLength(1);
    await page.evaluate(() => {
      // 没有写下。
      window.fake.on("brief.set_standard", () => {});
      window.fake.disconnect();
      window.fake.release("brief.set_standard");
    });
    const doubt = page.getByText("刚才那一步还不知道办成没有。点");
    await expect(doubt).toBeVisible();
    if (known) {
      await page
        .getByRole("alert")
        .filter({ hasText: "刚才那一步还不知道办成没有。点" })
        .getByRole("button", { name: "知道了" })
        .first()
        .click();
    }
    await button(page, settleIt).click();
    await expect(button(page, "不查了")).toHaveCount(0);
    if (settleIt === "查一下") {
      await expect(page.getByText("审阅标准没有存下")).toBeVisible();
    }
    await page.evaluate(() =>
      window.fake.on("brief.set_standard", ({ standard }) => {
        window.served.brief.brief.standard = standard;
      }),
    );
    await form.getByRole("combobox").selectOption("original");
    await form.getByRole("button", { name: "存下" }).click();
    await expect(form).toHaveCount(0);
    await expect(page.getByText("刚才那一步还不知道办成没有")).toHaveCount(0);
    await expect(page.getByText("别的任务还不知道重发了没有。")).toBeVisible();
    expect(await sent(page, "brief.set_standard")).toHaveLength(2);
  });
}

for (const [why, words] of [
  ["超时", "等的时间太长，这一步停下了。"],
  ["服务又断开", "后台服务断开了。"],
] as const) {
  test(`审阅开始了、回话没送到，查的时候${why}：两处的“查一下”都不说没有做，只开始一次`, async ({
    page,
  }) => {
    await mount(page, { tasks: [] });
    await button(page, "开始审阅").click();
    await page.evaluate(() =>
      window.fake.hold("tasks.start", { answered: true }),
    );
    const start = dialog(page).getByRole("button", { name: "开始审阅" });
    await start.click();
    await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
    await page.evaluate(() => {
      window.fake.disconnect();
      window.fake.release("tasks.start");
    });
    for (const name of ["查一下结果", "查一下", "查一下结果"]) {
      const before = (await sent(page, "tasks.one")).length;
      await page.evaluate(() => window.fake.hold("tasks.one"));
      await button(page, name).click();
      await expect
        .poll(async () => (await sent(page, "tasks.one")).length)
        .toBeGreaterThan(before);
      await page.evaluate((cut) => {
        const { fake } = window;
        if (cut) fake.disconnect();
        else {
          fake.on("tasks.one", () => {
            throw window.failure({
              code: "TIMED_OUT",
              reason: { kind: "nothing_written", limit_ms: 30000 },
            });
          });
        }
        fake.release("tasks.one");
      }, why === "服务又断开");
      await expect(
        page.getByRole("alert").filter({
          hasText: `刚才查过，没有查出来：${words}先别再做一次，过一会儿再查。`,
        }),
      ).toBeVisible();
      for (const wrong of ["没有做", "没有改动", "再试一次"]) {
        await expect(page.getByText(wrong)).toHaveCount(0);
      }
      await expect(button(page, "查一下结果")).toHaveCount(1);
    }
    await expect(start).toBeDisabled();
    expect(await sent(page, "tasks.start")).toHaveLength(1);
  });
}

for (const [what, kind, restored] of [
  ["书找不到", "book", false],
  ["中间恢复过书库", "task", true],
] as const) {
  test(`开始审阅没回话，${what}：不说没有开始，不能再开始一次，能再查`, async ({
    page,
  }) => {
    await mount(page, { tasks: [] });
    await button(page, "开始审阅").click();
    await page.evaluate((kind) => {
      window.fake.hold("tasks.start");
      window.fake.on("tasks.one", () => {
        throw window.failure({ code: "NOT_FOUND", reason: { kind } });
      });
    }, kind);
    const start = dialog(page).getByRole("button", { name: "开始审阅" });
    await start.click();
    await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
    if (restored) await swapping(page, true);
    await page.evaluate(() => {
      window.fake.disconnect();
      window.fake.release("tasks.start");
    });
    await button(page, "查一下结果").click();
    await expect.poll(() => sent(page, "tasks.one")).not.toHaveLength(0);
    await expect(
      page.getByRole("alert").filter({ hasText: "刚才查过，没有查出来：" }),
    ).toBeVisible();
    await settle(page);
    await expect(page.getByText("审阅没有开始")).toHaveCount(0);
    await button(page, "查一下").click();
    await settle(page);
    // 同一件事只摆一句，两处点的“查一下”说的一样，都还能再查。
    await expect(button(page, "查一下结果")).toHaveCount(1);
    await expect(
      page.getByRole("alert").filter({
        hasText: restored
          ? "没有查出来：中间恢复或者合并过备份，换过书库，现在的书库里没有这一次，它可能已经发出去、花过钱。"
          : "没有查出来：这本书找不到了。先别再做一次，过一会儿再查。",
      }),
    ).toBeVisible();
    await expect(page.getByText("审阅没有开始")).toHaveCount(0);
    await expect(start).toBeDisabled();
    expect(await sent(page, "tasks.start")).toHaveLength(1);
  });
}

test("开始审阅没回话，恢复回来有这个任务、停着：算开始了，说它停下了，不说正在审", async ({
  page,
}) => {
  await mount(page, { tasks: [] });
  await button(page, "开始审阅").click();
  await page.evaluate(() => {
    const { fake } = window;
    fake.hold("tasks.start");
    const one = fake.reply("tasks.one", "running");
    const state = "interrupted" as const;
    fake.on("tasks.one", () => ({
      ...one,
      summary: { ...one.summary, state, plan: null },
    }));
  });
  const box = dialog(page);
  await box.getByRole("button", { name: "开始审阅" }).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  await swapping(page, true);
  await page.evaluate(() => {
    window.fake.disconnect();
    window.fake.release("tasks.start");
  });
  await button(page, "查一下结果").click();
  await expect(
    page.getByRole("alert").filter({
      hasText:
        "刚才叫 AI 审阅这本书，查到它开始过。中间恢复或者合并过备份，它现在是“停下了”，到任务页去看。",
    }),
  ).toBeVisible();
  await expect(page.getByText("审阅开始了")).toHaveCount(0);
  await expect(box).toHaveCount(0);
  await expect(button(page, "查一下结果")).toHaveCount(0);
  expect(await sent(page, "tasks.start")).toHaveLength(1);
});

test("同意过重发、交出去没有查清，认了“不查了”，框还开着：还是那几次也要重新勾", async ({
  page,
}) => {
  await mount(page, { tasks: [], preview: "sent_before_and_unknown" });
  await button(page, "开始审阅").click();
  const box = dialog(page);
  const start = box.getByRole("button", { name: "开始审阅" });
  const agree = box.getByRole("checkbox", { name: /同意重发/ });
  await agree.check();
  await page.evaluate(() => window.fake.hold("tasks.start"));
  await start.click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  await page.evaluate(() => {
    window.fake.disconnect();
    window.fake.release("tasks.start");
  });
  await expect(button(page, "查一下结果")).toBeVisible();
  // 交过一笔，那一勾就用掉了，不等有没有结果。
  await expect(agree).not.toBeChecked();
  await button(page, "不查了").click();
  await button(page, "认了，不查了").click();
  await expect(box).toContainText("15 次以前发出去的，不知道结果");
  await expect(agree).not.toBeChecked();
  await expect(start).toBeDisabled();
  await agree.check();
  await start.click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(2);
});

test("同意过重发、正在换书库没有交出去：勾还留着", async ({ page }) => {
  await mount(page, { tasks: [], preview: "sent_before_and_unknown" });
  await button(page, "开始审阅").click();
  const box = dialog(page);
  const agree = box.getByRole("checkbox", { name: /同意重发/ });
  await agree.check();
  await swapping(page, false);
  await box.getByRole("button", { name: "开始审阅" }).click();
  await expect(box.getByRole("alert")).toContainText("AI 没有开始");
  await expect(agree).toBeChecked();
  expect(await sent(page, "tasks.start")).toEqual([]);
});

test("在审阅页开始、没有查清：到任务页也不能给这本书补查，两页都还能查", async ({
  page,
}) => {
  await mount(page, { tasks: [{ ...task, actions: ["fill_gaps"] }] });
  await page.evaluate(() => {
    window.fake.hold("tasks.start", { answered: true });
    window.fake.on("tasks.one", () => {
      throw window.failure({
        code: "TIMED_OUT",
        reason: { kind: "nothing_written", limit_ms: 30000 },
      });
    });
  });
  await button(page, "开始审阅").click();
  await dialog(page).getByRole("button", { name: "开始审阅" }).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  await page.evaluate(() => {
    window.fake.disconnect();
    window.fake.release("tasks.start");
  });
  await expect(button(page, "查一下结果")).toBeVisible();
  await page.evaluate(() => window.app.go({ page: "tasks" }));
  await expect(button(page, "补查没查到的")).toBeDisabled();
  const held = page.getByRole("status").filter({ hasText: "先不能再来一次" });
  await held.getByRole("button", { name: "查一下" }).click();
  await expect(held).toContainText("刚才查过，没有查出来");
  // 查清了没有开始：两页都放开。
  await page.evaluate(() =>
    window.fake.on("tasks.one", () => {
      throw window.failure({ code: "NOT_FOUND", reason: { kind: "task" } });
    }),
  );
  await held.getByRole("button", { name: "查一下" }).click();
  await expect(page.getByText("审阅没有开始")).toBeVisible();
  await expect(button(page, "补查没查到的")).toBeEnabled();
  await expect(button(page, "查一下结果")).toHaveCount(0);
  expect(await sent(page, "tasks.start")).toHaveLength(1);
});

/** 服务答得出设置和服务商：换过书库以后，用哪个模型要照现在的说，读不成的不让开始。 */
const named = (page: Page) =>
  page.evaluate(() => {
    const { fake } = window;
    fake.on("settings.read", () => fake.reply("settings.read", "three_tiers"));
    fake.on("settings.providers", () =>
      fake.reply("settings.providers", "every_kind"),
    );
  });

for (const [range, done] of [
  ["全书", false],
  ["全书", true],
  ["补查缺口", false],
  ["补查缺口", true],
] as const) {
  test(`审阅页开始的框开着时${done ? "换过书库" : "正在换书库"}（${range}）：点开始不开始，说清楚，选的留着；换好了看过再点才开始`, async ({
    page,
  }) => {
    await mount(page, { tasks: [] }, () => named(page));
    await button(page, "开始审阅").click();
    const box = dialog(page);
    const pick = box.getByRole("radio", { name: new RegExp(`^${range}`) });
    await pick.check();
    const start = box.getByRole("button", { name: /^开始(审阅|补查)$/ });
    await expect(start).toBeEnabled();
    await swapping(page, done);
    await start.click();
    await page.waitForTimeout(300);
    expect(await sent(page, "tasks.start")).toEqual([]);
    await expect(box.getByRole("alert")).toContainText(
      done ? "中间恢复或者合并过备份，AI 没有开始" : "正在恢复备份",
    );
    await expect(pick).toBeChecked();
    if (!done) await swapping(page, true);
    if (!done) await start.click();
    await start.click();
    await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  });
}

test("开始审阅在等手头的字存好时换过书库：存好了也不开始，说清楚，框还在", async ({
  page,
}) => {
  await mount(page, { tasks: [] }, typeUnsaved(page));
  await button(page, "开始审阅").click();
  const box = dialog(page);
  await box.getByRole("button", { name: "开始审阅" }).click();
  await expect(box).toContainText("正在存手头的字…");
  await swapping(page, true);
  await saveNow(page);
  await page.waitForTimeout(500);
  expect(await sent(page, "tasks.start")).toEqual([]);
  await expect(box.getByRole("alert")).toContainText("AI 没有开始");
});

for (const done of [false, true]) {
  test(`审阅页取消的确认开着时${done ? "换过书库" : "正在换书库"}：先不交，说清楚；看过再点才交`, async ({
    page,
  }) => {
    await mount(page);
    await button(page, "取消任务").click();
    await swapping(page, done);
    const asks = page.getByRole("group", { name: "确认取消" });
    const go = asks.getByRole("button", { name: "确定取消任务" });
    await go.click();
    await expect(asks).toContainText(
      done ? "中间恢复或者合并过备份，没有取消" : "正在恢复备份",
    );
    expect(await sent(page, "tasks.change")).toEqual([]);
    if (!done) await swapping(page, true);
    if (!done) await go.click();
    await go.click();
    await expect.poll(() => sent(page, "tasks.change")).toHaveLength(1);
  });
}

test("开始审阅在等手头的字存好时，同样的一件在任务页交过、认了“不查了”：存好了也不交，要重新勾", async ({
  page,
}) => {
  await mount(
    page,
    {
      tasks: [{ ...task, actions: ["fill_gaps"] }],
      preview: "sent_before_and_unknown",
    },
    typeUnsaved(page),
  );
  await button(page, "开始审阅").click();
  const box = dialog(page);
  const start = box.getByRole("button", { name: "开始审阅" });
  const agree = box.getByRole("checkbox", { name: /同意重发/ });
  await agree.check();
  await start.click();
  await expect(box).toContainText("正在存手头的字…");
  // 到任务页对同一稿补查，服务答“说不准”，编辑认了不查。
  await page.evaluate(() => {
    const { fake } = window;
    fake.on("settings.read", () => fake.reply("settings.read", "three_tiers"));
    fake.on("settings.providers", () =>
      fake.reply("settings.providers", "every_kind"),
    );
    fake.on("tasks.start", () => {
      throw window.failure({
        code: "OUTCOME_UNKNOWN",
        reason: { kind: "no_receipt" },
      });
    });
    window.app.go({ page: "tasks" });
  });
  const tasks = page.locator(".ai7-tasks");
  await tasks.getByRole("button", { name: "补查没查到的" }).click();
  const fill = page.getByRole("dialog", { name: "补查没查到的" });
  await fill.getByRole("checkbox").check();
  await fill.getByRole("button", { name: "开始补查" }).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  await tasks.getByRole("button", { name: "不查了", exact: true }).click();
  await tasks.getByRole("button", { name: "认了，不查了" }).click();
  await page.evaluate(() =>
    window.app.go({ page: "review", book: "first" as never }),
  );
  await saveNow(page);
  await page.waitForTimeout(500);
  expect(await sent(page, "tasks.start")).toHaveLength(1);
  await expect(box.getByRole("alert")).toContainText("AI 没有开始");
  await expect(agree).not.toBeChecked();
  await expect(start).toBeDisabled();
  await agree.check();
  await start.click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(2);
});

/** 到任务页把结果不明的那一次重发，服务也说不准发没发；再回审阅页。返回任务页上待查的那一条。 */
const resendElsewhere = async (page: Page) => {
  await page.evaluate(() => {
    const { fake } = window;
    const unknown = fake.reply("tasks.preview", "sent_before_and_unknown");
    fake.on("tasks.sends", () => ({
      items: unknown.unknown.slice(0, 1),
      unreadable: [],
      next: null,
    }));
    fake.on("tasks.change", () => {
      throw window.failure({
        code: "OUTCOME_UNKNOWN",
        reason: { kind: "no_receipt" },
      });
    });
    window.app.go({ page: "tasks" });
  });
  const tasks = page.locator(".ai7-tasks");
  await tasks.getByRole("button", { name: "看说明，再决定重发" }).click();
  await page.getByRole("button", { name: "看过了，重发这 1 次" }).click();
  const held = tasks.getByRole("status").filter({ hasText: "还没查清" });
  await expect(held).toHaveCount(1);
  return held;
};
const toReview = (page: Page) =>
  page.evaluate(() =>
    window.app.go({ page: "review", book: "first" as never }),
  );

test("开始审阅的框勾好了同意、开着没动，任务页重发其中一次没查清：框里先不让交；那边不查了，这里的旧勾也不算", async ({
  page,
}) => {
  await mount(page, {
    tasks: [{ ...task, actions: ["resend"] }],
    preview: "sent_before_and_unknown",
  });
  await button(page, "开始审阅").click();
  const box = dialog(page);
  const start = box.getByRole("button", { name: "开始审阅" });
  const agree = box.getByRole("checkbox", { name: /同意重发/ });
  await agree.check();
  await expect(start).toBeEnabled();
  const held = await resendElsewhere(page);
  await toReview(page);
  await expect(box.getByRole("status")).toContainText("里结果不明的那几次");
  await expect(start).toBeDisabled();
  // 那几次里有一次在别处交过，这里的勾就不算了，不等有没有结果。
  await expect(agree).not.toBeChecked();
  await agree.check();
  await page.evaluate(() => window.app.go({ page: "tasks" }));
  await held.getByRole("button", { name: "不查了" }).click();
  await held.getByRole("button", { name: "认了，不查了" }).click();
  await toReview(page);
  await expect(agree).not.toBeChecked();
  await expect(start).toBeDisabled();
  expect(await sent(page, "tasks.start")).toEqual([]);
  await agree.check();
  await start.click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
});

/** 从备份恢复回来、没做完的那个审阅，点“接着做”的三处。 */
const GO_ON = {
  页头: async (page: Page) =>
    page
      .getByRole("region", { name: "审阅进度" })
      .getByRole("button", { name: "接着做" })
      .click(),
  开始审阅的框: async (page: Page) => {
    const box = page.getByRole("dialog", { name: "开始审阅" });
    if (!(await box.isVisible())) await button(page, "开始审阅").click();
    await box.getByRole("radio", { name: /续审/ }).check();
    await expect(box).toContainText("再算一次钱");
    await expect(box).not.toContainText("做完的不重做");
    await box.getByRole("button", { name: "接着做" }).click();
  },
  覆盖与缺口: async (page: Page) => {
    await button(page, "覆盖与缺口").click();
    await page
      .getByRole("region", { name: "还有缺口的地方" })
      .getByRole("button", { name: "接着做" })
      .click();
  },
};

for (const from of ["页头", "开始审阅的框", "覆盖与缺口"] as const) {
  test(`从备份恢复回来的审阅，在${from}点接着做：先问；说不继续不交，换过书库不交，认了只交一次`, async ({
    page,
  }) => {
    const restored = {
      ...task,
      unknown: 0,
      why: { kind: "restored" } as const,
    };
    await mount(page, { tasks: [restored] }, () =>
      page.evaluate(
        ([items, summary]) => {
          window.served.detail.summary = summary;
          // 缺口自己的缘由说不出任务是恢复回来的。
          window.fake.on("coverage.gaps", () => ({
            items: [...items],
            unreadable: [],
            next: null,
          }));
        },
        [[gap({ next: "continue" })], restored] as const,
      ),
    );
    const asks = page.getByRole("dialog", { name: "继续这个任务？" });
    const sure = asks.getByRole("button", { name: "看过了，继续" });
    await GO_ON[from](page);
    await expect(asks).toContainText(
      "备份以后已经做过的步骤可能会重新发送，再算一次钱。还要继续吗？",
    );
    await asks.getByRole("button", { name: "先不继续" }).click();
    await expect(asks).toHaveCount(0);
    expect(await sent(page, "tasks.change")).toEqual([]);
    await GO_ON[from](page);
    await expect(sure).toBeEnabled();
    await swapping(page, true);
    await sure.click();
    await expect(asks.getByRole("alert")).toContainText("没有继续");
    expect(await sent(page, "tasks.change")).toEqual([]);
    await asks.getByRole("checkbox").check();
    await sure.click();
    await expect.poll(() => sent(page, "tasks.change")).toHaveLength(1);
    const [only] = await sent(page, "tasks.change");
    expect(only!.params.change).toEqual({
      kind: "continue",
      saw_restored: true,
    });
    await expect(asks).toHaveCount(0);
  });
}

test("缺口上点接着做，任务没读成：不交", async ({ page }) => {
  await mount(page, { trouble: { broken: ["tasks.one"] } }, () =>
    page.evaluate(
      (items) => {
        window.fake.on("coverage.gaps", () => ({
          items,
          unreadable: [],
          next: null,
        }));
      },
      [gap({ next: "continue" })],
    ),
  );
  await GO_ON.覆盖与缺口(page);
  await expect(page.getByRole("alert")).toBeVisible();
  await page.waitForTimeout(300);
  expect(await sent(page, "tasks.change")).toEqual([]);
});

// ---- 恢复回来的，和换过书库以后照什么定

const SEND_AGAIN = "备份以后做过的可能会重新发送，再算一次钱";
const known = (page: Page) =>
  dialog(page).getByRole("checkbox", { name: /知道了，还是要开始/ });
/** 开始审阅、开始补查的那个钮。 */
const begin = (page: Page) =>
  dialog(page).getByRole("button", { name: /^开始(审阅|补查)$/ });

/** 打开开始审阅的框的几处。 */
const BEGINS: Record<string, (page: Page) => Promise<unknown>> = {
  页头的开始审阅: (page) => button(page, "开始审阅").click(),
  页头的补查: (page) =>
    head(page).getByRole("button", { name: "补查没查到的" }).click(),
  覆盖页的补查: async (page) => {
    await button(page, "覆盖与缺口").click();
    await page.getByRole("button", { name: "补查这一部分" }).first().click();
  },
};
const HALTED: TaskSummary = { ...task, actions: ["fill_gaps", "cancel"] };

for (const [from, ask] of Object.entries(BEGINS)) {
  for (const by of ["任务是恢复回来的", "预览说有两处恢复回来的"] as const) {
    test(`${from}，${by}：先说可能再算一次钱，勾了才能开始，带着记号交`, async ({
      page,
    }) => {
      const restored = by === "任务是恢复回来的";
      await mount(page, {
        tasks: [{ ...HALTED, why: restored ? { kind: "restored" } : null }],
      });
      if (!restored) {
        await page.evaluate(() => {
          window.served.preview.restored = 2;
        });
      }
      await ask(page);
      await expect(dialog(page)).toContainText(SEND_AGAIN);
      await expect(begin(page)).toBeDisabled();
      expect(await sent(page, "tasks.start")).toEqual([]);
      await known(page).check();
      await begin(page).click();
      await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
      const [only] = await sent(page, "tasks.start");
      expect(only!.params).toMatchObject({ saw_restored: true, resend: [] });
    });
  }

  test(`${from}，没有恢复回来的：不多问，也不带记号`, async ({ page }) => {
    await mount(page, { tasks: [HALTED] });
    await ask(page);
    await expect(begin(page)).toBeEnabled();
    await expect(known(page)).toHaveCount(0);
    await begin(page).click();
    await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
    const [only] = await sent(page, "tasks.start");
    expect(only!.params).not.toHaveProperty("saw_restored");
  });
}

test("开始审阅交了，服务说里面有恢复回来的没认过：重新读预览再问，勾了才再交", async ({
  page,
}) => {
  await mount(page, { tasks: [HALTED] });
  await page.evaluate(() => {
    const { fake } = window;
    fake.on("tasks.start", ({ saw_restored }) => {
      if (!saw_restored) {
        throw fake.refusal("TASK_REFUSED", "restored_unconfirmed");
      }
    });
  });
  await button(page, "开始审阅").click();
  await expect(begin(page)).toBeEnabled();
  const previews = (await sent(page, "tasks.preview")).length;
  await begin(page).click();
  await expect(dialog(page)).toContainText(SEND_AGAIN);
  await expect(begin(page)).toBeDisabled();
  expect(await sent(page, "tasks.start")).toHaveLength(1);
  expect((await sent(page, "tasks.preview")).length).toBeGreaterThan(previews);
  await known(page).check();
  await begin(page).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(2);
  const [, second] = await sent(page, "tasks.start");
  expect(second!.params.saw_restored).toBe(true);
});

/** 钮是灰的，硬点也不交。 */
const cannotYet = async (page: Page, go: Locator, sends: string) => {
  await expect(go).toBeDisabled();
  await go.evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
  });
  await page.waitForTimeout(200);
  expect(await sent(page, sends)).toEqual([]);
};
/** 换好的通知先到，换库以前问的回话跟着到；换过以后问的先扣着。 */
const lateAnswer = async (page: Page, read: ReadOp["name"]) => {
  await page.evaluate((read) => {
    const { fake } = window;
    fake.operation("r", {
      kind: { name: "backup.restore" },
      status: { state: "ended", end: { result: "succeeded" } },
    });
    fake.release(read);
    fake.hold(read);
  }, read);
  await swapping(page, true);
};

for (const read of [
  "tasks.preview",
  "review.schemes",
  "tasks.page",
  "settings.read",
  "settings.providers",
] as const) {
  const trouble = read === "tasks.page" ? "tasks.page/needs_editor" : read;

  test(`开始审阅的框开着时换过书库，${read} 还没重新读回来：钮是灰的；读回来了才行`, async ({
    page,
  }) => {
    await mount(page, { tasks: [HALTED] }, () => named(page));
    await button(page, "开始审阅").click();
    await expect(begin(page)).toBeEnabled();
    await page.evaluate((read) => window.fake.hold(read), read);
    await swapping(page, true);
    await cannotYet(page, begin(page), "tasks.start");
    await page.evaluate((read) => window.fake.release(read), read);
    await begin(page).click();
    await expect(dialog(page).getByRole("alert")).toContainText("AI 没有开始");
    await begin(page).click();
    await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  });

  test(`换过书库才打开开始审阅的框，${read} 没读成：不拿以前读到的顶，有“再试一次”；读成了才行`, async ({
    page,
  }) => {
    await mount(page, { tasks: [HALTED] }, () => named(page));
    await page.evaluate(() => {
      const { fake } = window;
      for (const name of ["settings.read", "settings.providers"] as const) {
        fake.on(name, () => {
          if (window.trouble.broken.includes(name)) {
            throw window.failure({
              code: "TIMED_OUT",
              reason: { kind: "nothing_written", limit_ms: 30000 },
            });
          }
          return name === "settings.read"
            ? fake.reply(name, "three_tiers")
            : (fake.reply("settings.providers", "every_kind") as never);
        });
      }
    });
    await button(page, "开始审阅").click();
    await expect(begin(page)).toBeEnabled();
    await button(page, "先不开始").click();
    await page.evaluate((name) => {
      window.trouble.broken = [name];
    }, trouble);
    await swapping(page, true);
    await button(page, "开始审阅").click();
    const retry = dialog(page).getByRole("button", { name: "再试一次" });
    await expect(retry.first()).toBeVisible();
    await cannotYet(page, begin(page), "tasks.start");
    await page.evaluate(() => {
      window.trouble.broken = [];
    });
    await retry.first().click();
    await begin(page).click();
    await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  });

  test(`换库以前问的 ${read} 晚到：开始审阅的框不算数，等换过以后问的`, async ({
    page,
  }) => {
    await mount(page, { tasks: [HALTED] }, () => named(page));
    const asked = async () => (await sent(page, read)).length;
    const before = await asked();
    await page.evaluate((read) => {
      const { fake } = window;
      fake.hold(read, { answered: true });
      fake.change("tasks", "first");
      fake.change("rules", "first");
      fake.change("rules", null);
    }, read);
    await button(page, "开始审阅").click();
    await expect.poll(asked).toBeGreaterThan(before);
    await lateAnswer(page, read);
    await cannotYet(page, begin(page), "tasks.start");
    await page.evaluate((read) => window.fake.release(read), read);
    await begin(page).click();
    await expect(dialog(page).getByRole("alert")).toContainText("AI 没有开始");
    await begin(page).click();
    await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  });
}

test("开始审阅的框开着时换过书库，换上来的缺口和模型都变了：头一下只说清楚，照新的看过才交", async ({
  page,
}) => {
  await mount(page, { tasks: [HALTED] }, () => named(page));
  await button(page, "开始审阅").click();
  await expect(begin(page)).toBeEnabled();
  await page.evaluate(() => {
    const { preview } = window.served;
    const [other] = preview.others;
    preview.routes = preview.routes.map((one) => ({ ...one, route: other! }));
    preview.review = { ...preview.review!, updated: 41, reread: 17 };
  });
  await swapping(page, true);
  await expect(dialog(page)).toContainText("按改动更新 41 章，重读 17 章");
  await expect(
    dialog(page).getByRole("listitem").filter({ hasText: "sample-other" }),
  ).not.toHaveCount(0);
  await begin(page).click();
  await expect(dialog(page).getByRole("alert")).toContainText("AI 没有开始");
  expect(await sent(page, "tasks.start")).toEqual([]);
  await begin(page).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
});

test("开始审阅的框里同意了重发，再换过书库：同样的号也要重新同意", async ({
  page,
}) => {
  await mount(
    page,
    { tasks: [HALTED], preview: "sent_before_and_unknown" },
    () => named(page),
  );
  await button(page, "开始审阅").click();
  const agree = dialog(page).getByRole("checkbox", { name: /同意重发/ });
  await agree.check();
  await expect(begin(page)).toBeEnabled();
  await swapping(page, true);
  await expect(agree).not.toBeChecked();
  await expect(begin(page)).toBeDisabled();
  expect(await sent(page, "tasks.start")).toEqual([]);
  await agree.check();
  await begin(page).click();
  await begin(page).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
});

const sureCancel = (page: Page) => button(page, "确定取消任务");

for (const how of ["还没读回来", "没读成", "旧的回话晚到"] as const) {
  test(`审阅页取消的确认开着时换过书库，任务${how}：钮是灰的；读到现在的才能取消`, async ({
    page,
  }) => {
    await mount(page);
    await button(page, "取消任务").click();
    await expect(sureCancel(page)).toBeEnabled();
    if (how === "没读成") {
      await page.evaluate(() => {
        window.trouble.broken = ["tasks.one"];
      });
      await swapping(page, true);
    } else if (how === "还没读回来") {
      await page.evaluate(() => window.fake.hold("tasks.one"));
      await swapping(page, true);
    } else {
      await page.evaluate(() => {
        const { fake } = window;
        fake.hold("tasks.one", { answered: true });
        const params = { book: "first", task: "t1" } as never;
        void window.app.client.read({ name: "tasks.one", params });
      });
      await lateAnswer(page, "tasks.one");
    }
    await cannotYet(page, sureCancel(page), "tasks.change");
    if (how === "没读成") {
      // 下面标准那一行也读这个任务，也有一个“再试一次”。
      const retry = head(page)
        .getByRole("button", { name: "再试一次" })
        .first();
      await expect(retry).toBeVisible();
      await page.evaluate(() => {
        window.trouble.broken = [];
      });
      await retry.click();
    } else {
      await page.evaluate(() => window.fake.release("tasks.one"));
    }
    await sureCancel(page).click();
    await expect(page.getByRole("group", { name: "确认取消" })).toContainText(
      "没有取消",
    );
    await sureCancel(page).click();
    await expect.poll(() => sent(page, "tasks.change")).toHaveLength(1);
  });
}

for (const when of ["开着时换过", "换过才打开"] as const) {
  test(`审阅页取消的确认${when}书库，换上来的已经取消了：说现在怎样，不能再取消`, async ({
    page,
  }) => {
    await mount(page);
    if (when === "开着时换过") await button(page, "取消任务").click();
    await page.evaluate(() => {
      window.fake.hold("tasks.page");
      window.served.detail.summary = {
        ...window.served.detail.summary,
        state: "cancelled",
        actions: [],
      };
    });
    await swapping(page, true);
    if (when === "换过才打开") await button(page, "取消任务").click();
    await expect(page.getByRole("group", { name: "确认取消" })).toContainText(
      "它现在是“已取消”，用不着取消了",
    );
    await cannotYet(page, sureCancel(page), "tasks.change");
  });
}

for (const [from, kind] of [
  ["页头", "continue_now"],
  ["开始审阅的框", "continue_now"],
  ["覆盖与缺口", "continue"],
] as const) {
  test(`换过书库在${from}接着做，换上来的已经不是那样了：不交，说清楚`, async ({
    page,
  }) => {
    const plan = {
      plan: "plan-1" as never,
      state: "scheduled" as const,
      why: null,
      window: "session" as const,
      resets_at: 4_000_000_000,
      continue_at: 4_000_000_060,
      rescheduled: 0,
    };
    const halted: TaskSummary = {
      ...task,
      why: null,
      ...(kind === "continue_now" && { plan, actions: ["continue_now"] }),
    };
    await mount(page, { tasks: [halted], gaps: [gap({ next: "continue" })] });
    if (from === "开始审阅的框") {
      await button(page, "开始审阅").click();
      await dialog(page).getByRole("radio", { name: /续审/ }).check();
    }
    await page.evaluate(
      ([kind, plan]) => {
        window.fake.hold("tasks.page");
        window.served.detail.summary = {
          ...window.served.detail.summary,
          ...(kind === "continue"
            ? { actions: ["cancel"] }
            : {
                actions: ["continue_now"],
                plan: { ...plan, plan: "p2" as never },
              }),
        };
      },
      [kind, plan] as const,
    );
    // 覆盖页的缺口自己说不出任务还能不能继续，没有换过书库也先核。
    if (from !== "覆盖与缺口") await swapping(page, true);
    else await button(page, "覆盖与缺口").click();
    await {
      页头: () => head(page),
      开始审阅的框: () => dialog(page),
      覆盖与缺口: () => page.getByRole("region", { name: "还有缺口的地方" }),
    }
      [from]()
      .getByRole("button", {
        name: kind === "continue" ? "接着做" : "现在就继续",
      })
      .click();
    await expect(
      page.getByRole("alert").filter({
        hasText: kind === "continue" ? "不用再继续了" : "照现在的样子再选",
      }),
    ).toBeVisible();
    await page.waitForTimeout(200);
    expect(await sent(page, "tasks.change")).toEqual([]);
  });
}

for (const read of [
  "review.schemes",
  "tasks.page",
  "settings.read",
  "settings.providers",
] as const) {
  test(`开始审阅的框开着时换过书库，预览先到、${read} 还没回来：两种勾都打不上；都读准了才行`, async ({
    page,
  }) => {
    await mount(
      page,
      { tasks: [HALTED], preview: "sent_before_and_unknown" },
      () => named(page),
    );
    await page.evaluate(() => {
      window.served.preview.restored = 2;
    });
    await button(page, "开始审阅").click();
    const agree = dialog(page).getByRole("checkbox", { name: /同意重发/ });
    await expect(agree).toBeEnabled();
    await expect(known(page)).toBeEnabled();
    await page.evaluate((read) => window.fake.hold(read), read);
    const before = (await sent(page, "tasks.preview")).length;
    await swapping(page, true);
    await expect
      .poll(async () => (await sent(page, "tasks.preview")).length)
      .toBeGreaterThan(before);
    for (const tick of [agree, known(page)]) {
      await expect(tick).toBeDisabled();
      await tick.evaluate((box: HTMLInputElement) => box.click());
      await expect(tick).not.toBeChecked();
    }
    await page.evaluate((read) => window.fake.release(read), read);
    for (const tick of [agree, known(page)]) await tick.check();
    await expect(begin(page)).toBeEnabled();
  });
}

for (const how of ["还没读回来", "没读成"] as const) {
  test(`开始审阅认过、交了，服务还是说没认过，重新问的预览${how}：旧勾不算，不能交；读成了重新勾`, async ({
    page,
  }) => {
    await mount(page, { tasks: [HALTED] });
    await page.evaluate((how) => {
      const { fake, served } = window;
      served.preview.restored = 2;
      let refused = false;
      fake.on("tasks.start", () => {
        if (refused) return;
        refused = true;
        if (how === "没读成") window.trouble.broken = ["tasks.preview"];
        else fake.hold("tasks.preview");
        throw fake.refusal("TASK_REFUSED", "restored_unconfirmed");
      });
    }, how);
    await button(page, "开始审阅").click();
    await known(page).check();
    await begin(page).click();
    await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
    await expect(begin(page)).toBeDisabled();
    await expect(known(page)).toHaveCount(0);
    if (how === "没读成") {
      // 真的没读成了再放开：放早了，正在路上的那一次会读成。
      const retry = dialog(page).getByRole("button", { name: "再试一次" });
      await expect(retry).toBeVisible();
      await page.evaluate(() => {
        window.trouble.broken = [];
      });
      await retry.click();
    } else await page.evaluate(() => window.fake.release("tasks.preview"));
    await expect(known(page)).toBeEnabled();
    await expect(known(page)).not.toBeChecked();
    await expect(begin(page)).toBeDisabled();
    expect(await sent(page, "tasks.start")).toHaveLength(1);
    await known(page).check();
    await begin(page).click();
    await expect.poll(() => sent(page, "tasks.start")).toHaveLength(2);
  });
}

// ---- 一次勾只管一次交

const agreeOf = (page: Page) =>
  dialog(page).getByRole("checkbox", { name: /同意重发/ });
/** 开始审阅的框，两种勾都打好。 */
const ticked = async (
  page: Page,
  {
    tasks = [HALTED],
    unsaved = false,
  }: { tasks?: TaskSummary[]; unsaved?: boolean } = {},
) => {
  await mount(page, { tasks, preview: "sent_before_and_unknown" }, async () => {
    // 任务自己的那一份，和清单里的一样。
    await page.evaluate((summary) => {
      window.served.detail.summary = summary!;
    }, tasks[0]);
    if (unsaved) await typeUnsaved(page)();
  });
  await named(page);
  await page.evaluate(() => {
    window.served.preview.restored = 2;
    window.served.preview.review!.first = false;
  });
  await button(page, "开始审阅").click();
  await tick(page);
};
const tick = async (page: Page) => {
  for (const one of [agreeOf(page), known(page)]) {
    await expect(one).not.toBeChecked();
    await one.check();
  }
  await expect(begin(page)).toBeEnabled();
};
const unticked = async (page: Page) => {
  for (const one of [agreeOf(page), known(page)]) {
    await expect(one).not.toBeChecked();
  }
  await expect(begin(page)).toBeDisabled();
};
const toTasks = (page: Page) =>
  page.evaluate(() => window.app.go({ page: "tasks" }));
const fillBox = (page: Page) =>
  page.getByRole("dialog", { name: "补查没查到的" });
const openFill = (page: Page) =>
  page
    .locator(".ai7-tasks")
    .getByRole("button", { name: "补查没查到的" })
    .click();
const tickFill = async (page: Page) => {
  for (const name of [/知道了，还是要开始/, /同意重发这/]) {
    await fillBox(page).getByRole("checkbox", { name }).check();
  }
};

for (const again of ["回来", "回来，任务页还没有回话"] as const) {
  test(`开始审阅勾好了，去任务页对同一部稿补查交过一笔，${again}：两种勾都不算了，重新勾才能再交`, async ({
    page,
  }) => {
    await ticked(page);
    const waiting = again !== "回来";
    if (waiting) await page.evaluate(() => window.fake.hold("tasks.start"));
    await toTasks(page);
    await openFill(page);
    await tickFill(page);
    await fillBox(page).getByRole("button", { name: "开始补查" }).click();
    await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
    await toReview(page);
    await expect(agreeOf(page)).toBeVisible();
    await unticked(page);
    if (waiting) await page.evaluate(() => window.fake.release("tasks.start"));
    await tick(page);
    await begin(page).click();
    await expect.poll(() => sent(page, "tasks.start")).toHaveLength(2);
  });
}

test("任务页的补查勾好了没交，去审阅页对同一部稿开始过，回来：两种勾都不算了", async ({
  page,
}) => {
  await ticked(page);
  await toTasks(page);
  await openFill(page);
  await tickFill(page);
  const go = fillBox(page).getByRole("button", { name: "开始补查" });
  await expect(go).toBeEnabled();
  await toReview(page);
  await begin(page).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  await toTasks(page);
  for (const one of await fillBox(page).getByRole("checkbox").all()) {
    await expect(one).not.toBeChecked();
  }
  await expect(go).toBeDisabled();
});

test("开始审阅勾好了，去任务页把其中一次重发成了，回来：两种勾都不算了", async ({
  page,
}) => {
  await ticked(page, { tasks: [{ ...HALTED, actions: ["resend"] }] });
  await page.evaluate(() => {
    const { fake } = window;
    const { unknown } = fake.reply("tasks.preview", "sent_before_and_unknown");
    const items = unknown.slice(0, 1);
    fake.on("tasks.sends", () => ({ items, unreadable: [], next: null }));
  });
  await toTasks(page);
  await button(page, "看说明，再决定重发").click();
  await button(page, "看过了，重发这 1 次").click();
  await expect.poll(() => sent(page, "tasks.change")).toHaveLength(1);
  await toReview(page);
  await expect(agreeOf(page)).toBeVisible();
  await unticked(page);
});

test("重发框换过书库重新认过、没交，去审阅页带着其中一次开始过，回来：那一勾不算了", async ({
  page,
}) => {
  await mount(page, {
    tasks: [{ ...HALTED, actions: ["resend"] }],
    preview: "sent_before_and_unknown",
  });
  await named(page);
  await page.evaluate(() => {
    const { fake } = window;
    const { unknown } = fake.reply("tasks.preview", "sent_before_and_unknown");
    const items = unknown.slice(0, 1);
    fake.on("tasks.sends", () => ({ items, unreadable: [], next: null }));
  });
  await toTasks(page);
  await button(page, "看说明，再决定重发").click();
  const go = button(page, "看过了，重发这 1 次");
  await expect(go).toBeEnabled();
  await swapping(page, true);
  await expect(go).toBeEnabled();
  await go.click();
  const agree = page.getByRole("checkbox", { name: /我重新看过了/ });
  await agree.check();
  await expect(go).toBeEnabled();
  await toReview(page);
  await button(page, "开始审阅").click();
  await agreeOf(page).check();
  await begin(page).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  await toTasks(page);
  await expect(agree).not.toBeChecked();
  await expect(go).toBeDisabled();
  expect(await sent(page, "tasks.change")).toEqual([]);
});

test("开始审阅勾好了，去任务页把恢复回来的那个接着做了，回来：两种勾都不算了", async ({
  page,
}) => {
  const restored: TaskSummary = {
    ...HALTED,
    why: { kind: "restored" },
    actions: ["continue"],
  };
  await ticked(page, { tasks: [restored] });
  await toTasks(page);
  await page
    .locator(".ai7-tasks")
    .getByRole("button", { name: "接着做" })
    .click();
  await button(page, "看过了，继续").click();
  await expect.poll(() => sent(page, "tasks.change")).toHaveLength(1);
  await toReview(page);
  await expect(agreeOf(page)).toBeVisible();
  await unticked(page);
});

test("任务页的补查勾好了没交，去审阅页把停着的那个接着做了，回来：两种勾都不算了", async ({
  page,
}) => {
  await mount(page, {
    tasks: [{ ...HALTED, actions: ["fill_gaps", "continue"] }],
    preview: "sent_before_and_unknown",
  });
  await named(page);
  await page.evaluate(() => {
    window.served.preview.restored = 2;
  });
  await toTasks(page);
  await openFill(page);
  await tickFill(page);
  await toReview(page);
  await head(page).getByRole("button", { name: "接着做" }).click();
  await expect.poll(() => sent(page, "tasks.change")).toHaveLength(1);
  await toTasks(page);
  for (const one of await fillBox(page).getByRole("checkbox").all()) {
    await expect(one).not.toBeChecked();
  }
});

test("开始审阅在等手头的字存好时，同样的一件在任务页补查交成了：存好了也不拿旧的同意交，要重新勾", async ({
  page,
}) => {
  await ticked(page, { unsaved: true });
  await begin(page).click();
  await expect(dialog(page)).toContainText("正在存手头的字…");
  await toTasks(page);
  await openFill(page);
  await tickFill(page);
  await fillBox(page).getByRole("button", { name: "开始补查" }).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  await expect(page.getByText("补查开始了")).toBeVisible();
  await toReview(page);
  await saveNow(page);
  await expect(dialog(page).getByRole("alert")).toContainText(
    "同样的一件在别处交过，那一次可能已经开始了，所以这次 AI 没有开始",
  );
  expect(await sent(page, "tasks.start")).toHaveLength(1);
  await unticked(page);
});

for (const [what, away, back] of [
  [
    "用哪个模型",
    (page) => dialog(page).getByLabel("用哪个模型").selectOption({ index: 1 }),
    (page) => dialog(page).getByLabel("用哪个模型").selectOption({ index: 0 }),
  ],
  [
    "范围",
    (page) =>
      dialog(page)
        .getByRole("radio", { name: /补查缺口/ })
        .check(),
    (page) => dialog(page).getByRole("radio", { name: /^全书/ }).check(),
  ],
  [
    "全部重读",
    (page) =>
      dialog(page)
        .getByRole("checkbox", { name: /全部重读/ })
        .check(),
    (page) =>
      dialog(page)
        .getByRole("checkbox", { name: /全部重读/ })
        .uncheck(),
  ],
] as [
  string,
  (page: Page) => Promise<unknown>,
  (page: Page) => Promise<unknown>,
][]) {
  test(`开始审阅勾好了，改选${what}再改回来：两种勾都不自己回来`, async ({
    page,
  }) => {
    await ticked(page);
    await away(page);
    await unticked(page);
    await back(page);
    await expect(agreeOf(page)).toBeVisible();
    await expect(agreeOf(page)).toBeEnabled();
    await unticked(page);
    await tick(page);
    await begin(page).click();
    await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  });
}

for (const [what, change] of [
  ["思考强度", { effort: "low" }],
  ["服务商", { provider: "sample-other-provider" }],
  ["通道", { track: "official_client" }],
] as const) {
  test(`开始审阅选了只这一次改用，勾好以后那一条只换了${what}：勾不算了，旁边说一句，再认再交的是换过的`, async ({
    page,
  }) => {
    await mount(page, { tasks: [HALTED], preview: "sent_before_and_unknown" });
    await named(page);
    await page.evaluate(() => {
      window.served.preview.restored = 2;
    });
    await button(page, "开始审阅").click();
    await dialog(page).getByLabel("用哪个模型").selectOption({ index: 1 });
    await tick(page);
    await page.evaluate((change) => {
      const { fake, served } = window;
      const [other, ...rest] = served.preview.others;
      served.preview = {
        ...served.preview,
        others: [{ ...other!, ...change }, ...rest],
      };
      fake.disconnect();
    }, change);
    await expect(dialog(page)).toContainText("用的模型设置变了，再看一眼");
    await unticked(page);
    await tick(page);
    await begin(page).click();
    await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
    const [only] = await sent(page, "tasks.start");
    for (const { route } of only!.params.routes) {
      expect(route).toMatchObject(change);
    }
    expect(only!.params.routes.length).toBeGreaterThan(0);
  });
}

test("开始审阅勾好了，服务重启：重读回来以前不能交；读回来一样的，勾还在，直接能交", async ({
  page,
}) => {
  await ticked(page);
  await page.evaluate(() => {
    window.fake.hold("tasks.preview");
    window.fake.disconnect();
  });
  const before = (await sent(page, "tasks.preview")).length;
  await expect
    .poll(async () => (await sent(page, "tasks.preview")).length)
    .toBeGreaterThan(before);
  await expect(begin(page)).toBeDisabled();
  await page.evaluate(() => window.fake.release("tasks.preview"));
  await expect(agreeOf(page)).toBeChecked();
  await expect(known(page)).toBeChecked();
  await expect(dialog(page)).not.toContainText("用的模型设置变了");
  await begin(page).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
});

test("审阅页取消的确认开着时换过书库，在钮上按住回车：只说清楚，不接着取消；再点才取消", async ({
  page,
}) => {
  await mount(page);
  await button(page, "取消任务").click();
  await swapping(page, true);
  const asks = page.getByRole("group", { name: "确认取消" });
  const go = asks.getByRole("button", { name: "确定取消任务" });
  await expect(go).toBeEnabled();
  await go.focus();
  for (let nth = 0; nth < 6; nth += 1) {
    await page.keyboard.down("Enter");
    await page.waitForTimeout(40);
  }
  await page.keyboard.up("Enter");
  await expect(asks.getByRole("alert")).toBeFocused();
  await page.waitForTimeout(200);
  expect(await sent(page, "tasks.change")).toEqual([]);
  await go.click();
  await expect.poll(() => sent(page, "tasks.change")).toHaveLength(1);
});

/** 勾好、点了开始，正等手头的字存好。预览照 `change` 变过几回，每回都重读过，再回到这个框。 */
const changedWhileSaving = async (
  page: Page,
  changes: readonly Partial<TaskPreview>[],
) => {
  for (const change of changes) {
    await toTasks(page);
    await page.evaluate((change) => {
      Object.assign(window.served.preview, change);
    }, change);
    const before = (await sent(page, "tasks.preview")).length;
    await toReview(page);
    await expect
      .poll(async () => (await sent(page, "tasks.preview")).length)
      .toBeGreaterThan(before);
    await expect(agreeOf(page)).toBeVisible();
  }
};
const CHANGED_WHILE_SAVING = "要做的变了，和你认过的不一样了";

for (const [what, changes] of [
  ["恢复的处数变了", [{ restored: 7 }]],
  ["恢复的处数变了又变回", [{ restored: 7 }, { restored: 2 }]],
  ["默认的线路变了", "routes"],
  ["结果不明的那几次变了", "unknown"],
] as [string, Partial<TaskPreview>[] | "routes" | "unknown"][]) {
  test(`开始审阅在等手头的字存好时，重读出来${what}：勾掉了，存好了也不拿旧的同意交，说清楚，重新勾才交`, async ({
    page,
  }) => {
    await ticked(page, { unsaved: true });
    await begin(page).click();
    await expect(dialog(page)).toContainText("正在存手头的字…");
    const now = await page.evaluate(() => window.served.preview);
    const all =
      changes === "routes"
        ? [
            {
              routes: now.routes.map((one) => ({
                ...one,
                route: one.route && { ...one.route, effort: "low" },
              })),
            },
          ]
        : changes === "unknown"
          ? [{ unknown: now.unknown.slice(1) }]
          : changes;
    await changedWhileSaving(page, all);
    for (const one of [agreeOf(page), known(page)]) {
      await expect(one).not.toBeChecked();
    }
    await saveNow(page);
    // 交出去了框就收走，没有交的说清楚：等到其中一样再数。
    await expect(page.getByText("正在存手头的字…")).toHaveCount(0);
    await page.waitForTimeout(200);
    expect(await sent(page, "tasks.start")).toEqual([]);
    await expect(dialog(page).getByRole("alert")).toContainText(
      CHANGED_WHILE_SAVING,
    );
    await tick(page);
    await begin(page).click();
    await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  });
}

/** 点开始，正等手头的字存好。 */
const beginSaving = async (page: Page) => {
  await begin(page).click();
  await expect(dialog(page)).toContainText("正在存手头的字…");
};
/** 预览扣着不答，切页再回来，等重问的那一份发出去。 */
const heldPreview = async (page: Page, served: Partial<TaskPreview> = {}) => {
  await toTasks(page);
  await page.evaluate((served) => {
    window.fake.hold("tasks.preview");
    Object.assign(window.served.preview, served);
  }, served);
  const before = (await sent(page, "tasks.preview")).length;
  await toReview(page);
  await expect
    .poll(async () => (await sent(page, "tasks.preview")).length)
    .toBeGreaterThan(before);
};
/** 字存好了，正等着交以前再问的那一次。 */
const saveAndAsk = async (page: Page) => {
  const before = (await sent(page, "tasks.preview")).length;
  await saveNow(page);
  await expect(page.getByText("正在存手头的字…")).toHaveCount(0);
  await page.waitForTimeout(200);
  expect(await sent(page, "tasks.start")).toEqual([]);
  expect((await sent(page, "tasks.preview")).length).toBeGreaterThan(before);
};
const previewBroken = (page: Page, broken: boolean) =>
  page.evaluate((broken) => {
    window.trouble.broken = broken ? ["tasks.preview"] : [];
  }, broken);
const releasePreview = (page: Page) =>
  page.evaluate(() => window.fake.release("tasks.preview"));

test("开始审阅在等手头的字存好时，切页回来重读的一样：照旧交一次，带着认过的", async ({
  page,
}) => {
  await ticked(page, { unsaved: true });
  await beginSaving(page);
  await changedWhileSaving(page, [{}]);
  await saveNow(page);
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  const [only] = await sent(page, "tasks.start");
  expect(only!.params.saw_restored).toBe(true);
});

test("开始审阅在等手头的字存好时，重读的还没回来：等它，读成一样的才交一次", async ({
  page,
}) => {
  await ticked(page, { unsaved: true });
  await beginSaving(page);
  // 先切回来读成过一次一样的，再切一次才扣住。
  await changedWhileSaving(page, [{}]);
  await heldPreview(page);
  await saveAndAsk(page);
  await releasePreview(page);
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  await expect(dialog(page)).toHaveCount(0);
  const [only, ...more] = await sent(page, "tasks.start");
  expect(more).toEqual([]);
  expect(only!.params.saw_restored).toBe(true);
  expect(only!.params.resend).toEqual(
    preview("sent_before_and_unknown").unknown.map(({ attempt }) => attempt),
  );
});

for (const at of ["回来了、重读的还没答", "人还在任务页"] as const) {
  test(`开始审阅同样那几次先前交过一笔、服务没收，重开框勾好，存好时${at}：什么也没变，照旧交一次`, async ({
    page,
  }) => {
    await ticked(page);
    await page.evaluate(() => {
      const { fake } = window;
      let refused = false;
      fake.on("tasks.start", () => {
        if (refused) return;
        refused = true;
        throw fake.refusal("TASK_REFUSED", "nothing_to_do");
      });
    });
    await begin(page).click();
    await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
    await expect(begin(page)).toBeDisabled();
    await button(page, "先不开始").click();
    await page.evaluate(() =>
      window.app.open(window.fake.books[0]!.summary, "manuscript"),
    );
    await typeUnsaved(page)();
    await toReview(page);
    await button(page, "开始审阅").click();
    await tick(page);
    await beginSaving(page);
    if (at === "人还在任务页") {
      // 框收着，它自己的那一份要回来才重问。
      await toTasks(page);
      await expect(dialog(page)).toHaveCount(0);
      await saveNow(page);
    } else {
      await heldPreview(page);
      await saveNow(page);
      await expect(dialog(page)).toContainText("正在核对做多少、用哪个模型…");
      await releasePreview(page);
    }
    await expect.poll(() => sent(page, "tasks.start")).toHaveLength(2);
    await expect(dialog(page)).toHaveCount(0);
  });
}

test("开始审阅认过两处，等手头的字存好时变成七处、新的预览比存盘晚回来：不拿旧的同意交，重新勾才交", async ({
  page,
}) => {
  await ticked(page, { unsaved: true });
  await beginSaving(page);
  await heldPreview(page, { restored: 7 });
  await saveAndAsk(page);
  await releasePreview(page);
  await expect(dialog(page).getByRole("alert")).toContainText(
    CHANGED_WHILE_SAVING,
  );
  await unticked(page);
  await tick(page);
  await begin(page).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
});

for (const waits of [true, false]) {
  const when = waits ? "等手头的字存好" : "没有要等的";
  test(`开始审阅勾好了，${when}，服务那边变了、页面还不知道：不拿旧的同意交，框里换成现在的，重新勾才交`, async ({
    page,
  }) => {
    await ticked(page, { unsaved: waits });
    const before = (await sent(page, "tasks.preview")).length;
    await page.evaluate(() => {
      window.served.preview.restored = 7;
    });
    if (waits) await beginSaving(page);
    else await begin(page).click();
    if (waits) await saveNow(page);
    await expect(dialog(page).getByRole("alert")).toContainText(
      CHANGED_WHILE_SAVING,
    );
    expect(await sent(page, "tasks.start")).toEqual([]);
    // 框里的也重问过了，认的是现在的这一份。
    await expect
      .poll(async () => (await sent(page, "tasks.preview")).length)
      .toBe(before + 2);
    await unticked(page);
    await tick(page);
    await begin(page).click();
    await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  });

  for (const asks of [true, false]) {
    test(`开始审阅${asks ? "勾好了" : "没有要认的"}，${when}，交以前再问的预览没读成：不开始，说清楚，勾的选的都还在，再点就交`, async ({
      page,
    }) => {
      if (asks) await ticked(page, { unsaved: waits });
      else {
        await mount(page, { tasks: [] }, waits ? typeUnsaved(page) : undefined);
        await button(page, "开始审阅").click();
      }
      const which = dialog(page).getByLabel("用哪个模型");
      await which.selectOption({ index: 1 });
      if (asks) await tick(page);
      const picked = await which.inputValue();
      await expect(begin(page)).toBeEnabled();
      if (waits) await beginSaving(page);
      await previewBroken(page, true);
      if (waits) await saveNow(page);
      else await begin(page).click();
      const says = dialog(page).getByRole("alert");
      await expect(says).toContainText("AI 没有开始");
      await expect(says).toContainText("没有读到");
      expect(await sent(page, "tasks.start")).toEqual([]);
      if (asks) {
        for (const one of [agreeOf(page), known(page)]) {
          await expect(one).toBeChecked();
        }
      }
      await expect(which).toHaveValue(picked);
      await previewBroken(page, false);
      await begin(page).click();
      await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
    });
  }

  for (const redrawn of waits ? [true, false] : [false]) {
    test(`开始审阅没有要认的，${when}，默认的线路换了账号和通道${redrawn ? "、画面上也换了" : "、页面还不知道"}：不照新的交，说用的模型变了，看过再点才交`, async ({
      page,
    }) => {
      await mount(page, { tasks: [] }, waits ? typeUnsaved(page) : undefined);
      await button(page, "开始审阅").click();
      await expect(begin(page)).toBeEnabled();
      if (waits) await beginSaving(page);
      const swap = () =>
        page.evaluate(() => {
          const { preview } = window.served;
          preview.routes = preview.routes.map((one) => ({
            ...one,
            route: one.route && {
              ...one.route,
              account: "sample-second" as never,
              track: "official_client" as const,
            },
          }));
        });
      if (redrawn) {
        await toTasks(page);
        await swap();
        const before = (await sent(page, "tasks.preview")).length;
        await toReview(page);
        await expect
          .poll(async () => (await sent(page, "tasks.preview")).length)
          .toBeGreaterThan(before);
        await expect(dialog(page)).toContainText("用的模型设置变了");
      } else await swap();
      if (waits) await saveNow(page);
      else await begin(page).click();
      await expect(dialog(page).getByRole("alert")).toContainText(
        "用的模型变了",
      );
      expect(await sent(page, "tasks.start")).toEqual([]);
      await expect(begin(page)).toBeEnabled();
      await expect(dialog(page)).toContainText("用的模型设置变了");
      await begin(page).click();
      await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
      expect((await sent(page, "tasks.start"))[0]!.params.routes).toEqual([]);
    });
  }
}

test("开始审阅没有要认的，在等手头的字存好时只是章数、处数变了，页面还不知道：不拦，照旧交", async ({
  page,
}) => {
  await mount(page, { tasks: [] }, typeUnsaved(page));
  await button(page, "开始审阅").click();
  await beginSaving(page);
  await page.evaluate(() => {
    const { preview } = window.served;
    preview.restored = 3;
    preview.review!.reread = 9;
    preview.review!.updated = 9;
  });
  await saveNow(page);
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
});

test("开始审阅选了只这一次改用，没有要认的，等的时候照设置的那几档变了：用不着它，照旧交选的那一条", async ({
  page,
}) => {
  await mount(page, { tasks: [] }, typeUnsaved(page));
  await button(page, "开始审阅").click();
  await dialog(page).getByLabel("用哪个模型").selectOption({ index: 1 });
  await beginSaving(page);
  await page.evaluate(() => {
    const { preview } = window.served;
    preview.routes = preview.routes.map((one) => ({
      ...one,
      route: one.route && { ...one.route, effort: "low" },
    }));
  });
  await saveNow(page);
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  const [only] = await sent(page, "tasks.start");
  expect(only!.params.routes).not.toEqual([]);
});

test("开始审阅选了只这一次改用，没有要认的，等的时候那一条自己换了通道：不交，说用的模型变了", async ({
  page,
}) => {
  await mount(page, { tasks: [] }, typeUnsaved(page));
  await button(page, "开始审阅").click();
  await dialog(page).getByLabel("用哪个模型").selectOption({ index: 1 });
  await beginSaving(page);
  await page.evaluate(() => {
    const { preview } = window.served;
    preview.others = preview.others.map((one) => ({
      ...one,
      track: "official_client",
    }));
  });
  await saveNow(page);
  await expect(dialog(page).getByRole("alert")).toContainText("用的模型变了");
  expect(await sent(page, "tasks.start")).toEqual([]);
  await begin(page).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  for (const { route } of (await sent(page, "tasks.start"))[0]!.params.routes) {
    expect(route.track).toBe("official_client");
  }
});

test("开始审阅勾好了，正在交以前再问的时候，同一部稿件停下的任务接着做了：问回来一样也不交", async ({
  page,
}) => {
  await ticked(page, {
    tasks: [{ ...HALTED, actions: ["continue"] }],
    unsaved: true,
  });
  await beginSaving(page);
  await page.evaluate(() => window.fake.hold("tasks.preview"));
  await saveAndAsk(page);
  await continueElsewhere(page);
  await releasePreview(page);
  await expect(dialog(page).getByRole("alert")).toContainText(
    "这部稿件停下的任务在别处接着做了",
  );
  expect(await sent(page, "tasks.start")).toEqual([]);
});

for (const broken of [false, true]) {
  test(`开始审阅正在交以前再问的时候换过书库，${broken ? "那一次没读成" : "问回来一样"}：不交，说的是换过书库`, async ({
    page,
  }) => {
    await mount(page, { tasks: [] }, typeUnsaved(page));
    await button(page, "开始审阅").click();
    await beginSaving(page);
    await page.evaluate(() => window.fake.hold("tasks.preview"));
    await saveAndAsk(page);
    await swapping(page, false);
    await swapping(page, true);
    if (broken) await previewBroken(page, true);
    await releasePreview(page);
    const says = dialog(page).getByRole("alert").first();
    await expect(says).toContainText("中间恢复或者合并过备份");
    await expect(dialog(page)).not.toContainText("没有读到");
    expect(await sent(page, "tasks.start")).toEqual([]);
  });
}

test("开始审阅正在交以前再问的时候又打了字：不开始，说还没有存好", async ({
  page,
}) => {
  await mount(page, { tasks: [] });
  await button(page, "开始审阅").click();
  await expect(begin(page)).toBeEnabled();
  await page.evaluate(() => window.fake.hold("tasks.preview"));
  await begin(page).click();
  await expect(dialog(page)).toContainText("正在核对做多少、用哪个模型…");
  await page.evaluate(() =>
    window.app.open(window.fake.books[0]!.summary, "manuscript"),
  );
  await typeUnsaved(page)();
  await toReview(page);
  await releasePreview(page);
  await expect(dialog(page)).toContainText("还有字没有存好，先没有开始");
  expect(await sent(page, "tasks.start")).toEqual([]);
});

/**
 * 全书改动很大。照“重新通读”算的，比沿用多重读几章、多一处恢复、多用一档。`forgets` 是带着选好的去问，
 * 服务就不再说是大改。
 */
const bigChange = (page: Page, forgets = false) =>
  page.evaluate((forgets) => {
    const { preview } = window.served;
    window.fake.on("tasks.preview", ({ request }) => {
      if (request.kind !== "review") throw new Error("不是审阅");
      const book = request.reread === "book";
      const whole = request.range.kind === "book";
      return {
        ...preview,
        routes: book ? preview.routes : preview.routes.slice(0, 1),
        restored: preview.restored && preview.restored + (book ? 1 : 0),
        review: {
          ...preview.review!,
          major: whole && !(forgets && request.reread !== "reuse"),
          reread: book ? 99 : 1,
        },
      };
    });
  }, forgets);
const through = (page: Page) =>
  dialog(page).getByRole("radio", { name: "重新通读全书" });
const keeping = (page: Page) =>
  dialog(page).getByRole("radio", { name: /标明没有复核/ });
const lastAsked = async (page: Page) =>
  (await sent(page, "tasks.preview")).at(-1)!.params.request;
/** 开着的框，两种勾都没打，全书改动很大。 */
const openBig = async (
  page: Page,
  { unsaved = false, forgets = false } = {},
) => {
  await ticked(page, { unsaved });
  await bigChange(page, forgets);
  await toTasks(page);
  await toReview(page);
  await expect(through(page)).toBeVisible();
};

for (const forgets of [false, true]) {
  test(`开始审阅全书改动很大，选了重新通读：框里写的、勾的、交以前核的、交出去的都是它，只交一次${forgets ? "；服务照选好的回答不再说是大改，那一栏也留着" : ""}`, async ({
    page,
  }) => {
    await openBig(page, { forgets });
    const box = dialog(page);
    await expect(box).toContainText("重读 1 章");
    await expect(box).not.toContainText("高档");
    expect(await lastAsked(page)).toMatchObject({ reread: "reuse" });
    await expect(begin(page)).toBeDisabled();
    await through(page).check();
    await expect(box).toContainText("重读 99 章");
    await expect(box).toContainText("高档");
    await expect(through(page)).toBeChecked();
    await tick(page);
    const before = (await sent(page, "tasks.preview")).length;
    await begin(page).click();
    await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
    await expect(box).toHaveCount(0);
    const [only, ...more] = await sent(page, "tasks.start");
    expect(more).toEqual([]);
    expect(only!.params.request).toMatchObject({ reread: "book" });
    expect(only!.params.saw_restored).toBe(true);
    // 交以前只多问了一次，问的就是交的那一个。
    const asked = (await sent(page, "tasks.preview")).slice(before);
    expect(asked.map(({ params }) => params.request)).toEqual([
      only!.params.request,
    ]);
  });
}

test("开始审阅全书改动很大，选了又改选：勾要重新打，改回来也是；交的是最后选的", async ({
  page,
}) => {
  await openBig(page);
  // 还没选的时候打的，选了也不算。
  for (const one of [agreeOf(page), known(page)]) await one.check();
  await expect(begin(page)).toBeDisabled();
  await through(page).check();
  await unticked(page);
  await tick(page);
  await keeping(page).check();
  await expect(dialog(page)).toContainText("重读 1 章");
  await unticked(page);
  await tick(page);
  await through(page).check();
  await expect(dialog(page)).toContainText("重读 99 章");
  await unticked(page);
  await tick(page);
  await keeping(page).check();
  await tick(page);
  await begin(page).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  expect((await sent(page, "tasks.start"))[0]!.params.request).toMatchObject({
    reread: "reuse_unchecked",
  });
});

test("开始审阅全书改动很大，选了以后重问还没回来：那一栏留着，焦点不丢，不能开始", async ({
  page,
}) => {
  await openBig(page);
  await page.evaluate(() => window.fake.hold("tasks.preview"));
  // 有一帧不在了也算。
  await through(page).evaluate((one) => {
    const seen = { gone: false };
    Object.assign(window, { column: seen });
    new MutationObserver(() => {
      seen.gone ||= !one.isConnected;
    }).observe(document.body, { childList: true, subtree: true });
  });
  await through(page).focus();
  await page.keyboard.press("Space");
  await expect.poll(() => lastAsked(page)).toMatchObject({ reread: "book" });
  await expect(through(page)).toBeChecked();
  await expect(through(page)).toBeFocused();
  await expect(begin(page)).toBeDisabled();
  await begin(page).evaluate((button: HTMLButtonElement) => button.click());
  await releasePreview(page);
  await expect(dialog(page)).toContainText("重读 99 章");
  await expect(through(page)).toBeFocused();
  expect(
    await page.evaluate(
      () => (window as unknown as { column: { gone: boolean } }).column.gone,
    ),
  ).toBe(false);
  expect(await sent(page, "tasks.start")).toEqual([]);
});

test("开始审阅全书改动很大，选好也勾好了，服务重启：重问没回来时那一栏和选的都留着；读回来一样的，勾还在，交的还是它", async ({
  page,
}) => {
  await openBig(page);
  await through(page).check();
  await tick(page);
  await page.evaluate(() => window.fake.hold("tasks.preview"));
  const before = (await sent(page, "tasks.preview")).length;
  await page.evaluate(() => window.fake.disconnect());
  // 沿用的和选好的两份都重问。
  await expect
    .poll(async () => (await sent(page, "tasks.preview")).length)
    .toBeGreaterThanOrEqual(before + 2);
  await expect(begin(page)).toBeDisabled();
  await expect(through(page)).toBeVisible();
  await expect(through(page)).toBeChecked();
  await releasePreview(page);
  await expect(begin(page)).toBeEnabled();
  for (const one of [agreeOf(page), known(page)]) {
    await expect(one).toBeChecked();
  }
  await begin(page).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  expect((await sent(page, "tasks.start"))[0]!.params.request).toMatchObject({
    reread: "book",
  });
});

test("开始审阅全书改动很大，选了重新通读再换成不用选的范围：不带过去；换回来要重新选", async ({
  page,
}) => {
  await openBig(page);
  await through(page).check();
  await expect(dialog(page)).toContainText("重读 99 章");
  await dialog(page)
    .getByRole("radio", { name: /只审改动/ })
    .check();
  await expect(through(page)).toHaveCount(0);
  await expect
    .poll(() => lastAsked(page))
    .toMatchObject({ range: { kind: "changes" }, reread: "reuse" });
  await expect(dialog(page)).toContainText("重读 1 章");
  await dialog(page)
    .getByRole("radio", { name: /全书没有改过/ })
    .check();
  await expect(through(page)).toBeVisible();
  await expect(through(page)).not.toBeChecked();
  await expect(begin(page)).toBeDisabled();
  await dialog(page)
    .getByRole("radio", { name: /只审改动/ })
    .check();
  await tick(page);
  await begin(page).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  expect((await sent(page, "tasks.start"))[0]!.params.request).toMatchObject({
    range: { kind: "changes" },
    reread: "reuse",
  });
});

test("开始审阅全书改动很大，照重新通读认过，等手头的字存好时只有通读的那一份变了：不交，重新勾", async ({
  page,
}) => {
  await openBig(page, { unsaved: true });
  await through(page).check();
  await tick(page);
  await beginSaving(page);
  await page.evaluate(() => {
    const { fake, served } = window;
    const { preview } = served;
    fake.on("tasks.preview", ({ request }) => {
      const book = request.kind === "review" && request.reread === "book";
      return {
        ...preview,
        routes: book ? preview.routes : preview.routes.slice(0, 1),
        restored: book ? 7 : 2,
        review: { ...preview.review!, major: true, reread: book ? 99 : 1 },
      };
    });
  });
  await saveNow(page);
  await expect(dialog(page).getByRole("alert")).toContainText(
    CHANGED_WHILE_SAVING,
  );
  expect(await sent(page, "tasks.start")).toEqual([]);
  await expect(through(page)).toBeChecked();
  await unticked(page);
  await tick(page);
  await begin(page).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
});

test("开始审阅交以前那一次查出变了，框里重问又读回原来的：两种勾都作废，不能直接再交", async ({
  page,
}) => {
  await ticked(page);
  await page.evaluate(() => {
    const { fake, served } = window;
    let once = true;
    fake.on("tasks.preview", () => {
      const restored = once ? 7 : 2;
      once = false;
      return { ...served.preview, restored };
    });
  });
  const before = (await sent(page, "tasks.preview")).length;
  await begin(page).click();
  await expect(dialog(page).getByRole("alert")).toContainText(
    CHANGED_WHILE_SAVING,
  );
  await expect
    .poll(async () => (await sent(page, "tasks.preview")).length)
    .toBe(before + 2);
  await expect(agreeOf(page)).toBeEnabled();
  await unticked(page);
  await begin(page).evaluate((button: HTMLButtonElement) => button.click());
  await page.waitForTimeout(200);
  expect(await sent(page, "tasks.start")).toEqual([]);
  await tick(page);
  await begin(page).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
});

for (const got of ["查出变了", "没读成", "读成一样的"] as const) {
  test(`开始审阅交以前那一次${got}，正好又打了字：先说字没存好；存好以后${got === "查出变了" ? "旧勾不算，要重新勾" : "勾还在，照旧交一次"}`, async ({
    page,
  }) => {
    await ticked(page);
    // 只有交以前问的那一次不一样，框里重问的始终是原来的两处。
    await page.evaluate((got) => {
      const { fake, served } = window;
      let once = true;
      fake.on("tasks.preview", () => {
        const first = once;
        once = false;
        if (first && got === "没读成") {
          throw window.failure({
            code: "STORAGE_FAILED",
            reason: { kind: "nothing_written" },
          });
        }
        return {
          ...served.preview,
          restored: first && got === "查出变了" ? 7 : 2,
        };
      });
      fake.hold("tasks.preview");
    }, got);
    await begin(page).click();
    await expect(dialog(page)).toContainText("正在核对做多少、用哪个模型…");
    await page.evaluate(() =>
      window.app.open(window.fake.books[0]!.summary, "manuscript"),
    );
    await typeUnsaved(page)();
    await toReview(page);
    await releasePreview(page);
    await expect(dialog(page)).toContainText("还有字没有存好，先没有开始");
    expect(await sent(page, "tasks.start")).toEqual([]);
    await saveNow(page);
    await expect(page.getByText("已保存", { exact: true })).toBeVisible();
    await expect(agreeOf(page)).toBeEnabled();
    if (got === "查出变了") {
      await unticked(page);
      await begin(page).evaluate((button: HTMLButtonElement) => button.click());
      await page.waitForTimeout(200);
      expect(await sent(page, "tasks.start")).toEqual([]);
      await tick(page);
    } else {
      for (const one of [agreeOf(page), known(page)]) {
        await expect(one).toBeChecked();
      }
    }
    await begin(page).click();
    await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
    await expect(dialog(page)).toHaveCount(0);
    expect(await sent(page, "tasks.start")).toHaveLength(1);
  });
}

test("开始审阅没有要认的，在等手头的字存好时预览变了：不拦，照旧交", async ({
  page,
}) => {
  await mount(page, { tasks: [] }, typeUnsaved(page));
  await button(page, "开始审阅").click();
  await begin(page).click();
  await expect(dialog(page)).toContainText("正在存手头的字…");
  const before = (await sent(page, "tasks.preview")).length;
  await toTasks(page);
  await page.evaluate(() => {
    window.served.preview.review!.reread = 9;
  });
  await toReview(page);
  await expect
    .poll(async () => (await sent(page, "tasks.preview")).length)
    .toBeGreaterThan(before);
  await saveNow(page);
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
});

/** 去任务页接着做这部稿件上停下的任务，再回来。 */
const continueElsewhere = async (page: Page) => {
  await toTasks(page);
  await page
    .locator(".ai7-tasks")
    .getByRole("button", { name: "接着做" })
    .click();
  await expect.poll(() => sent(page, "tasks.change")).toHaveLength(1);
  await toReview(page);
};

test("开始审阅在等手头的字存好时，任务页接着做了同一部稿件停下的任务：不交，说的是接着做，不说成同样的一件", async ({
  page,
}) => {
  await ticked(page, {
    tasks: [{ ...HALTED, actions: ["continue"] }],
    unsaved: true,
  });
  await begin(page).click();
  await expect(dialog(page)).toContainText("正在存手头的字…");
  await continueElsewhere(page);
  await saveNow(page);
  const says = dialog(page).getByRole("alert");
  await expect(says).toContainText("这部稿件停下的任务在别处接着做了");
  await expect(says).not.toContainText("同样的一件");
  expect(await sent(page, "tasks.start")).toEqual([]);
});

test("开始审阅没有要认的，在等手头的字存好时同一部稿件停下的任务接着做了：不拦，照旧交", async ({
  page,
}) => {
  const halted: TaskSummary = { ...HALTED, actions: ["continue"] };
  await mount(page, { tasks: [halted] }, async () => {
    await page.evaluate((summary) => {
      window.served.detail.summary = summary;
    }, halted);
    await typeUnsaved(page)();
  });
  await button(page, "开始审阅").click();
  await begin(page).click();
  await expect(dialog(page)).toContainText("正在存手头的字…");
  await continueElsewhere(page);
  await saveNow(page);
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
});

for (const [what, restored] of [
  ["变了", 7],
  ["一样", 2],
] as const) {
  test(`开始审阅勾好了，服务重启，简报、方案、章和任务都还没读回来：旧的预览不能交，自己先重问；读回来${what}，${restored === 2 ? "勾还在" : "重新勾"}`, async ({
    page,
  }) => {
    await ticked(page);
    const epoch = () =>
      page.evaluate(() => {
        const link = window.app.link.value;
        return link.state === "ready" ? link.epoch : undefined;
      });
    const was = await epoch();
    const before = (await sent(page, "tasks.preview")).length;
    await page.evaluate((restored) => {
      const { fake, served } = window;
      served.preview.restored = restored;
      fake.hold("brief.read");
      fake.hold("review.schemes");
      fake.hold("coverage.chapters");
      fake.hold("tasks.page");
      fake.hold("tasks.preview");
      fake.disconnect();
    }, restored);
    // 已经接上新的那一个进程。
    await expect
      .poll(async () => {
        const now = await epoch();
        return !!now && now !== was;
      })
      .toBe(true);
    await page.waitForTimeout(300);
    await begin(page).evaluate((button: HTMLButtonElement) => button.click());
    await page.waitForTimeout(200);
    expect(await sent(page, "tasks.start")).toEqual([]);
    expect((await sent(page, "tasks.preview")).length).toBeGreaterThan(before);
    await expect(begin(page)).toBeDisabled();
    await page.evaluate(() => {
      window.fake.release("tasks.preview");
      window.fake.release("brief.read");
      window.fake.release("review.schemes");
      window.fake.release("coverage.chapters");
      window.fake.release("tasks.page");
    });
    if (restored === 2) await expect(begin(page)).toBeEnabled();
    else {
      await expect(agreeOf(page)).toBeEnabled();
      await tick(page);
    }
    await begin(page).click();
    await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  });
}

for (const asks of [false, true]) {
  test(`开始审阅选了只这一次改用，等手头的字存好时那一条没有了${asks ? "，有要认的" : ""}：不交，说选的没有了、现在照设置；再点交的是照设置`, async ({
    page,
  }) => {
    if (asks) await ticked(page, { unsaved: true });
    else {
      await mount(page, { tasks: [] }, typeUnsaved(page));
      await button(page, "开始审阅").click();
    }
    const which = dialog(page).getByLabel("用哪个模型");
    await which.selectOption({ index: 1 });
    if (asks) await tick(page);
    await beginSaving(page);
    await page.evaluate(() => {
      const { preview } = window.served;
      preview.others = preview.others.map((one) => ({
        ...one,
        account: "sample-second" as never,
      }));
    });
    await saveNow(page);
    await expect(dialog(page).getByRole("alert")).toContainText(
      "你选的那一条没有了，现在照设置",
    );
    expect(await sent(page, "tasks.start")).toEqual([]);
    await expect(which).toHaveValue("");
    if (asks) await tick(page);
    await begin(page).click();
    await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
    expect((await sent(page, "tasks.start"))[0]!.params.routes).toEqual([]);
  });
}
