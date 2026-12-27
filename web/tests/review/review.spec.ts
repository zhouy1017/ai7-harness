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
import { REPLIES } from "../../src/generated/replies";
import type { Schemes } from "../../src/generated/Schemes";
import type { TaskDetail } from "../../src/generated/TaskDetail";
import type { TaskPreview } from "../../src/generated/TaskPreview";
import type { TaskSummary } from "../../src/generated/TaskSummary";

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

/** 打开整个界面，服务照这里的答，到这本书的审阅页。 */
async function mount(page: Page, over: Partial<Setup> = {}) {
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
