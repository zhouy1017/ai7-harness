// 批注总览列全书的标记：没有对应发现的也在里面，不重不漏；同一句只引一次；并掉、舍弃的查得到去向。

import { expect, type Page, test } from "@playwright/test";
import type { Mark } from "../../src/generated/Mark";
import { at, button, finding, landed, MARK, mount, sent, settle } from "./page";

const rows = (page: Page) => page.locator(".ai7-finding");
const views = (page: Page) => page.getByRole("group", { name: "看法" });
const filter = (page: Page, label: string) =>
  page.getByRole("group", { name: "筛选" }).getByLabel(label);
const byChapter = (page: Page) => button(page, /^逐章要改的/).click();

const mark = (id: string, over: Partial<Mark> = {}): Mark => ({
  ...MARK,
  id: id as never,
  body: `写的${id}`,
  ...over,
});
const AUTHOR = { from: "author", name: "作者甲" } as const;
/** 第三段：“‘明天还来吗？’她站在门口问。河水比去年浅，船要绕到对岸才能靠。” */
const RIVER = { position: at("first-p2", 15, 17), quote: "河水" };

test("一条审阅发现也没有：作者的批注和编辑的备注照样列出来，写明是谁的，各在各的章", async ({
  page,
}) => {
  await mount(page, {
    findings: [],
    marks: [
      mark("a", { source: AUTHOR }),
      mark("n", { kind: "note", ...RIVER }),
    ],
  });
  await byChapter(page);
  await expect(rows(page)).toHaveCount(2);
  const first = page.getByRole("region", { name: "一　桂花", exact: true });
  await expect(first.locator(".ai7-finding")).toContainText([/作者：作者甲/]);
  const second = page.getByRole("region", { name: "二　渡口", exact: true });
  await expect(second.locator(".ai7-finding")).toContainText([/编辑加的/]);
  await expect(second).toContainText("写的n");
  await expect(page.getByText("这一类没有了")).toHaveCount(0);
});

const FOUR = {
  findings: [
    finding("done", {
      views: ["with_author", "by_chapter"],
      ...landed("m1"),
      seen: { at: at("first-p0", 0, 2), quote: "院子" },
    }),
    finding("listed", {
      views: ["by_chapter"],
      fate: "listed",
      chapter: "c2" as never,
      seen: { at: at("first-p1", 0, 2), quote: "他把" },
    }),
  ],
  marks: [
    // 就是上面那条发现转成的。
    mark("m1", {
      finding: "done" as never,
      position: at("first-p0", 0, 2),
      quote: "院子",
    }),
    mark("a", { source: AUTHOR, position: at("first-p2", 8, 9), quote: "她" }),
    mark("n", { kind: "note", ...RIVER }),
  ],
  counts: {
    views: [
      { view: "with_author", total: 1, open: 1 },
      { view: "by_chapter", total: 2, open: 1 },
      { view: "batch", total: 0, open: 0 },
    ] as never,
    categories: [],
    fates: [],
    unsourced: 0,
    low: 0,
  },
};

test("转成标记的发现、没转的发现、作者的、编辑的，四条不重不漏，照稿件先后；换看法不发请求", async ({
  page,
}) => {
  await mount(page, FOUR);
  await expect(rows(page)).toHaveCount(1);
  await settle(page);
  // `settle` 自己也问，问的是状态。
  const asked = () =>
    page.evaluate(
      () =>
        window.fake.calls.filter(({ op }) => op.name !== "system.status")
          .length,
    );
  const before = await asked();
  await byChapter(page);
  await expect(rows(page)).toHaveText([
    /理由done/,
    /理由listed/,
    /写的a/,
    /写的n/,
  ]);
  // 没转成标记的不算编辑拒绝。
  await expect(rows(page).nth(1)).toContainText("只列在报告里");
  await expect(page.getByText("已拒绝", { exact: true })).toHaveCount(1);
  await expect(views(page)).toContainText("逐章要改的3");
  await expect(page.getByText("共 4 条，还等着处置的 3 条")).toBeVisible();
  // 作者自己的话不进给作者的那一种，机械类的也没有。
  await button(page, /^机械类可批量/).click();
  await expect(rows(page)).toHaveCount(0);
  await button(page, /^要和作者谈的/).click();
  await expect(rows(page)).toHaveText([/理由done/]);
  await expect(page.getByText("条数不相加")).toBeVisible();
  await settle(page);
  expect(await asked()).toBe(before);
});

test("加进来的标记一样能筛：没有分类的、作者的、编辑的、哪一章、到哪一步", async ({
  page,
}) => {
  await mount(page, {
    ...FOUR,
    marks: [
      ...FOUR.marks,
      mark("r", {
        kind: "suggestion",
        replacement: "江水",
        source: AUTHOR,
        state: "rejected",
        body: null,
        position: at("first-p3", 0, 1),
        quote: "",
      }),
    ],
  });
  await byChapter(page);
  await filter(page, "类别").selectOption({ label: "没有分类的" });
  await expect(rows(page)).toHaveText([/写的a/, /写的n/, /建议改为“江水”/]);
  await filter(page, "来源").selectOption({ label: "作者" });
  await expect(rows(page)).toHaveText([/写的a/, /江水/]);
  await filter(page, "状态").selectOption({ label: "已拒绝" });
  await expect(rows(page)).toHaveText([/江水/]);
  await button(page, "不筛了").click();
  await filter(page, "来源").selectOption({ label: "编辑" });
  await expect(rows(page)).toHaveText([/写的n/]);
  await button(page, "不筛了").click();
  await filter(page, "章").selectOption({ label: "二　渡口" });
  await expect(rows(page)).toHaveCount(4);
});

test("并掉的、舍弃的平时不摆，写一行有几条，点了就看到去向，不说成拒绝", async ({
  page,
}) => {
  await mount(page, {
    findings: [
      ...FOUR.findings,
      finding("m", { views: [], fate: "merged", fate_reason: "和上一条一样" }),
      finding("d", { views: [], fate: "dropped", fate_reason: "核对不成立" }),
    ],
  });
  await expect(page.getByText(/另有 \d 条并掉/)).toHaveCount(0);
  await byChapter(page);
  await expect(rows(page)).toHaveCount(2);
  await expect(page.getByText(/另有 2 条并掉/)).toContainText("不算你拒绝的");
  await button(page, "看这 2 条").click();
  await page.getByRole("button", { name: /这一句 2 条/ }).click();
  await expect(rows(page)).toHaveText([
    /并进了别的一条.*和上一条一样/,
    /舍弃了.*核对不成立/,
  ]);
  await expect(rows(page).filter({ hasText: "已拒绝" })).toHaveCount(0);
  await expect(filter(page, "状态")).toHaveValue("gone");
  // 换到别的看法，那里没有这一样，照平常的摆。
  await button(page, /^要和作者谈的/).click();
  await expect(rows(page)).toHaveText([/理由done/]);
});

test("旧版带来、没经过复审的：不混进来，写一行有几条，点了到批注栏里看", async ({
  page,
}) => {
  await mount(page, { ...FOUR, unreviewed: 7 });
  await byChapter(page);
  await expect(rows(page)).toHaveCount(4);
  await expect(page.getByText(/另有 7 条旧版带来/)).toBeVisible();
  await button(page, "到稿件的批注栏里看").click();
  await expect(
    page.getByRole("button", { name: /^旧版检查结果/ }),
  ).toHaveAttribute("aria-pressed", "true");
});

test("同一段里句甲、句乙、句甲：句甲只引一次，三条都看得到；发现和标记合着看", async ({
  page,
}) => {
  const at2 = (from: number, to: number) => at("first-p2", from, to);
  await mount(page, {
    findings: [
      finding("甲1", {
        views: ["by_chapter"],
        chapter: "c2" as never,
        seen: { at: at2(8, 9), quote: "她" },
      }),
      finding("乙", {
        views: ["by_chapter"],
        chapter: "c2" as never,
        seen: { at: at2(15, 17), quote: "河水" },
      }),
      // 矛盾的两头，服务照后一头排在后面。
      finding("甲2", {
        views: ["by_chapter"],
        chapter: "c2" as never,
        seen: { at: at2(9, 10), quote: "站" },
      }),
    ],
    marks: [mark("甲3", { position: at2(10, 11), quote: "在" })],
  });
  await byChapter(page);
  const sentence = page.getByRole("button", { name: /这一句 3 条/ });
  await expect(sentence).toHaveCount(1);
  await expect(rows(page)).toHaveCount(1);
  await sentence.click();
  await expect(rows(page)).toHaveCount(4);
  await expect(rows(page).filter({ hasText: "写的甲3" })).toHaveCount(1);
});

test("第 200、201 条正好同一句：不拆开，两条都看得到；不同段一样的字不合", async ({
  page,
}) => {
  const lone = Array.from({ length: 199 }, (_, nth) =>
    finding(`x${nth}`, { views: ["by_chapter"], chapter: null, seen: null }),
  );
  const same = (id: string, paragraph: string, start: number) =>
    finding(id, {
      views: ["by_chapter"],
      seen: { at: at(paragraph, start, start + 1), quote: "一" },
    });
  await mount(page, {
    findings: [
      ...lone,
      same("p", "first-p0", 0),
      same("q", "first-p0", 2),
      same("r", "first-p1", 0),
      same("s", "first-p2", 15),
    ],
  });
  await byChapter(page);
  await expect(button(page, /^再看 2 条（还有 2 条/)).toBeVisible();
  await page.getByRole("button", { name: /这一句 2 条/ }).click();
  await expect(page.getByText("理由p")).toBeVisible();
  await expect(page.getByText("理由q")).toBeVisible();
  await button(page, /^再看 2 条/).click();
  await expect(rows(page)).toHaveCount(203);
  await expect(page.getByRole("button", { name: /这一句 \d 条/ })).toHaveCount(
    1,
  );
});

test("加进来的标记也能当场处置：备注办完了，走批注那一套；高亮没有可处置的", async ({
  page,
}) => {
  await mount(page, {
    findings: [],
    marks: [
      mark("n", { kind: "note" }),
      mark("h", { kind: "highlight", body: null, ...RIVER }),
    ],
  });
  await byChapter(page);
  const high = page.locator('.ai7-finding[data-mark="h"]');
  await expect(high).toContainText("高亮");
  await expect(high.locator(".ai7-actions")).toHaveCount(0);
  await button(page, "办完了").click();
  await expect.poll(() => sent(page, "marks.change")).toHaveLength(1);
  const [change] = await sent(page, "marks.change");
  expect(change!.params.changes).toMatchObject([
    { kind: "decide", mark: "n", state: "resolved" },
  ]);
});

test("标记没有读全：说出来，不报一共几条，也不说没有了；再试一次读全", async ({
  page,
}) => {
  await mount(page, {
    ...FOUR,
    findings: [],
    trouble: { paged: ["marks.page"], broken: ["marks.page+"] },
  });
  await byChapter(page);
  await expect(page.getByText("稿件里的标记没有读全")).toBeVisible();
  await expect(page.getByText(/^这种看法里共/)).toHaveCount(0);
  await expect(button(page, "逐章要改的")).toBeVisible();
  await page.evaluate(() => {
    window.trouble.broken = [];
  });
  await button(page, "再试一次").click();
  await expect(rows(page)).toHaveCount(3);
  await expect(page.getByText("共 5 条")).toBeVisible();
});

test("稿件改过以后还没比过的，和要再看的、要重审的分开写；照旧算数的不写", async ({
  page,
}) => {
  await mount(page, {
    findings: ([null, "keep", "update", "redo"] as const).map((standing) =>
      finding(`s${standing}`, {
        views: ["with_author"],
        seen: null,
        chapter: null,
        standing,
      }),
    ),
  });
  await expect(rows(page).nth(0)).toContainText("稿件改过以后还没比过");
  await expect(rows(page).nth(1)).not.toContainText("稿件改");
  await expect(rows(page).nth(2)).toContainText("这一条要再看一遍");
  await expect(rows(page).nth(3)).toContainText("这一条要重新审");
  await expect(page.getByText("还没比过")).toHaveCount(1);
});
