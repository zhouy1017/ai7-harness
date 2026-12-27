import { expect, type Page, test } from "@playwright/test";
import type { BriefNow } from "../../src/generated/BriefNow";
import type { ChapterCoverage } from "../../src/generated/ChapterCoverage";
import type { Coverage } from "../../src/generated/Coverage";
import type { CoverageGap } from "../../src/generated/CoverageGap";
import type { CoverageState } from "../../src/generated/CoverageState";
import type { Finding } from "../../src/generated/Finding";
import type { FindingCounts } from "../../src/generated/FindingCounts";
import type { Mark } from "../../src/generated/Mark";
import type { OrderStatus } from "../../src/generated/OrderStatus";
import { FAILURES, REPLIES } from "../../src/generated/replies";
import type { Schemes } from "../../src/generated/Schemes";
import type { ServiceError } from "../../src/generated/ServiceError";
import type { TaskDetail } from "../../src/generated/TaskDetail";
import type { TaskPreview } from "../../src/generated/TaskPreview";
import type { TaskSummary } from "../../src/generated/TaskSummary";
import { gapWords } from "../../src/features/why/words";
import { errorText } from "../../src/shell/errorText";

const BOOK = "first";
const MANUSCRIPT = "first-manuscript";
// 第一段开头：“院子里的桂花开了一半，风一过就落在石阶上。”
const QUOTE = "桂花开了一半";

const sample = <Value>(name: string, which: string): Value =>
  structuredClone(
    REPLIES.find((one) => one.data.name === name && one.which === which)!.data
      .value,
  ) as Value;

const at = (paragraph: string, start: number, end: number) => ({
  paragraph: paragraph as never,
  start,
  end,
});

function finding(
  id: string,
  over: Partial<Finding> & Pick<Finding, "views">,
): Finding {
  const base = sample<{ items: Finding[] }>("findings.page", "every_kind")
    .items[0]!;
  return {
    ...base,
    id: id as never,
    chapter: "c1" as never,
    seen: { at: at("first-p0", 4, 10), quote: QUOTE },
    reason: `理由${id}`,
    fix: null,
    ...over,
  };
}

const landed = (mark: string): Partial<Finding> => ({
  fate: "landed",
  mark: mark as never,
  mark_state: "open",
});

const FINDINGS: Finding[] = [
  finding("f1", { views: ["with_author", "by_chapter"], ...landed("m1") }),
  finding("f2", {
    views: ["by_chapter", "batch"],
    ...landed("m2"),
    seen: { at: at("first-p0", 0, 2), quote: "院子" },
  }),
  finding("f3", {
    views: ["by_chapter"],
    fate: "listed",
    chapter: "c2" as never,
    seen: null,
  }),
];

const COUNTS: FindingCounts = {
  views: [
    { view: "with_author", total: 1, open: 1 },
    { view: "by_chapter", total: 3, open: 2 },
    { view: "batch", total: 1, open: 1 },
  ],
  categories: [],
  fates: [],
  unsourced: 1,
  low: 2,
};

const chapter = (
  id: string | null,
  title: string | null,
  state: CoverageState,
): ChapterCoverage => ({
  chapter: id as never,
  title,
  stages: [
    {
      stage: "close_check",
      unit: "paragraph",
      counts: [{ state, count: 30 }],
    },
  ],
  findings: 1,
  open: id === "c1" ? 2 : 0,
});

const CHAPTERS = [
  chapter(null, null, "checked"),
  chapter("c1", "一　桂花", "checked"),
  chapter("c2", "二　渡口", "unchecked"),
  chapter("c3", "三　信", "changed"),
];

const span = (paragraph: string, from: number, to: number) => ({
  from: { paragraph: paragraph as never, offset: from },
  to: { paragraph: paragraph as never, offset: to },
});

const gap = (over: Partial<CoverageGap>): CoverageGap => ({
  stage: "close_check",
  state: "unchecked",
  chapter: "c2" as never,
  spans: [span("first-p1", 0, 5)],
  why: null,
  task: "t1" as never,
  finding: null,
  mark: null,
  next: "fill",
  ...over,
});

const GAPS = [
  gap({ why: { kind: "same_error" } }),
  gap({ state: "changed", chapter: "c3" as never, task: null }),
  gap({ state: "low", next: "fill_low" }),
];

const COVERAGE_BOOK: Coverage = {
  whole: "kept_unchecked",
  stages: [
    {
      stage: "read",
      unit: "paragraph",
      counts: [
        { state: "checked", count: 40 },
        { state: "changed", count: 7 },
      ],
    },
  ],
  changed: 7,
  collate: 0,
  merged: 0,
  dropped: 0,
};

const task: TaskSummary = {
  ...sample<TaskDetail>("tasks.one", "running").summary,
  task: "t1" as never,
  book: BOOK as never,
  manuscript: MANUSCRIPT as never,
  state: "interrupted",
  group: "needs_editor",
  now: null,
  actions: ["continue", "cancel"],
};

const order = (
  key: string,
  chapterId: string,
  state: OrderStatus["state"],
): OrderStatus => ({
  order: key as never,
  work: "close_check",
  chapter: chapterId as never,
  state,
  why: null,
  stalled: 0,
  steps: { done: 1, total: 2 },
});

const MARK: Mark = {
  id: "m1" as never,
  kind: "comment",
  position: at("first-p0", 4, 10),
  placed: true,
  conflict: null,
  quote: QUOTE,
  replacement: null,
  body: "看一下",
  state: "open",
  source: { from: "editor" } as Mark["source"],
  finding: null,
  round: null,
  bundle: null,
  returned: null,
  replies: 0,
  created_at: 0,
};

const preview = (which: string) => sample<TaskPreview>("tasks.preview", which);

interface Setup {
  tasks: TaskSummary[];
  preview: string;
  standard: boolean;
}

/**
 * 打开整个界面，服务照这里的答，到这本书的审阅页。
 * `arrange` 在去审阅页以前做：改服务的答法，或者先在稿件里动一动。
 */
async function mount(
  page: Page,
  over: Partial<Setup> = {},
  arrange?: () => Promise<unknown>,
) {
  const setup: Setup = {
    tasks: [task],
    preview: "review_again",
    standard: true,
    ...over,
  };
  const detail = sample<TaskDetail>("tasks.one", "done");
  detail.summary = task;
  if (!setup.standard) detail.standard = null;
  const data = {
    setup,
    detail,
    findings: FINDINGS,
    counts: COUNTS,
    chapters: CHAPTERS,
    gaps: GAPS,
    coverage: COVERAGE_BOOK,
    orders: [
      order("check-1", "c1", "done"),
      order("check-2", "c2", "interrupted"),
      order("check-3", "c3", "waiting"),
    ],
    brief: sample<BriefNow>("brief.read", "nothing_written"),
    schemes: sample<Schemes>("review.schemes", "house"),
    preview: preview(setup.preview),
    mark: MARK,
  };
  await page.addInitScript((data) => {
    window.beforeOpen = (fake) => {
      const list = <Item>(items: Item[]) => ({
        items,
        unreadable: [],
        next: null,
      });
      fake.on("findings.page", () => list(data.findings));
      fake.on("findings.counts", () => data.counts);
      fake.on("coverage.chapters", () => list(data.chapters));
      fake.on("coverage.book", () => data.coverage);
      fake.on("coverage.gaps", () => list(data.gaps));
      fake.on("tasks.page", ({ group }) =>
        list(data.setup.tasks.filter((one) => one.group === group)),
      );
      fake.on("tasks.orders", () => list(data.orders));
      fake.on("tasks.one", () => data.detail);
      fake.on("brief.read", () => data.brief);
      fake.on("review.schemes", () => data.schemes);
      fake.on("tasks.preview", ({ request }) => {
        const scope = data.preview.review!;
        const gaps =
          request.kind === "review" && request.range.kind === "gaps" ? 2 : 0;
        return { ...data.preview, review: { ...scope, gaps } };
      });
      fake.on("tasks.start", () => {});
      fake.on("tasks.change", () => {});
      fake.on("brief.set_standard", () => {});
      fake.on("marks.page", () => list([data.mark]));
      fake.on("marks.counts", () => ({
        marks: [],
        unplaced: 0,
        conflicts: 0,
        unreviewed: 0,
      }));
      fake.on("marks.change", () => {
        data.mark.state = "resolved";
      });
      fake.on("manuscript.changes", () => ({ kind: "everything" as const }));
    };
  }, data);
  await page.goto("/tests/support/app.html");
  await expect(page.getByRole("status")).toHaveText("已保存");
  await arrange?.();
  await page.evaluate(() => {
    window.app.showsUnfinished.set(true);
    window.app.go({ page: "review", book: "first" as never });
  });
  await expect(page.locator(".ai7-review")).toBeVisible();
}

const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: true });
const dialog = (page: Page) => page.getByRole("dialog");

/** 交给服务的某一种操作，按先后。 */
const sent = (page: Page, name: string) =>
  page.evaluate(
    (name) =>
      window.fake.calls
        .filter((call) => call.op.name === name)
        .map((call) => ({
          id: call.mode === "write" ? call.write_id : undefined,
          params: "params" in call.op ? (call.op.params as any) : undefined,
        })),
    name,
  );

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
    "审阅标准：轻度规范（AI7 判断的），因为：通篇用旧译名，前后一致。",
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

test("清单分几页的接着读完，一条不丢", async ({ page }) => {
  await mount(page);
  await page.evaluate((all) => {
    window.fake.on("findings.page", ({ after }) => ({
      items: after ? all.slice(1) : all.slice(0, 1),
      unreadable: [],
      next: after ? null : ("2" as never),
    }));
    window.fake.change("findings", "first");
  }, FINDINGS);
  await button(page, "逐章要改的2").click();
  await page.getByRole("button", { name: /这一句 2 条/ }).click();
  await expect(page.locator(".ai7-finding")).toHaveCount(3);
});

test("上次发过、结果不明的，看过说明点了同意才能开始", async ({ page }) => {
  await mount(page, { tasks: [], preview: "sent_before_and_unknown" });
  await button(page, "开始审阅").click();
  const start = dialog(page).getByRole("button", { name: "开始审阅" });
  await expect(dialog(page)).toContainText("15 次以前发出去的，不知道结果");
  await expect(start).toBeDisabled();
  await dialog(page)
    .getByRole("checkbox", { name: /同意重发/ })
    .check();
  await start.click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  const { resend } = (await sent(page, "tasks.start"))[0]!.params;
  expect(resend).toEqual(
    preview("sent_before_and_unknown").unknown.map(({ attempt }) => attempt),
  );
});

test("开始没有回话：不说成功，不自己再发，查结果用原来那一次", async ({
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
  await button(page, "查一下结果").click();
  await expect(box).toBeHidden();
  const [first, second] = await sent(page, "tasks.start");
  expect(second).toEqual(first);
});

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
  await expect(box.getByRole("combobox")).toBeDisabled();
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

test("双击开始只交一次", async ({ page }) => {
  await mount(page, { tasks: [] });
  await button(page, "开始审阅").click();
  await dialog(page).getByRole("button", { name: "开始审阅" }).dblclick();
  await expect(dialog(page)).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(await sent(page, "tasks.start")).toHaveLength(1);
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

const headTitle = (page: Page) =>
  page.getByRole("region", { name: "审阅进度" }).locator("h2");
const chapterList = (page: Page) => page.getByRole("region", { name: "各章" });
const DONE_TASK: TaskSummary = {
  ...task,
  state: "done",
  group: "finished",
  actions: ["see_result"],
};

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
  await expect(chapterList(page)).toContainText(
    "有 1 章读不出来，没有算在里面",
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

const COVERAGE_STATES: [CoverageState, "已查" | "有缺口" | "还没查", string][] =
  [
    ["checked", "已查", "已查"],
    ["updated", "已查", "按改动查过"],
    ["minor_kept", "已查", "只有小改，沿用以前的结果"],
    ["skipped", "已查", "不用查"],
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
  await expect(region).toContainText("已审 4 章");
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
    "各章：已审 4 / 13 章",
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
  await box.getByRole("combobox").selectOption(other.id);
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
  await mount(page, {}, () =>
    page.evaluate((items) => {
      window.fake.on("findings.page", () => ({
        items,
        unreadable: [],
        next: null,
      }));
    }, many),
  );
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
  await retryUntilRead(page, "停在哪一章还没读全");
  await expect(headTitle(page)).toHaveText("已审 1 / 3 章 · 停在《二　渡口》");
});

for (const [name, op, says, tab] of [
  ["批注", "findings.page", "批注没有读全", "批注总览"],
  ["缺口", "coverage.gaps", "缺口没有读全", "覆盖与缺口"],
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
          unreadable: after ? ["b", "c"] : ["a"],
          next: after ? null : ("2" as never),
        }));
      }
    }),
  );
  await expect(page.getByText("有 3 条读不出来")).toBeVisible();
  await button(page, "覆盖与缺口").click();
  await expect(page.getByText("有 3 处缺口读不出来")).toBeVisible();
  await expect(chapterList(page)).toContainText("有 3 章读不出来");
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

const EARLIER: TaskSummary = { ...DONE_TASK, task: "t0" as never };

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
  page.locator(".ai7-failed").filter({ hasText: "审阅任务没有读全" });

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

test("批注、缺口变了：换成新的，旧的不再摆", async ({ page }) => {
  await mount(page);
  await expect(page.getByText("理由f1")).toBeVisible();
  await button(page, "覆盖与缺口").click();
  const rest = page.getByRole("region", { name: "还有缺口的地方" });
  await expect(rest.getByRole("listitem")).toHaveCount(2);
  await page.evaluate(
    ({ findings, gaps }) => {
      const list = <Item>(items: Item[]) => ({
        items,
        unreadable: [],
        next: null,
      });
      window.fake.on("findings.page", () => list(findings));
      window.fake.on("coverage.gaps", () => list(gaps));
      window.fake.change("findings", "first");
    },
    {
      findings: [finding("f9", { views: ["with_author"], ...landed("m9") })],
      gaps: [gap({ state: "refused" })],
    },
  );
  await expect(rest.getByRole("listitem")).toHaveCount(1);
  await expect(rest.locator(".ai7-pill")).toHaveText("服务商没有接受");
  await button(page, "批注总览").click();
  await expect(page.getByText("理由f9")).toBeVisible();
  await expect(page.getByText("理由f1")).toHaveCount(0);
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
