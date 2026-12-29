// 看着的时候变了、按钮各到哪里去：任务往下走、标准改了、开始被拒绝、换了任务。

import { expect, type Locator, type Page, test } from "@playwright/test";
import type { BriefNow } from "../../src/generated/BriefNow";
import { FAILURES } from "../../src/generated/replies";
import type { ServiceError } from "../../src/generated/ServiceError";
import type { TaskDetail } from "../../src/generated/TaskDetail";
import type { TaskSummary } from "../../src/generated/TaskSummary";
import { gapWords, stoppedWords } from "../../src/features/why/words";
import { errorText } from "../../src/shell/errorText";
import { timeOf } from "../../src/pages/versions/state";
import {
  button,
  chapter,
  chapterList,
  COUNTS,
  dialog,
  EARLIER,
  finding,
  gap,
  head,
  headTitle,
  MANUSCRIPT,
  mount,
  order,
  preview,
  QUOTE,
  sample,
  sent,
  settle,
  task,
  type Trouble,
  visitReview,
} from "./page";

const RUNNING: TaskSummary = {
  ...task,
  task: "t2" as never,
  state: "running",
  group: "running",
  actions: ["cancel"],
  now: { work: "close_check", chapter: "c2" as never, number: 2 },
};

const segment = (page: Page, name: string) =>
  head(page).getByRole("listitem", { name, exact: true });
const change = (
  page: Page,
  area: "tasks" | "rules" | "findings" | "settings",
) =>
  page.evaluate(
    // 设置不分哪本书。
    (area) => window.fake.change(area, area === "settings" ? null : "first"),
    area,
  );
const trouble = (page: Page, over: Partial<Trouble>) =>
  page.evaluate((over) => void Object.assign(window.trouble, over), over);
const unstick = (page: Page) => page.evaluate(() => window.unstick());
const pageNow = (page: Page) =>
  page.evaluate(() => ({ ...window.app.route.value }));

/** 从这时起，页头标题写过的每一句。一闪而过的也在内。 */
const watchTitle = (page: Page) =>
  page.evaluate(() => {
    const titles: string[] = [];
    Object.assign(window, { titles });
    const note = () => {
      const text = document.querySelector(
        '[aria-label="审阅进度"] h2',
      )?.textContent;
      if (text && titles.at(-1) !== text) titles.push(text);
    };
    note();
    new MutationObserver(note).observe(document.querySelector(".ai7-review")!, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });
const titlesSeen = (page: Page) =>
  page.evaluate(() => (window as unknown as { titles: string[] }).titles);

test("正在审哪一章，推到下一章跟着变", async ({ page }) => {
  await mount(page, { tasks: [RUNNING] });
  await expect(headTitle(page)).toHaveText(
    "已审 1 / 3 章 · 正在审《二　渡口》",
  );
  await expect(segment(page, "2　二　渡口 · 在审")).toBeVisible();
  await expect(head(page).getByText("开始审阅")).toHaveCount(0);
  const asked = (await sent(page, "tasks.page")).length;
  await page.evaluate((next) => window.fake.task(next), {
    ...RUNNING,
    now: { ...RUNNING.now!, chapter: "c3" as never, number: 3 },
    changed_at: RUNNING.changed_at + 1,
  });
  await expect(headTitle(page)).toHaveText("已审 1 / 3 章 · 正在审《三　信》");
  await expect(segment(page, "3　三　信 · 在审")).toBeVisible();
  await expect(segment(page, "2　二　渡口 · 还没查")).toBeVisible();
  expect(await sent(page, "tasks.page")).toHaveLength(asked);
});

test("一个在审一个停着：页头说在审的", async ({ page }) => {
  await mount(page, { tasks: [EARLIER, task, RUNNING] });
  await expect(headTitle(page)).toHaveText(
    "已审 1 / 3 章 · 正在审《二　渡口》",
  );
  await expect(button(page, "接着做")).toHaveCount(0);
});

test("只有做完的报告：还没有审过", async ({ page }) => {
  await mount(page, { tasks: [{ ...EARLIER, kind: "report" }] });
  await expect(headTitle(page)).toHaveText("还没有审过 · 共 3 章");
  await expect(button(page, "看结果")).toHaveCount(0);
});

test("停下的原因、到点自动继续、到点没能继续，各说各的", async ({ page }) => {
  const quota = sample<TaskDetail>("tasks.one", "waiting_for_quota").summary;
  const plan = { ...quota.plan!, state: "scheduled" as const, why: null };
  await mount(page, {
    tasks: [
      { ...task, why: { kind: "refused", refusal: "window_exhausted" }, plan },
    ],
  });
  const why = gapWords({ kind: "refused", refusal: "window_exhausted" });
  await expect(head(page)).toContainText(why.what + why.action);
  // 时区照浏览器的，和页面用同一个算法。
  await expect(head(page)).toContainText(
    `到 ${timeOf(plan.continue_at)} 会自动接着审。`,
  );
  const stopped = stoppedWords("too_late");
  await expect(head(page)).not.toContainText(stopped.what);
  await page.evaluate((next) => window.fake.task(next), {
    ...task,
    plan: { ...plan, state: "stopped" as const, why: "too_late" as const },
    changed_at: task.changed_at + 1,
  });
  await expect(head(page)).toContainText(stopped.what + stopped.action);
  await expect(head(page)).not.toContainText("会自动接着审");
});

for (const [press, action, to] of [
  ["改用别的模型", "switch_route", { page: "tasks", task: "t1" }],
  ["看说明，再决定重发", "resend", { page: "tasks", task: "t1" }],
  ["去设置里配模型", "set_up_model", { page: "settings" }],
] as const) {
  test(`页头的“${press}”到该去的地方`, async ({ page }) => {
    await mount(page, { tasks: [{ ...task, actions: [action] }] });
    await head(page).getByRole("button", { name: press }).click();
    await expect.poll(() => pageNow(page)).toEqual(to);
    expect(await sent(page, "tasks.change")).toHaveLength(0);
  });
}

test("页头的“看结果”回到批注总览", async ({ page }) => {
  await mount(page, { tasks: [EARLIER] });
  await button(page, "覆盖与缺口").click();
  await expect(page.getByText("理由f1")).toHaveCount(0);
  await button(page, "看结果").click();
  await expect(page.getByText("理由f1")).toBeVisible();
});

/** 只有这一处缺口，到覆盖页。 */
async function oneGap(page: Page, over: Parameters<typeof gap>[0]) {
  await mount(page, {
    gaps: [gap(over)],
    findings: [
      finding("f1", { views: ["with_author"] }),
      finding("f3", { views: ["by_chapter"], seen: null }),
    ],
  });
  await button(page, "覆盖与缺口").click();
}
const selected = (page: Page) =>
  page.evaluate(() => getSelection()!.toString());

test("缺口的“看这一条”：就地摊开说的那一条，再点收起", async ({ page }) => {
  await oneGap(page, { next: "see_finding", finding: "f3" as never });
  const row = page.getByRole("region", { name: "还有缺口的地方" });
  await button(page, "看这一条").click();
  await expect(row).toContainText("理由f3");
  await expect(row).not.toContainText("理由f1");
  expect(await pageNow(page)).toMatchObject({ page: "review" });
  await button(page, "看这一条").click();
  await expect(row).not.toContainText("理由f3");
});

test("缺口说的那一条已经没有了：照实说", async ({ page }) => {
  await oneGap(page, { next: "see_finding", finding: "gone" as never });
  await button(page, "看这一条").click();
  await expect(page.getByText("这一条已经不在了。")).toBeVisible();
});

test("清单换了，摊开的不会挪到顶上来的另一处", async ({ page }) => {
  const one = gap({ next: "see_finding", finding: "f3" as never });
  const other = gap({
    next: "see_finding",
    finding: "f1" as never,
    chapter: "c3" as never,
  });
  await mount(page, { gaps: [one, other] });
  await button(page, "覆盖与缺口").click();
  await button(page, "看这一条").first().click();
  await expect(page.getByText("理由f3")).toBeVisible();
  await page.evaluate((other) => {
    window.served.gaps = [other];
    window.fake.change("findings", "first");
  }, other);
  await expect(button(page, "看这一条")).toHaveCount(1);
  await expect(page.getByText(/理由f/)).toHaveCount(0);
});

test("缺口的“在稿件里指给它”：到稿件，选中那几个字，右栏摆出位置待确认的", async ({
  page,
}) => {
  await oneGap(page, {
    state: "unplaced",
    next: "place",
    mark: "m1" as never,
    spans: [
      {
        from: { paragraph: "first-p0" as never, offset: 4 },
        to: { paragraph: "first-p0" as never, offset: 10 },
      },
    ],
  });
  await button(page, "在稿件里指给它").click();
  await expect(page.locator(".ai7-editor:visible")).toBeVisible();
  await expect.poll(() => selected(page)).toBe(QUOTE);
  await expect(page.locator(".ai7-marks:visible")).toBeVisible();
  await expect(
    page.getByRole("button", { name: /^位置待确认/ }),
  ).toHaveAttribute("aria-pressed", "true");
  // 稿件页自己也在读附近几段的，先后不定，问过就算。
  await expect
    .poll(async () =>
      (await sent(page, "marks.page")).map(({ params }) => params.which.by),
    )
    .toContain("unplaced");
  // 说的是哪一条，哪一张就选中了。
  await expect(page.locator("#ai7-card-m1")).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

test("缺口的“看发送记录”到那个任务，“去设置里配模型”到设置", async ({
  page,
}) => {
  await mount(page, {
    gaps: [
      gap({ next: "see_sends", task: "t7" as never }),
      gap({ next: "set_up_model", chapter: "c3" as never }),
    ],
  });
  const rest = page.getByRole("region", { name: "还有缺口的地方" });
  await button(page, "覆盖与缺口").click();
  await rest.getByRole("button", { name: "看发送记录" }).click();
  await expect.poll(() => pageNow(page)).toEqual({ page: "tasks", task: "t7" });
  await visitReview(page);
  await rest.getByRole("button", { name: "去设置里配模型" }).click();
  await expect.poll(() => pageNow(page)).toEqual({ page: "settings" });
});

const spot = (paragraph: string, offset: number) => ({
  paragraph: paragraph as never,
  offset,
});

test("缺口的“看原文”选中写的那几个字；跨段的选到头一段末尾", async ({
  page,
}) => {
  await oneGap(page, {
    spans: [
      { from: spot("first-p1", 2), to: spot("first-p1", 5) },
      { from: spot("first-p2", 8), to: spot("first-p4", 3) },
    ],
  });
  // 第二段：“他把信又看了一遍，……”。
  await button(page, "看原文 1").click();
  await expect.poll(() => selected(page)).toBe("信又看");
  await visitReview(page);
  // 第三段：“‘明天还来吗？’她站在门口问。河水比去年浅，船要绕到对岸才能靠。”
  await button(page, "看原文 2").click();
  await expect
    .poll(() => selected(page))
    .toBe("她站在门口问。河水比去年浅，船要绕到对岸才能靠。");
});

const BY_EDITOR = sample<BriefNow>("brief.read", "standard_by_editor");
const line = (page: Page) => page.getByRole("button", { name: /^审阅标准/ });
const form = (page: Page) => page.getByRole("form", { name: "改审阅标准" });

test("交还给 AI7：交的是空的，依据是读到的那一版；以后不再写是你定的", async ({
  page,
}) => {
  await mount(page, { brief: BY_EDITOR });
  // 读到以后又改过一次：交的要是新读到的版本号。
  await change(page, "rules");
  await settle(page);
  await line(page).click();
  await page.evaluate(
    (empty) => {
      window.fake.on("brief.set_standard", () => {
        window.served.brief = empty;
      });
      window.fake.touches("brief.set_standard", () => [["rules", "first"]]);
    },
    sample<BriefNow>("brief.read", "nothing_written"),
  );
  await button(page, "不用我定的，下次由 AI7 判断").click();
  // 去掉以后要重新定一遍，先问一句。
  await button(page, "不用我定的").click();
  await expect(form(page)).toHaveCount(0);
  expect((await sent(page, "brief.set_standard"))[0]!.params).toEqual({
    manuscript: MANUSCRIPT,
    base: 2,
    standard: null,
  });
  // 开工时记下的那一份，说清是这一次的。
  await expect(line(page)).toHaveText(/^审阅标准：这一次照的是轻度规范/);
  await expect(line(page)).toContainText("以后的还没有定，下次开工先定。");
  await line(page).click();
  await expect(button(page, "不用我定的，下次由 AI7 判断")).toHaveCount(0);
});

test("存下以后又变了：再点开摆的是现在的那一档，不是上回选过的", async ({
  page,
}) => {
  await mount(page);
  await savesStandard(page);
  await line(page).click();
  await form(page).getByRole("combobox").selectOption("contemporary");
  await button(page, "存下").click();
  await expect(line(page)).toContainText("当代标准（你定的）");
  await page.evaluate(() => {
    window.served.brief.brief.standard!.book.level = "original";
    window.fake.change("rules", "first");
  });
  await expect(line(page)).toContainText("原貌保留（你定的）");
  await line(page).click();
  await expect(form(page).getByRole("combobox")).toHaveValue("original");
});

test("简报和任务里都没有标准：说还没有定，照样能自己定一档", async ({
  page,
}) => {
  await mount(page, { standard: false });
  await expect(line(page)).toHaveText("审阅标准还没有定下来，开工以后先定。");
  await line(page).click();
  await form(page).getByRole("combobox").selectOption("original");
  await button(page, "存下").click();
  await expect.poll(() => sent(page, "brief.set_standard")).toHaveLength(1);
  expect((await sent(page, "brief.set_standard"))[0]!.params).toMatchObject({
    base: 1,
    standard: { parts: [], book: { level: "original", set_by: "editor" } },
  });
});

test("标准没核对成时选了一档：不能存，选的还在，重试成了照新的版本号存", async ({
  page,
}) => {
  await mount(page, { brief: BY_EDITOR });
  await line(page).click();
  await trouble(page, { broken: ["brief.read"] });
  await change(page, "rules");
  await expect(head(page)).toContainText("审阅标准没有核对成");
  await form(page).getByRole("combobox").selectOption("original");
  await expect(button(page, "存下")).toBeDisabled();
  await trouble(page, { broken: [] });
  await button(page, "再试一次").click();
  await expect(button(page, "存下")).toBeEnabled();
  await expect(form(page).getByRole("combobox")).toHaveValue("original");
  await button(page, "存下").click();
  await expect.poll(() => sent(page, "brief.set_standard")).toHaveLength(1);
  expect((await sent(page, "brief.set_standard"))[0]!.params).toMatchObject({
    base: 2,
    standard: { book: { level: "original" } },
  });
});

/** 存标准：服务记下来，说规则变了；以后算的预览写的也是新的。 */
const savesStandard = (page: Page) =>
  page.evaluate(() => {
    window.fake.on("brief.set_standard", ({ standard }) => {
      const { served } = window;
      served.brief.brief.standard = standard;
      served.preview.review!.standard = standard && {
        level: standard.book.level,
        set_by: standard.book.set_by,
      };
    });
    window.fake.touches("brief.set_standard", () => [["rules", "first"]]);
  });

test("确认框开着时在页头改了标准：重算回来以前不能开始，两处写的一样", async ({
  page,
}) => {
  await mount(page);
  await savesStandard(page);
  await button(page, "开始审阅").click();
  const box = dialog(page);
  const start = box.getByRole("button", { name: "开始审阅" });
  await expect(box).toContainText("审阅标准：轻度规范");
  await expect(start).toBeEnabled();

  await trouble(page, { stuck: ["tasks.preview"] });
  await line(page).click();
  await form(page).getByRole("combobox").selectOption("contemporary");
  await button(page, "存下").click();
  await expect(line(page)).toContainText("当代标准（你定的）");
  await expect(box).toContainText("正在算这一次要做多少…");
  await expect(box).not.toContainText("轻度规范");
  await expect(start).toBeDisabled();
  await unstick(page);
  await expect(box).toContainText("审阅标准：当代标准（你定的）");
  await expect(start).toBeEnabled();
});

test("存标准刚办成、页头还没换过来的那一刻，也不能照旧的开始", async ({
  page,
}) => {
  await mount(page);
  await savesStandard(page);
  await button(page, "开始审阅").click();
  const start = dialog(page).getByRole("button", { name: "开始审阅" });
  await expect(start).toBeEnabled();
  await trouble(page, { stuck: ["tasks.preview", "brief.read"] });
  await line(page).click();
  await form(page).getByRole("combobox").selectOption("contemporary");
  await button(page, "存下").click();
  await expect(form(page)).toHaveCount(0);
  await expect(start).toBeDisabled();
});

for (const area of ["rules", "settings", "tasks", "findings"] as const) {
  test(`确认框开着时别处变了（${area}）：重问，回来以前不能开始`, async ({
    page,
  }) => {
    await mount(page);
    await button(page, "开始审阅").click();
    const start = dialog(page).getByRole("button", { name: "开始审阅" });
    await expect(start).toBeEnabled();
    await trouble(page, { stuck: ["tasks.preview"] });
    await page.evaluate(() => {
      const { served } = window;
      served.preview.review!.updated = 9;
      served.tasks[0]!.gaps += 1;
    });
    await change(page, area);
    await expect(start).toBeDisabled();
    await expect(dialog(page)).not.toContainText("按改动更新");
    await unstick(page);
    await expect(dialog(page)).toContainText("按改动更新 9 章");
    await expect(start).toBeEnabled();
  });
}

test("确认框开着时别的任务走了一步：不为它重算，照样能开始", async ({
  page,
}) => {
  await mount(page);
  await button(page, "开始审阅").click();
  const start = dialog(page).getByRole("button", { name: "开始审阅" });
  await expect(start).toBeEnabled();
  const asked = (await sent(page, "tasks.preview")).length;
  await page.evaluate(
    (other) => {
      window.served.tasks.push(other);
      window.fake.change("tasks", "first");
    },
    { ...RUNNING, kind: "report" as const },
  );
  await settle(page);
  expect((await sent(page, "tasks.page")).length).toBeGreaterThan(3);
  expect(await sent(page, "tasks.preview")).toHaveLength(asked);
  await expect(start).toBeEnabled();
});

test("确认框开着去了稿件再回来：重问，回来以前不能照走以前的开始", async ({
  page,
}) => {
  await mount(page);
  await button(page, "开始审阅").click();
  const start = dialog(page).getByRole("button", { name: "开始审阅" });
  await expect(start).toBeEnabled();
  await page.evaluate(() => {
    window.app.go({ page: "manuscript", book: "first" as never });
  });
  await expect(page.locator(".ai7-editor:visible")).toBeVisible();
  await trouble(page, { stuck: ["tasks.preview"] });
  await visitReview(page);
  await expect(dialog(page)).toBeVisible();
  await expect(start).toBeDisabled();
  await unstick(page);
  await expect(start).toBeEnabled();
});

for (const [kind, sampled, pick, given] of [
  [
    "choose_reread",
    "review_after_a_big_change",
    async (page: Page) =>
      dialog(page)
        .getByRole("radio", { name: /重新通读全书/ })
        .check(),
    { request: { reread: "book" }, resend: [] },
  ],
  [
    "resend_unconfirmed",
    "sent_before_and_unknown",
    async (page: Page) =>
      dialog(page)
        .getByRole("checkbox", { name: /同意重发/ })
        .check(),
    {
      request: { reread: "reuse" },
      resend: preview("sent_before_and_unknown").unknown.map(
        ({ attempt }) => attempt,
      ),
    },
  ],
] as const) {
  test(`开始被拒绝（${kind}）：重算，把要选的摆出来，选了再开始`, async ({
    page,
  }) => {
    await mount(page, { tasks: [] });
    await button(page, "开始审阅").click();
    const start = dialog(page).getByRole("button", { name: "开始审阅" });
    await expect(start).toBeEnabled();
    // 算完以后稿件又变了，页面还没有听说：服务照现在的拒绝。
    await page.evaluate(
      ({ kind, now }) => {
        window.served.preview = now;
        window.fake.on("tasks.start", () => {
          window.fake.on("tasks.start", () => {});
          throw window.fake.refusal("TASK_REFUSED", kind);
        });
      },
      { kind, now: preview(sampled) },
    );
    await start.click();
    const refused = FAILURES.find(
      (one) => one.code === "TASK_REFUSED" && one.reason.kind === kind,
    ) as unknown as ServiceError;
    await expect(page.getByText(errorText(refused).what)).toBeVisible();
    await expect(start).toBeDisabled();
    await pick(page);
    await start.click();
    await expect.poll(() => sent(page, "tasks.start")).toHaveLength(2);
    expect((await sent(page, "tasks.start"))[1]!.params).toMatchObject(given);
    await expect(dialog(page)).toHaveCount(0);
  });
}

test("补查缺口不摆“全部重读”；在别的范围里勾过的不算", async ({ page }) => {
  await mount(page);
  await button(page, "开始审阅").click();
  const box = dialog(page);
  const everything = box.getByRole("checkbox", { name: /全部重读/ });
  await everything.check();
  await box.getByRole("radio", { name: /补查缺口/ }).check();
  await expect(box).toContainText("补 2 处缺口");
  await expect(everything).toHaveCount(0);
  await box.getByRole("button", { name: "开始补查" }).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  expect((await sent(page, "tasks.start"))[0]!.params.request.reread).toBe(
    "reuse",
  );
});

test("重发清单换成条数一样的另一份：原来的同意作废，重新勾了才能开始", async ({
  page,
}) => {
  await mount(page, { tasks: [], preview: "sent_before_and_unknown" });
  await button(page, "开始审阅").click();
  const box = dialog(page);
  const start = box.getByRole("button", { name: "开始审阅" });
  const agree = box.getByRole("checkbox", { name: /同意重发/ });
  await agree.check();
  await expect(start).toBeEnabled();
  // 只有一次换了，别的都还是看过的。
  const now = await page.evaluate(() => {
    const { unknown } = window.served.preview;
    unknown.at(-1)!.attempt = "another-attempt" as never;
    window.fake.change("findings", "first");
    return unknown.map(({ attempt }) => attempt);
  });
  await expect(agree).not.toBeChecked();
  await expect(box).toContainText(`有 ${now.length} 次以前发出去的`);
  await expect(start).toBeDisabled();
  await agree.check();
  await start.click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  expect((await sent(page, "tasks.start"))[0]!.params.resend).toEqual(now);
});

test("框里每换一样，要做多少就照换过的重算；开始时交的就是最后算的那一份", async ({
  page,
}) => {
  await mount(page, {
    tasks: [],
    schemes: sample("review.schemes", "chosen_here"),
  });
  const last = async () =>
    (await sent(page, "tasks.preview")).at(-1)!.params as {
      manuscript: string;
      request: object;
    };
  await button(page, "开始审阅").click();
  const box = dialog(page);
  const start = box.getByRole("button", { name: "开始审阅" });
  await expect(start).toBeEnabled();
  const scheme = await page.evaluate(() => {
    const { schemes, current } = window.served.schemes;
    return schemes.find(({ id }) => id !== current)!.id;
  });
  await box.getByRole("combobox", { name: /^审阅方案/ }).selectOption(scheme);
  await expect
    .poll(async () => (await last()).request)
    .toEqual({
      kind: "review",
      range: { kind: "book" },
      scheme,
      reread: "reuse",
    });
  await box.getByRole("radio", { name: /所选章/ }).check();
  await box.getByRole("checkbox", { name: "三　信" }).check();
  await box.getByRole("checkbox", { name: /全部重读/ }).check();
  await expect(start).toBeEnabled();
  const seen = await last();
  expect(seen).toEqual({
    manuscript: MANUSCRIPT,
    request: {
      kind: "review",
      range: { kind: "chapters", chapters: ["c3"] },
      scheme,
      reread: "everything",
    },
  });
  await start.click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  const { manuscript, request } = (await sent(page, "tasks.start"))[0]!.params;
  expect({ manuscript, request }).toEqual(seen);
});

/** 从一处缺口点开的框：只补第二章里还没查的。 */
const openOneGap = async (page: Page) => {
  await button(page, "覆盖与缺口").click();
  await page
    .getByRole("region", { name: "还有缺口的地方" })
    .getByRole("button", { name: "补查这一部分" })
    .click();
};
const openWhole = (page: Page) => button(page, "开始审阅").click();
const range = (name: RegExp) => (box: Locator) =>
  box.getByRole("radio", { name }).check();
const tick = (name: string | RegExp) => (box: Locator) =>
  box.getByRole("checkbox", { name }).check();
const untick = (name: string | RegExp) => (box: Locator) =>
  box.getByRole("checkbox", { name }).uncheck();
const wholeBook = { kind: "book" };

/**
 * 换过来又换回去：前面选过、现在不摆着的，一样也不带。`shows` 是走完以后框里勾着的，一样不多；
 * `of` 和 `reread` 是照它该交的范围，和旧结果怎么办。
 */
for (const [name, open, steps, shows, of, reread] of [
  [
    "勾过一章，换回全书",
    openWhole,
    [range(/所选章/), tick("三　信"), range(/全书/)],
    [/^全书/],
    wholeBook,
    "reuse",
  ],
  [
    "勾过一章，换成只审改动",
    openWhole,
    [range(/所选章/), tick("三　信"), range(/只审改动/)],
    [/^只审改动/],
    { kind: "changes" },
    "reuse",
  ],
  [
    "勾过一章，换成补查缺口",
    openWhole,
    [range(/所选章/), tick("三　信"), range(/补查缺口/)],
    [/^补查缺口/],
    { kind: "gaps", chapters: [], states: [] },
    "reuse",
  ],
  [
    "勾了三章，去掉一章",
    openWhole,
    [
      range(/所选章/),
      tick("一　桂花"),
      tick("二　渡口"),
      tick("三　信"),
      untick("二　渡口"),
    ],
    [/^所选章/, /^一\s桂花/, /^三\s信/],
    { kind: "chapters", chapters: ["c1", "c3"] },
    "reuse",
  ],
  [
    "从一处缺口点开，换成全书",
    openOneGap,
    [range(/全书/)],
    [/^全书/],
    wholeBook,
    "reuse",
  ],
  [
    "从一处缺口点开，勾了别的章又换回补查",
    openOneGap,
    [range(/所选章/), tick("三　信"), range(/补查缺口/)],
    [/^补查缺口/],
    { kind: "gaps", chapters: ["c2"], states: ["unchecked"] },
    "reuse",
  ],
  [
    "看过续审，换回全书",
    openWhole,
    [range(/续审/), range(/全书/)],
    [/^全书/],
    wholeBook,
    "reuse",
  ],
  [
    "勾了全部重读又去掉",
    openWhole,
    [tick(/全部重读/), untick(/全部重读/)],
    [/^全书/],
    wholeBook,
    "reuse",
  ],
  [
    "大改时选了沿用，又勾全部重读",
    openWhole,
    [range(/标明没有复核/), tick(/全部重读/)],
    [/^全书/, /^全部重读/],
    wholeBook,
    "everything",
  ],
  [
    "大改时选了沿用，勾了全部重读又去掉",
    openWhole,
    [range(/标明没有复核/), tick(/全部重读/), untick(/全部重读/)],
    [/^全书/, /^沿用以前的/],
    wholeBook,
    "reuse_unchecked",
  ],
  [
    "大改时选了重新通读，又改选沿用",
    openWhole,
    [range(/重新通读全书/), range(/标明没有复核/)],
    [/^全书/, /^沿用以前的/],
    wholeBook,
    "reuse_unchecked",
  ],
  [
    "大改时选了沿用，换成用不着选的所选章",
    openWhole,
    [range(/标明没有复核/), range(/所选章/), tick("三　信")],
    [/^所选章/, /^三\s信/],
    { kind: "chapters", chapters: ["c3"] },
    "reuse",
  ],
] as const) {
  test(`框里${name}：算的、交的都是现在勾着的`, async ({ page }) => {
    const big = name.startsWith("大改");
    await mount(page);
    // 大改的时候，只有全书要选怎么办，所选章不要。
    await page.evaluate((big) => {
      const { preview } = window.served;
      const scope = preview.review!;
      window.fake.on("tasks.preview", ({ request }) => {
        const whole =
          request.kind === "review" && request.range.kind === "book";
        return { ...preview, review: { ...scope, major: big && whole } };
      });
    }, big);
    await open(page);
    const box = dialog(page);
    for (const step of steps) await step(box);
    await expect(box.locator("label:has(input:checked)")).toHaveText([
      ...shows,
    ]);
    const asked = async () =>
      (await sent(page, "tasks.preview")).at(-1)!.params.request;
    // 大改怎么办是看了要做多少才选的，算的时候还没有它。
    await expect.poll(asked).toMatchObject({
      range: of,
      reread: reread === "reuse_unchecked" ? "reuse" : reread,
    });
    const seen = await asked();
    await box.getByRole("button", { name: /^开始(审阅|补查)$/ }).click();
    await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
    expect((await sent(page, "tasks.start"))[0]!.params.request).toEqual({
      ...seen,
      reread,
    });
  });
}

test("确认框开着“全书”，再点一处缺口的补查：换成只补那一处，不接着开全书", async ({
  page,
}) => {
  await mount(page);
  await button(page, "开始审阅").click();
  await expect(
    dialog(page).getByRole("button", { name: "开始审阅" }),
  ).toBeEnabled();
  await button(page, "覆盖与缺口").click();
  const rest = page.getByRole("region", { name: "还有缺口的地方" });
  await rest.getByRole("button", { name: "补查这一部分" }).click();
  await expect(dialog(page)).toContainText("只补《二　渡口》");
  await dialog(page).getByRole("button", { name: "开始补查" }).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  // 开着的是一处缺口，点另一处，也要换过去。
  await rest.getByRole("button", { name: "复核把握不大的" }).click();
  await expect(dialog(page)).toContainText("只补《二　渡口》");
  await page
    .getByRole("region", { name: "改动以后没查的段落" })
    .getByRole("button", { name: "补查这一部分" })
    .click();
  await expect(dialog(page)).toContainText("只补《三　信》");
  await dialog(page).getByRole("button", { name: "开始补查" }).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(2);
  const ranges = (await sent(page, "tasks.start")).map(
    ({ params }) => params.request.range,
  );
  expect(ranges).toEqual([
    { kind: "gaps", chapters: ["c2"], states: ["unchecked"] },
    { kind: "gaps", chapters: ["c3"], states: ["changed"] },
  ]);
});

test("批注、缺口和条数都是要全部，一样也不筛：少读了页面自己不知道", async ({
  page,
}) => {
  await mount(page, { trouble: { paged: ["findings.page", "coverage.gaps"] } });
  await button(page, "覆盖与缺口").click();
  await expect(page.getByText("复核把握不大的")).toBeVisible();
  const asked = async (name: string) =>
    (await sent(page, name)).map(({ params }) => params);
  const everything = {
    manuscript: MANUSCRIPT,
    view: null,
    filter: {
      ids: [],
      chapters: [],
      categories: [],
      sureness: [],
      fates: [],
      states: [],
      origins: [],
      task: null,
      low: null,
    },
  };
  expect(await asked("findings.page")).toEqual([
    { ...everything, after: null },
    { ...everything, after: "2" },
    { ...everything, after: "3" },
  ]);
  const gaps = { manuscript: MANUSCRIPT, task: null, states: [] };
  expect(await asked("coverage.gaps")).toEqual([
    { ...gaps, after: null },
    { ...gaps, after: "2" },
    { ...gaps, after: "3" },
  ]);
  for (const params of await asked("findings.counts")) {
    expect(params).toEqual({ manuscript: MANUSCRIPT, task: null });
  }
});

test("前面有做完但有缺口的章：停在的是它后面真没做完的那一章", async ({
  page,
}) => {
  await mount(page, {
    orders: [
      order("n1", "c1", "done"),
      order("n2", "c2", "done_with_gaps"),
      order("n3", "c3", "interrupted"),
    ],
  });
  await expect(headTitle(page)).toHaveText("已审 1 / 3 章 · 停在《三　信》");
  await expect(segment(page, "3　三　信 · 停在这里")).toBeVisible();
});

test("工单里有一步读不出来，后来又没核对成：不说上一次看是停在哪一章", async ({
  page,
}) => {
  await mount(page, { trouble: { lost: ["tasks.orders"] } });
  await expect(head(page)).toContainText("说不准停在哪一章");
  await trouble(page, { broken: ["tasks.orders"] });
  await change(page, "tasks");
  await expect(head(page)).toContainText("停在哪一章没有核对成");
  await expect(headTitle(page)).toHaveText("已审 1 / 3 章 · 停下了");
});

test("书换成了另一部稿件，它的后面一页还没到：不摆上一部的各章", async ({
  page,
}) => {
  await mount(page);
  await button(page, "覆盖与缺口").click();
  const list = chapterList(page);
  await expect(list).toContainText("各章：已审 1 / 3 章");
  await trouble(page, {
    paged: ["coverage.chapters"],
    stuck: ["coverage.chapters+"],
  });
  await page.evaluate(
    (chapters) => {
      window.served.chapters = chapters;
      const { book } = window.app.session("first" as never)!;
      book.set({ ...book.value, manuscript: "another" as never });
    },
    [chapter("n1", "新一", "checked"), chapter("n2", "新二", "checked")],
  );
  await expect(list).toContainText("各章还在读，读到的 1 章里已审 1 章");
  await expect(list).toContainText("新一");
  await expect(list).not.toContainText("桂花");
  await unstick(page);
  await expect(list).toContainText("各章：已审 2 / 2 章");
});

test("头一次审：没有旧结果，不摆“全部重读”", async ({ page }) => {
  await mount(page, { tasks: [], preview: "first_review" });
  await button(page, "开始审阅").click();
  await expect(dialog(page)).toContainText("这本书还没有审过");
  await expect(
    dialog(page).getByRole("checkbox", { name: /全部重读/ }),
  ).toHaveCount(0);
});

test("选过的章、选过的方案后来没有了：不交看不见的", async ({ page }) => {
  await mount(page, {
    tasks: [],
    schemes: sample("review.schemes", "chosen_here"),
  });
  await button(page, "开始审阅").click();
  const box = dialog(page);
  await box
    .getByRole("combobox", { name: /^审阅方案/ })
    .selectOption({ index: 0 });
  await box.getByRole("radio", { name: /所选章/ }).check();
  await box.getByRole("checkbox", { name: "二　渡口" }).check();
  await box.getByRole("checkbox", { name: "三　信" }).check();
  const current = await page.evaluate(() => {
    const { served } = window;
    served.chapters = served.chapters.filter(({ chapter }) => chapter !== "c3");
    served.schemes.schemes = served.schemes.schemes.slice(1);
    window.fake.change("findings", "first");
    window.fake.change("settings", null);
    return served.schemes.current;
  });
  await expect(box.getByRole("checkbox", { name: "三　信" })).toHaveCount(0);
  await expect(box.getByRole("combobox", { name: /^审阅方案/ })).toHaveValue(
    current,
  );
  await box.getByRole("button", { name: "开始审阅" }).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  expect((await sent(page, "tasks.start"))[0]!.params.request).toMatchObject({
    scheme: current,
    range: { kind: "chapters", chapters: ["c2"] },
  });
});

/** 停下的换成了另一个任务，它停在第三章。 */
const switchTask = (page: Page) =>
  page.evaluate(
    ({ next, orders }) => {
      window.served.tasks = [next];
      window.served.orders = orders;
      window.fake.change("tasks", "first");
    },
    {
      next: { ...task, task: "t9" as never },
      orders: [order("n1", "c1", "done"), order("n2", "c3", "interrupted")],
    },
  );

for (const [name, stuck] of [
  ["头一页", "tasks.orders"],
  ["第二页", "tasks.orders+"],
] as const) {
  test(`换了一个停下的任务，它的工单${name}还没到：上一个的停在哪一章先清掉`, async ({
    page,
  }) => {
    await mount(page);
    await expect(headTitle(page)).toHaveText(
      "已审 1 / 3 章 · 停在《二　渡口》",
    );
    await trouble(page, { paged: ["tasks.orders"], stuck: [stuck] });
    await switchTask(page);
    await expect(headTitle(page)).toHaveText("已审 1 / 3 章 · 停下了");
    await settle(page);
    await expect(headTitle(page)).toHaveText("已审 1 / 3 章 · 停下了");
    await expect(
      head(page).getByRole("listitem", { name: /停在这里/ }),
    ).toHaveCount(0);
    await unstick(page);
    await expect(headTitle(page)).toHaveText("已审 1 / 3 章 · 停在《三　信》");
    await expect(segment(page, "3　三　信 · 停在这里")).toBeVisible();
  });
}

test("正问着要不要取消，换成了另一个任务：不接着问", async ({ page }) => {
  await mount(page);
  await button(page, "取消任务").click();
  await expect(button(page, "确定取消任务")).toBeVisible();
  await switchTask(page);
  await expect(headTitle(page)).toHaveText("已审 1 / 3 章 · 停在《三　信》");
  await expect(button(page, "确定取消任务")).toHaveCount(0);
});

test("读到第三页才断：前两页照摆，再试一次从断的那一页接着读", async ({
  page,
}) => {
  await mount(page, {
    trouble: { paged: ["findings.page"], broken: ["findings.page++"] },
  });
  await button(page, "逐章要改的2").click();
  const both = page.getByRole("button", { name: /这一句 2 条/ });
  await expect(both).toBeVisible();
  await expect(page.getByText("批注没有读全")).toBeVisible();
  await expect(page.getByText("理由f3")).toHaveCount(0);
  await trouble(page, { broken: [] });
  await button(page, "再试一次").click();
  await expect(page.getByText("理由f3")).toBeVisible();
  await expect(both).toBeVisible();
  await expect(page.getByText("批注没有读全")).toHaveCount(0);
  expect(
    (await sent(page, "findings.page")).map(({ params }) => params.after),
  ).toEqual([null, "2", "3", "3"]);
});

for (const [name, stuck, says] of [
  ["头一页", "findings.page", "正在读批注…"],
  ["第二页", "findings.page+", "批注还在往下读…"],
] as const) {
  test(`${name}还没回来就去了稿件，人不在的时候才回来：再回来接着读完，一条不丢`, async ({
    page,
  }) => {
    await mount(page, {
      trouble: { paged: ["findings.page"], stuck: [stuck] },
    });
    await button(page, "逐章要改的2").click();
    await expect(page.getByText(says)).toBeVisible();
    await page.evaluate(() =>
      window.app.go({ page: "manuscript", book: "first" as never }),
    );
    await expect(page.locator(".ai7-editor:visible")).toBeVisible();
    const asked = async () => (await sent(page, "findings.page")).length;
    const before = await asked();
    await unstick(page);
    await settle(page);
    // 扣着的那一次这时才到服务手里。收起来的页不接着问下一页。
    expect(await asked()).toBe(before + 1);
    await visitReview(page);
    await page.getByRole("button", { name: /这一句 2 条/ }).click();
    await expect(page.locator(".ai7-finding")).toHaveText([
      /理由f1/,
      /理由f2/,
      /理由f3/,
    ]);
    await expect(page.getByText(says)).toHaveCount(0);
  });
}

test("审阅页刚隐藏就收到第二页：回来之前不追问第三页", async ({ page }) => {
  await mount(page, {
    trouble: { paged: ["findings.page"], stuck: ["findings.page+"] },
  });
  await button(page, "逐章要改的2").click();
  await expect(page.getByText("批注还在往下读…")).toBeVisible();
  await settle(page);
  const cursors = async () =>
    (await sent(page, "findings.page")).map(({ params }) => params.after);
  expect(await cursors()).toEqual([null]);
  // 刚收起就放行已在途的应答，不能等到下一帧才检查。
  await page.evaluate(() => {
    const sheet = document.querySelector<HTMLElement>(
      ".ai7-page:has(.ai7-review)",
    )!;
    const hidden = new MutationObserver(() => {
      if (!sheet.hidden) return;
      hidden.disconnect();
      window.unstick();
    });
    hidden.observe(sheet, { attributes: true, attributeFilter: ["hidden"] });
    window.app.go({ page: "manuscript", book: "first" as never });
  });
  await expect(page.locator(".ai7-editor:visible")).toBeVisible();
  await settle(page);
  expect(await cursors()).toEqual([null, "2"]);
  await visitReview(page);
  await page.getByRole("button", { name: /这一句 2 条/ }).click();
  await expect(page.locator(".ai7-finding")).toHaveText([
    /理由f1/,
    /理由f2/,
    /理由f3/,
  ]);
  expect(await cursors()).toEqual([null, "2", "2", "3"]);
});

test("往下读的途中变了：不把两份拼在一起，通知没有到也自己从头再读", async ({
  page,
}) => {
  await mount(page, {
    trouble: { paged: ["coverage.chapters"], stuck: ["coverage.chapters+"] },
  });
  await expect(headTitle(page)).toContainText("各章还在读，读到的 1 章里");
  // 第二页回来时已经是另一份了，说“变了”的通知还没有到。
  await page.evaluate(() => {
    window.served.chapters = window.served.chapters.slice(2);
    window.fake.change("findings", "first", false);
  });
  await unstick(page);
  await expect(headTitle(page)).toHaveText("已审 0 / 2 章 · 停在《二　渡口》");
  await change(page, "findings");
  await settle(page);
  await expect(headTitle(page)).toHaveText("已审 0 / 2 章 · 停在《二　渡口》");
});

for (const late of ["running", "needs_editor", "finished"] as const) {
  test(`任务换了组，${late} 那一组回来得晚：不闪别的说法，改标准的表单不收`, async ({
    page,
  }) => {
    await mount(page, { tasks: [EARLIER, task] });
    await expect(headTitle(page)).toHaveText(
      "已审 1 / 3 章 · 停在《二　渡口》",
    );
    await line(page).click();
    await form(page).getByRole("combobox").selectOption("contemporary");
    await watchTitle(page);
    await trouble(page, { stuck: [`tasks.page/${late}`] });
    // 接着审了：从“需要处理”挪到“正在做”。
    await page.evaluate(
      (tasks) => {
        window.served.tasks = tasks;
        window.fake.change("tasks", "first");
      },
      [EARLIER, { ...RUNNING, task: task.task }],
    );
    await expect(head(page)).toContainText("有变化，正在重新读");
    await settle(page);
    await unstick(page);
    await expect(headTitle(page)).toHaveText(
      "已审 1 / 3 章 · 正在审《二　渡口》",
    );
    await expect(form(page).getByRole("combobox")).toHaveValue("contemporary");
    for (const one of await titlesSeen(page)) {
      expect(one).toMatch(/停在《二|停下了|正在审/);
    }
  });
}

/** 任务开工时记下的那一份：有保留的、从严的、依据，还有两处另外定的。 */
const RECORDED = sample<TaskDetail>("tasks.one", "done").standard!;
/** 编辑只改了档位：别的一样不少地交回去。 */
const relevelled = (level: string) => ({
  parts: RECORDED.parts,
  book: { ...RECORDED.book, level, set_by: "editor" },
});
const savedStandard = async (page: Page) => {
  await button(page, "存下").click();
  await expect.poll(() => sent(page, "brief.set_standard")).toHaveLength(1);
  return (await sent(page, "brief.set_standard"))[0]!.params.standard;
};
const UNKNOWN = "这一次审阅照的是什么标准，还不知道。";
/** 标准那一行：记下的那一份、还没有定、还不知道，三种说法都算。 */
const anyLine = (page: Page) =>
  head(page).locator(".ai7-standard button[aria-expanded]");

test("任务有一组没核对成：正开着的改标准表单不收，先不能存；核对成了，记下的一条不少", async ({
  page,
}) => {
  expect(RECORDED.book.allowed).toHaveLength(2);
  expect(RECORDED.book.strict).toHaveLength(1);
  expect(RECORDED.book.basis).toHaveLength(2);
  expect(RECORDED.parts).toHaveLength(2);
  await mount(page, { tasks: [EARLIER] });
  await line(page).click();
  await form(page).getByRole("combobox").selectOption("contemporary");
  await trouble(page, { broken: ["tasks.page/needs_editor"] });
  await change(page, "tasks");
  await expect(headTitle(page)).toHaveText("审到哪里了还没读全");
  await expect(form(page).getByRole("combobox")).toHaveValue("contemporary");
  await expect(anyLine(page)).toHaveText(UNKNOWN);
  await expect(button(page, "存下")).toBeDisabled();
  await expect(form(page)).toContainText("先不能存。上面再试一次");
  await trouble(page, { broken: [] });
  await button(page, "再试一次").click();
  await expect(line(page)).toContainText("这一次照的是轻度规范");
  await expect(form(page).getByRole("combobox")).toHaveValue("contemporary");
  await expect(form(page)).not.toContainText("先不能存");
  expect(await savedStandard(page)).toEqual(relevelled("contemporary"));
});

for (const [name, wrong, next] of [
  ["任务清单没读成", { broken: ["tasks.page/needs_editor"] }, "上面再试一次"],
  ["任务记下的没读成", { broken: ["tasks.one"] }, "上面再试一次"],
  [
    "任务清单有一条读不出来",
    { lost: ["tasks.page/needs_editor"] },
    "开始审阅以后会先定标准，那时再改",
  ],
  [
    "任务清单不止一页",
    { paged: ["tasks.page/needs_editor"] },
    "开始审阅以后会先定标准，那时再改",
  ],
] as const) {
  test(`${name}，看不出定没定过标准：能点开，档位不替编辑选，存不了，说清楚怎么办`, async ({
    page,
  }) => {
    const report = { ...task, task: "r1" as never, kind: "report" as const };
    await mount(page, {
      tasks: [report, task],
      trouble: structuredClone(wrong) as never,
    });
    await expect(anyLine(page)).toHaveText(UNKNOWN);
    await anyLine(page).click();
    const level = form(page).getByRole("combobox");
    await expect(level).toHaveValue("");
    await expect(button(page, "存下")).toBeDisabled();
    await expect(form(page)).toContainText(next);
    await level.selectOption("original");
    await expect(button(page, "存下")).toBeDisabled();
    if ("broken" in wrong) {
      await trouble(page, { broken: [] });
      await button(page, "再试一次").click();
    } else {
      // 照它说的去做：开始了一次，不用读得出来也能存了。
      await page.evaluate((running) => {
        window.served.tasks.unshift(running);
        window.fake.change("tasks", "first");
      }, RUNNING);
      await expect(headTitle(page)).toContainText("正在审");
    }
    await expect(line(page)).toContainText("这一次照的是轻度规范");
    await expect(level).toHaveValue("original");
    expect(await savedStandard(page)).toEqual(relevelled("original"));
  });
}

test("简报里有编辑定的标准：任务清单没读成也照样能改", async ({ page }) => {
  await mount(page, {
    brief: BY_EDITOR,
    trouble: { broken: ["tasks.page/needs_editor"] },
  });
  await expect(headTitle(page)).toHaveText("审到哪里了还没读全");
  await line(page).click();
  await form(page).getByRole("combobox").selectOption("original");
  await savedStandard(page);
});

test("手里有这一次的任务，别的有一条读不出来、没有办法重试：照样能存", async ({
  page,
}) => {
  await mount(page, {
    tasks: [task, EARLIER],
    trouble: { lost: ["tasks.page/finished"] },
  });
  await expect(head(page)).toContainText("有 1 个任务读不出来");
  await line(page).click();
  await form(page).getByRole("combobox").selectOption("contemporary");
  expect(await savedStandard(page)).toEqual(relevelled("contemporary"));
});

test("本来没有审过，任务变了正在重读：先不能存，说法不闪；读到新开的那一次，照它记下的", async ({
  page,
}) => {
  await mount(page, { tasks: [] });
  await expect(line(page)).toHaveText("审阅标准还没有定下来，开工以后先定。");
  await line(page).click();
  await form(page).getByRole("combobox").selectOption("contemporary");
  await expect(button(page, "存下")).toBeEnabled();
  await trouble(page, { stuck: ["tasks.page/running"] });
  await page.evaluate((running) => {
    window.served.tasks = [running];
    window.fake.change("tasks", "first");
  }, RUNNING);
  await expect(button(page, "存下")).toBeDisabled();
  await expect(line(page)).toHaveText("审阅标准还没有定下来，开工以后先定。");
  await expect(form(page)).toContainText("读到了就能存");
  // 知道是哪个任务了，它记下的那一份还没有到。
  await form(page).getByRole("combobox").focus();
  await page.evaluate(() => {
    window.unstick();
    window.trouble.stuck = ["tasks.one"];
  });
  await expect(anyLine(page)).toHaveText(UNKNOWN);
  await expect(head(page)).toContainText("正在读这一次按什么标准审…");
  await expect(button(page, "存下")).toBeDisabled();
  await expect(form(page)).toContainText("读到了就能存");
  await unstick(page);
  await expect(form(page).getByRole("combobox")).toBeFocused();
  await expect(line(page)).toContainText("这一次照的是轻度规范");
  expect(await savedStandard(page)).toEqual(relevelled("contemporary"));
});

test("停着的读到了，正在做的那一组还没回来：先不能存，也许有更新的一次", async ({
  page,
}) => {
  await mount(page, { trouble: { stuck: ["tasks.page/running"] } });
  await line(page).click();
  await expect(line(page)).toContainText("这一次照的是轻度规范");
  await expect(button(page, "存下")).toBeDisabled();
  await unstick(page);
  await expect(button(page, "存下")).toBeEnabled();
});

test("存不了只是因为还在核对：过了半秒才说，免得页面跳", async ({ page }) => {
  await page.clock.install();
  await mount(page, { tasks: [] });
  await line(page).click();
  await expect(button(page, "存下")).toBeEnabled();
  await trouble(page, { stuck: ["tasks.page/running"] });
  await page.clock.pauseAt(Date.now() + 60_000);
  await change(page, "tasks");
  await page.clock.runFor(400);
  await expect(button(page, "存下")).toBeDisabled();
  await expect(form(page)).not.toContainText("先不能存");
  await page.clock.runFor(400);
  await expect(form(page)).toContainText("先不能存。读到了就能存");
});

test("审阅每走一步，任务都要重读：开着的改标准表单不跟着变灰", async ({
  page,
}) => {
  await mount(page, { tasks: [RUNNING] });
  await line(page).click();
  await expect(button(page, "存下")).toBeEnabled();
  await trouble(page, { stuck: ["tasks.page/finished"] });
  await change(page, "tasks");
  await expect(head(page)).toContainText("有变化，正在重新读");
  await expect(button(page, "存下")).toBeEnabled();
  await expect(form(page)).not.toContainText("先不能存");
});

test("没核对成的那一组里还写着在审，别的组已经说它停下了：照停下的说", async ({
  page,
}) => {
  await mount(page, { tasks: [{ ...RUNNING, task: task.task }] });
  await expect(headTitle(page)).toContainText("正在审");
  await trouble(page, { broken: ["tasks.page/running"] });
  await page.evaluate((stopped) => {
    window.served.tasks = [stopped];
    window.fake.change("tasks", "first");
  }, task);
  await expect(headTitle(page)).toHaveText("已审 1 / 3 章 · 停在《二　渡口》");
  await expect(head(page)).toContainText("审阅任务没有核对成");
});

test("变了正在重读：一时半会儿的不说，免得页面跳；过了半秒还没回来才说", async ({
  page,
}) => {
  await page.clock.install();
  await mount(page);
  await trouble(page, { stuck: ["tasks.page/running"] });
  await page.clock.pauseAt(Date.now() + 60_000);
  await change(page, "tasks");
  await page.clock.runFor(400);
  // 另外两组已经换成新的了，只差扣着的那一组。
  expect((await sent(page, "tasks.page")).length).toBeGreaterThan(4);
  await expect(head(page)).not.toContainText("正在重新读");
  await page.clock.runFor(400);
  await expect(head(page)).toContainText("审阅任务有变化，正在重新读…");
});

test("条数读到是零、后来核对没成：照样摆着，说是上一次读到的", async ({
  page,
}) => {
  await mount(page, { counts: { ...COUNTS, low: 0, unsourced: 0 } });
  await button(page, "覆盖与缺口").click();
  const part = page.getByRole("region", { name: "查到了哪里" });
  await expect(part).toContainText("沿用旧稿结论，未复核");
  await settle(page);
  await expect(part).not.toContainText("未复核的低把握");
  await trouble(page, { broken: ["findings.counts"] });
  await change(page, "findings");
  await expect(part).toContainText("未复核的低把握 0 条（上一次读到的）");
  await expect(part).toContainText(
    "没有来源、标“未核实”的 0 条（上一次读到的）",
  );
});

test("缺口变了、后面一页还没到：上一次读全的一处不少地摆着", async ({
  page,
}) => {
  const both = [
    gap({ state: "changed", chapter: "c3" as never, task: null }),
    gap({ state: "refused" }),
  ];
  await mount(page, { gaps: both });
  await button(page, "覆盖与缺口").click();
  const rest = page.getByRole("region", { name: "还有缺口的地方" });
  await expect(rest).toContainText("服务商没有接受");
  await trouble(page, { paged: ["coverage.gaps"], stuck: ["coverage.gaps+"] });
  await change(page, "findings");
  await expect(page.getByText("缺口有变化，正在重新读…")).toBeVisible();
  await expect(rest).toContainText("服务商没有接受");
});

test("缺口变多了、后面一页还没到：摆上一次的，不说没有别的缺口", async ({
  page,
}) => {
  const changed = gap({ state: "changed", chapter: "c3" as never, task: null });
  await mount(page, { gaps: [changed] });
  await button(page, "覆盖与缺口").click();
  await expect(page.getByText("没有别的缺口。")).toBeVisible();
  await trouble(page, { paged: ["coverage.gaps"], stuck: ["coverage.gaps+"] });
  await page.evaluate(
    (gaps) => {
      window.served.gaps = gaps;
      window.fake.change("findings", "first");
    },
    [changed, gap({ state: "refused" })],
  );
  await expect(page.getByText("缺口有变化，正在重新读…")).toBeVisible();
  await expect(page.getByText("没有别的缺口。")).toHaveCount(0);
  await unstick(page);
  await expect(
    page.getByRole("region", { name: "还有缺口的地方" }),
  ).toContainText("服务商没有接受");
  await expect(page.getByText("缺口有变化")).toHaveCount(0);
});
