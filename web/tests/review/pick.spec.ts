// 审阅页里挑着看、一次办一批：筛选、来回切页签、一键补查、按篇全部接受和一步退回、当场换模型。

import { expect, type Page, test } from "@playwright/test";
import type { Finding } from "../../src/generated/Finding";
import type { Mark } from "../../src/generated/Mark";
import type { Route } from "../../src/generated/Route";
import {
  at,
  button,
  dialog,
  finding,
  FINDINGS,
  gap,
  landed,
  MARK,
  mount,
  preview,
  sent,
  settle,
} from "./page";

declare global {
  interface Window {
    marks: Mark[];
    /** 稿件里最近能撤的那一步。 */
    last: { intent: string; kind: "decide" | "type" } | null;
  }
}

const rows = (page: Page) => page.locator(".ai7-finding");
const filter = (page: Page, label: string) =>
  page.getByRole("group", { name: "筛选" }).getByLabel(label);

const MIXED: Finding[] = [
  finding("a", { views: ["by_chapter"], category: "typo", ...landed("m1") }),
  finding("b", {
    views: ["by_chapter"],
    category: "plot",
    ...landed("m2"),
    seen: { at: at("first-p3", 11, 12), quote: "风" },
    mark_state: "rejected",
  }),
  finding("c", {
    views: ["by_chapter"],
    category: "typo",
    chapter: "c2" as never,
    seen: { at: at("first-p1", 0, 2), quote: "他把" },
    model: null,
    fate: "listed",
  }),
  finding("d", {
    views: ["by_chapter"],
    category: "fact",
    chapter: null,
    seen: null,
  }),
];

test("筛选：章、类别、状态、来源各能挑，能叠着挑，说清还有几条没摆出来；不再去读", async ({
  page,
}) => {
  await mount(page, { findings: MIXED });
  await button(page, /^逐章要改的/).click();
  await expect(rows(page)).toHaveCount(4);
  await settle(page);
  const before = (await sent(page, "findings.page")).length;
  const reasons = async (...ids: string[]) => {
    await expect(rows(page)).toHaveCount(ids.length);
    for (const [nth, id] of ids.entries()) {
      await expect(rows(page).nth(nth)).toContainText(`理由${id}`);
    }
  };
  await filter(page, "类别").selectOption({ label: "错别字" });
  await reasons("a", "c");
  await expect(page.getByText("筛出 2 条，另外 2 条没有摆出来")).toBeVisible();
  await filter(page, "来源").selectOption({ label: "本地规则" });
  await reasons("c");
  await button(page, "不筛了").click();
  await reasons("a", "b", "c", "d");
  await filter(page, "状态").selectOption({ label: "已拒绝" });
  await reasons("b");
  await filter(page, "状态").selectOption({ label: "没有转成批注的" });
  await reasons("c", "d");
  await filter(page, "篇章").selectOption({ label: "没能定位的" });
  await reasons("d");
  // 筛没了和真的没有，不是一回事。
  await filter(page, "类别").selectOption({ label: "时间" });
  await expect(page.getByText("照这样筛，一条也没有。")).toBeVisible();
  await expect(page.getByText("这一类没有了。")).toHaveCount(0);
  expect((await sent(page, "findings.page")).length).toBe(before);
});

test("总览和覆盖来回切：看法、筛选、点开的都还在", async ({ page }) => {
  const again = finding("a2", { views: ["by_chapter"], ...landed("m3") });
  await mount(page, {
    findings: [MIXED[0]!, again, ...MIXED.slice(1)],
    gaps: [gap({ next: "see_finding", finding: "a" as never })],
  });
  await button(page, /^逐章要改的/).click();
  await filter(page, "类别").selectOption({ label: "错别字" });
  await page.getByRole("button", { name: /这一句 2 条/ }).click();
  await expect(rows(page)).toHaveCount(3);
  await button(page, "覆盖与缺口").click();
  const look = page.locator(".ai7-gap").getByRole("button", { name: /这一条/ });
  await look.click();
  await expect(look).toHaveAttribute("aria-expanded", "true");
  await button(page, "批注总览").click();
  await expect(button(page, /^逐章要改的/)).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(filter(page, "类别")).toHaveValue("typo");
  await expect(rows(page)).toHaveCount(3);
  await button(page, "覆盖与缺口").click();
  await expect(look).toHaveAttribute("aria-expanded", "true");
});

test("没复核的低把握一键补查：全书的，只补这一种；一条也没有就没有按钮", async ({
  page,
}) => {
  await mount(page);
  await button(page, "覆盖与缺口").click();
  await button(page, "一键补查没复核的低把握").click();
  await expect(dialog(page)).toContainText("只补全书里这一类");
  await dialog(page).getByRole("button", { name: "开始补查" }).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  const [start] = await sent(page, "tasks.start");
  expect(start!.params.request.range).toEqual({
    kind: "gaps",
    chapters: [],
    states: ["low"],
  });
  await page.evaluate(() => {
    window.served.counts = { ...window.served.counts, low: 0 };
    window.fake.change("findings", "first");
  });
  await expect(button(page, "一键补查没复核的低把握")).toHaveCount(0);
});

const suggestion = (id: string, over: Partial<Mark>): Mark => ({
  ...MARK,
  id: id as never,
  kind: "suggestion",
  body: null,
  replacement: `改${id}`,
  ...over,
});
const mechanical = (
  mark: string,
  start: number,
  quote: string,
  over: Partial<Finding> = {},
) =>
  finding(`f-${mark}`, {
    views: ["by_chapter", "batch"],
    category: "typo",
    ...landed(mark),
    seen: { at: at("first-p0", start, start + quote.length), quote },
    fix: `改${mark}`,
    ...over,
  });

/** 第一章机械类五条：两条能接受，一条原句变了，一条和别的抢同一处，一条的同组没有列全。第二章一条。 */
async function mechanicals(page: Page) {
  const p0 = (start: number, end: number) => at("first-p0", start, end);
  const marks = [
    suggestion("ok1", { position: p0(0, 2), quote: "院子" }),
    suggestion("changed", { position: p0(4, 6), quote: "梅花" }),
    suggestion("clash", { position: p0(6, 8), quote: "开了" }),
    suggestion("other", { position: p0(7, 9), quote: "了一" }),
    suggestion("ok2", { position: p0(11, 12), quote: "风" }),
    suggestion("half", {
      position: p0(17, 19),
      quote: "石阶",
      bundle: { id: "g1", size: 2, written: 0 } as never,
    }),
    suggestion("next", { position: at("first-p1", 0, 2), quote: "他把" }),
  ];
  const findings = [
    mechanical("ok1", 0, "院子"),
    mechanical("changed", 4, "梅花"),
    mechanical("clash", 6, "开了"),
    // 抢同一处的那一条不是机械类的。
    mechanical("other", 7, "了一", { views: ["by_chapter"] }),
    mechanical("ok2", 11, "风"),
    mechanical("half", 17, "石阶"),
    // 只指出、没写改成什么的，不算在能接受的里头。
    mechanical("ok1", 0, "院子", { id: "nofix" as never, fix: null }),
    mechanical("next", 0, "他把", {
      chapter: "c2" as never,
      seen: { at: at("first-p1", 0, 2), quote: "他把" },
    }),
  ];
  await mount(page, { findings }, () =>
    page.evaluate((marks) => {
      const { fake } = window;
      window.marks = marks;
      window.last = null;
      const settle = (id: string, state: "open" | "accepted") => {
        window.marks.find((one) => one.id === id)!.state = state;
        for (const one of window.served.findings) {
          if (one.mark === id) one.mark_state = state;
        }
        setTimeout(() => fake.change("findings", "first"));
      };
      fake.on("marks.page", ({ which }) => ({
        items: window.marks.filter(
          (one) => which.by !== "matching" || one.state === "open",
        ),
        unreadable: [],
        next: null,
      }));
      fake.on("marks.change", ({ changes }) => {
        for (const one of changes) {
          if (one.kind === "decide") settle(one.mark, "accepted");
        }
        window.last = { intent: "the-batch", kind: "decide" };
      });
      fake.on("manuscript.history", () => ({
        undo: window.last && {
          ...window.last,
          intent: window.last.intent as never,
          at: 1,
        },
        redo: null,
      }));
      fake.on("manuscript.undo", () => {
        for (const { id } of window.marks) settle(id, "open");
        window.last = null;
      });
    }, marks),
  );
  await button(page, /^机械类可批量/).click();
}

const batch = (page: Page) =>
  page.getByRole("region", { name: "一　桂花：全部接受" });

/** 看过第一章的，接受能接受的两条。 */
async function takeTwo(page: Page) {
  await page
    .getByRole("region", { name: "一　桂花", exact: true })
    .getByRole("button", { name: "这一篇的 5 条全部接受" })
    .click();
  await expect(batch(page)).toContainText("下面这 2 条会写进稿件");
  await batch(page).getByRole("button", { name: "接受这 2 条" }).click();
  await expect(page.getByText("接受了 2 条，已经写进稿件")).toBeVisible();
}

test("按篇全部接受：先说几条、跳过几条，只交能接受的；别的篇不动", async ({
  page,
}) => {
  await mechanicals(page);
  await page
    .getByRole("region", { name: "一　桂花", exact: true })
    .getByRole("button", { name: "这一篇的 5 条全部接受" })
    .click();
  await expect(batch(page)).toContainText("下面这 2 条会写进稿件");
  await expect(batch(page)).toContainText("1 条的原句已经变了，跳过");
  await expect(batch(page)).toContainText("有 2 条要一条条看");
  await expect(batch(page).getByRole("listitem")).toHaveText([
    /第 1 段：院子 → 改ok1/,
    /第 1 段：风 → 改ok2/,
  ]);
  expect(await sent(page, "marks.change")).toHaveLength(0);
  await batch(page).getByRole("button", { name: "先不接受" }).click();
  await expect(batch(page)).toHaveCount(0);
  await takeTwo(page);
  const changes = await sent(page, "marks.change");
  expect(changes).toHaveLength(1);
  expect(changes[0]!.params.changes).toMatchObject([
    { kind: "decide", mark: "ok1", state: "accepted", applied: null },
    { kind: "decide", mark: "ok2", state: "accepted", applied: null },
  ]);
  // 余下的还在，数也跟着变。
  await expect(button(page, "这一篇的 3 条全部接受")).toBeVisible();
});

test("全部接受以后一步整批退回；切到覆盖再回来，撤销还在", async ({ page }) => {
  await mechanicals(page);
  await takeTwo(page);
  await button(page, "覆盖与缺口").click();
  await button(page, "批注总览").click();
  await button(page, "撤销这一批").click();
  await expect.poll(() => sent(page, "manuscript.undo")).toHaveLength(1);
  const [undo] = await sent(page, "manuscript.undo");
  expect(undo!.params.undoes).toBe("the-batch");
  await expect(button(page, "撤销这一批")).toHaveCount(0);
  await expect(button(page, "这一篇的 5 条全部接受")).toBeVisible();
});

test("接受一批以后稿件又改过别的：不替编辑退掉后来的，说清怎么退", async ({
  page,
}) => {
  await mechanicals(page);
  await takeTwo(page);
  await page.evaluate(() => {
    window.last = { intent: "typed-later", kind: "type" };
  });
  await button(page, "撤销这一批").click();
  await expect(page.getByRole("alert").first()).toContainText("不能单退这一批");
  expect(await sent(page, "manuscript.undo")).toHaveLength(0);
});

test("筛过以后全部接受：只算筛出来的", async ({ page }) => {
  await mechanicals(page);
  await filter(page, "篇章").selectOption({ label: "二　渡口" });
  await button(page, "这一篇筛出来的 1 条全部接受").click();
  await expect(page.getByText("下面这 1 条会写进稿件")).toBeVisible();
  await button(page, "接受这 1 条").click();
  await expect.poll(() => sent(page, "marks.change")).toHaveLength(1);
  const [change] = await sent(page, "marks.change");
  expect(change!.params.changes).toMatchObject([{ mark: "next" }]);
});

const choose = (page: Page) => dialog(page).getByLabel("用哪个模型");

test("开始审阅时当场换模型：只这一次，三档都用它；没配的那几句跟着收走", async ({
  page,
}) => {
  const other = preview("review_again").others[0]!;
  const none = { ...preview("no_model"), others: [other] };
  none.missing = ["tool_loop"];
  await mount(page, { tasks: [] }, () =>
    page.evaluate((none) => {
      window.fake.on("tasks.preview", () => none);
    }, none),
  );
  await button(page, "开始审阅").click();
  await expect(dialog(page)).toContainText("还没有配模型");
  await choose(page).selectOption({ index: 1 });
  await expect(dialog(page)).not.toContainText("还没有配模型");
  await expect(button(page, "去设置里配模型")).toHaveCount(0);
  await expect(dialog(page).getByRole("listitem")).toContainText([
    other.model,
    other.model,
    other.model,
  ]);
  await dialog(page).getByRole("button", { name: "开始审阅" }).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  const [start] = await sent(page, "tasks.start");
  expect(start!.params.routes).toEqual(
    ["low", "medium", "high"].map((tier) => ({ tier, route: other })),
  );
});

test("当场选的模型后来没有了：回到照设置；不选就不带", async ({ page }) => {
  await mount(page, { tasks: [] });
  await button(page, "开始审阅").click();
  await choose(page).selectOption({ index: 1 });
  await page.evaluate(() => {
    const more: Route = {
      ...window.served.preview.others[0]!,
      model: "sample-late",
    };
    window.served.preview.others = [more];
    window.fake.change("findings", "first");
  });
  await expect(choose(page).locator("option").nth(1)).toContainText(
    "sample-late",
  );
  await expect(choose(page)).toHaveValue("");
  await dialog(page).getByRole("button", { name: "开始审阅" }).click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  expect((await sent(page, "tasks.start"))[0]!.params.routes).toEqual([]);
});

test("条目上写明依据、矛盾的另一头、稿件改过要再看；另一头点得过去", async ({
  page,
}) => {
  await mount(page, {
    findings: [
      {
        ...FINDINGS[0]!,
        basis: "本书规则：专名写全",
        related: [{ at: at("first-p1", 0, 2), quote: "他把" }],
        standing: "update",
      },
    ],
  });
  const row = rows(page).first();
  await expect(row).toContainText("依据：本书规则：专名写全");
  await expect(row).toContainText("稿件改过，这一条要再看一遍");
  await row.getByRole("button", { name: "他把" }).click();
  await expect
    .poll(() => page.evaluate(() => getSelection()?.toString()))
    .toBe("他把");
});
