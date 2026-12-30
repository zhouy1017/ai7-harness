// 批注总览列全书的标记：没有对应发现的也在里面，不重不漏；同一句只引一次；并掉、舍弃的查得到去向。

import { expect, type Page, test } from "@playwright/test";
import type { Mark } from "../../src/generated/Mark";
import {
  at,
  button,
  finding,
  landed,
  MARK,
  mount,
  sent,
  settle,
  type Trouble,
} from "./page";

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

/** 去看并掉的那几条。 */
async function lookGone(page: Page) {
  await byChapter(page);
  await button(page, /^看这 \d 条$/).click();
}

test("并掉的写清并进了哪一条，点得过去；没有记下来的照实说", async ({
  page,
}) => {
  await mount(page, {
    ...FOUR,
    findings: [
      ...FOUR.findings,
      finding("m", {
        views: [],
        fate: "merged",
        merged_into: "done" as never,
        fate_reason: "说的是同一处",
        seen: null,
      }),
      finding("n", {
        views: [],
        fate: "merged",
        merged_into: "listed" as never,
        fate_reason: "说的是同一处",
        seen: null,
      }),
      finding("w", {
        views: [],
        fate: "merged",
        merged_into: null,
        seen: null,
      }),
    ],
  });
  await lookGone(page);
  const one = page.locator('.ai7-finding[data-finding="m"]');
  await expect(one).toContainText("并进了这一条：“院子”，理由done");
  // 缘由一样、并进的不是同一条，分得出来。
  await expect(page.locator('.ai7-finding[data-finding="n"]')).toContainText(
    "并进了这一条：“他把”，理由listed",
  );
  await one.getByRole("button", { name: "看并进去的那一条" }).click();
  const target = one.locator('.ai7-finding[data-finding="done"]');
  await expect(target).toContainText("待处置");
  await expect(target.getByRole("button", { name: "已处理" })).toBeVisible();
  await expect(page.locator('.ai7-finding[data-finding="w"]')).toContainText(
    "并进了哪一条，没有记下来",
  );
});

const SHORT: [why: string, trouble: Partial<Trouble>, words: string][] = [
  ["读不出来", { lost: ["findings.page"] }, "并进去的那一条读不出来"],
  [
    "还没有读到",
    { paged: ["findings.page"], broken: ["findings.page+"] },
    "并进去的那一条还没有读到",
  ],
];
for (const [why, trouble, words] of SHORT) {
  test(`并进去的那一条${why}：照实说，不当成不在了`, async ({ page }) => {
    const merged = finding("m", {
      views: [],
      fate: "merged",
      merged_into: "target" as never,
      seen: null,
    });
    const target = finding("target", { views: ["by_chapter"], seen: null });
    await mount(page, {
      // 读不出来的是中间那一条；分三页的，头一页只有一条。
      findings: [merged, target, finding("z", { views: ["by_chapter"] })],
      trouble: { ...trouble },
    });
    await byChapter(page);
    await expect(page.getByText("读到的里面，另有 1 条并掉")).toBeVisible();
    await button(page, "看这 1 条").click();
    const one = page.locator('.ai7-finding[data-finding="m"]');
    await expect(one).toContainText(words);
    await expect(one).not.toContainText("已经不在了");
  });
}

for (const [what, read] of [
  // 读不出来的那条发现转成过标记：那条标记算不算另外的一条，说不准。
  ["发现", "findings.page"],
  ["标记", "marks.page"],
] as const) {
  test(`有一条${what}读不出来：不报一共几条，筛出几条也说明只是读到的`, async ({
    page,
  }) => {
    // 读不出来的是中间那一条。
    const [done, listed] = FOUR.findings;
    await mount(page, {
      ...FOUR,
      findings: [listed!, done!],
      trouble: { lost: [read] },
    });
    await byChapter(page);
    await expect(page.getByText(/^有 1 条.*读不出来/)).toBeVisible();
    await expect(page.getByText(/^这种看法里共/)).toHaveCount(0);
    await expect(page.getByText(/^这种看法里读得出来的有 \d 条/)).toBeVisible();
    await expect(button(page, "逐章要改的")).toBeVisible();
    await filter(page, "来源").selectOption({ label: "编辑" });
    await expect(page.getByText(/^读到的里面，筛出 \d 条/)).toBeVisible();
  });
}

// ---- 条数很多（FR-REV-059）

test("一句底下五百条：那一句只引一次，里面一批一批摆，摆得到底；去别处再回来还在", async ({
  page,
}) => {
  await mount(page, {
    findings: Array.from({ length: 500 }, (_, nth) =>
      finding(`s${nth}`, {
        views: ["by_chapter"],
        seen: { at: at("first-p2", 15 + (nth % 3), 18), quote: "河" },
      }),
    ),
  });
  await byChapter(page);
  const sentence = page.getByRole("button", { name: /这一句 500 条/ });
  await expect(sentence).toHaveCount(1);
  await sentence.click();
  await expect(rows(page)).toHaveCount(50);
  await button(page, /^这一句再看 50 条（还有 450 条/).click();
  await expect(rows(page)).toHaveCount(100);
  await button(page, "覆盖与缺口").click();
  await button(page, "批注总览").click();
  await expect(rows(page)).toHaveCount(100);
  for (let nth = 0; nth < 8; nth += 1) {
    await button(page, /^这一句再看/).click();
  }
  await expect(rows(page)).toHaveCount(500);
  await expect(button(page, /^这一句再看/)).toHaveCount(0);
  await expect(sentence).toHaveCount(1);
});

/** 分组时一共看了正文多少个字，各段共有多少个字，分出几组。 */
const scanned = (page: Page, entries: number, texts: Record<string, string>) =>
  page.evaluate(
    async ([entries, texts]) => {
      const path = "/src/pages/review/entries.ts";
      const { grouped } = (await import(
        /* @vite-ignore */ path
      )) as typeof import("../../src/pages/review/entries");
      let read = 0;
      const watched = Object.entries(texts).map(([id, text]) => {
        const proxy = new Proxy(new String(text), {
          get(target, key) {
            if (typeof key === "string" && /^\d+$/.test(key)) read += 1;
            const value = Reflect.get(target, key, target) as unknown;
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
        return [id, proxy as unknown as string] as const;
      });
      const all = Array.from({ length: entries }, (_, nth) => {
        const [paragraph, text] = watched[nth % watched.length]!;
        const start = Math.floor(nth / watched.length) % text.length;
        return {
          key: `finding ${nth}`,
          chapter: `c${nth % 7}`,
          at: { paragraph, start, end: start + 1 },
          finding: {},
        };
      });
      const groups = grouped(all as never, new Map(watched));
      const listed = groups.flatMap(({ groups }) => groups);
      return {
        read,
        listed: listed.reduce((sum, { list }) => sum + list.length, 0),
      };
    },
    [entries, texts] as const,
  );

test("五千条散在各段：找句子的头尾每段只看一遍，条数加倍也不多看，一条不少", async ({
  page,
}) => {
  await mount(page);
  const texts = Object.fromEntries(
    Array.from({ length: 250 }, (_, nth) => [
      `p${nth}`,
      `第${nth}段的头一句，说得长一些。${"河水比去年浅，".repeat(12)}。末一句`,
    ]),
  );
  const letters = Object.values(texts).join("").length;
  const half = await scanned(page, 2500, texts);
  const full = await scanned(page, 5000, texts);
  expect(half.listed).toBe(2500);
  expect(full.listed).toBe(5000);
  expect(full.read).toBeLessThanOrEqual(letters);
  expect(full.read).toBe(half.read);
});

test("一段里五百条、整段没有句号：那一段还是只看一遍", async ({ page }) => {
  await mount(page);
  const texts = { p: "河水比去年浅，".repeat(700) };
  const one = await scanned(page, 1, texts);
  const many = await scanned(page, 500, texts);
  expect(many.listed).toBe(500);
  expect(many.read).toBe(one.read);
  expect(many.read).toBeLessThanOrEqual(texts.p.length);
});

test("五千条散开：头一屏只摆一批，读几次只看有几页，换看法不再读", async ({
  page,
}) => {
  await mount(page, {
    findings: Array.from({ length: 5000 }, (_, nth) =>
      finding(`n${nth}`, {
        views: ["by_chapter"],
        chapter: nth % 2 ? ("c1" as never) : null,
        seen: null,
      }),
    ),
    trouble: { paged: ["findings.page"] },
  });
  await byChapter(page);
  await expect(button(page, /^再看 200 条（还有 4800 条/)).toBeVisible();
  await expect(rows(page)).toHaveCount(200);
  const reads = async () => (await sent(page, "findings.page")).length;
  expect(await reads()).toBe(3);
  await button(page, /^要和作者谈的/).click();
  await byChapter(page);
  await settle(page);
  expect(await reads()).toBe(3);
});

/** 数组一共被走过多少个：展开、筛、摆，都算。翻一页就把前面的重抄一遍，条数翻倍它就翻两番。 */
const countWork = () => {
  const counter = window as unknown as { work: number };
  counter.work = 0;
  const proto = Array.prototype as unknown as Record<
    string | symbol,
    (...all: unknown[]) => unknown
  >;
  const names = [
    Symbol.iterator,
    ...["map", "filter", "flatMap", "forEach", "some", "every", "find"],
    ...["flat", "concat", "slice", "reduce", "join"],
  ];
  for (const name of names) {
    const real = proto[name]!;
    Object.defineProperty(proto, name, {
      configurable: true,
      writable: true,
      value(this: unknown[], ...all: unknown[]) {
        counter.work += this.length;
        return real.apply(this, all);
      },
    });
  }
};

/** `which` 有 `count` 条，五十条一页，后面的先扣着。放出来以后，摆出来一共走过多少个。 */
async function workFor(
  page: Page,
  which: "findings.page" | "marks.page",
  count: number,
): Promise<number> {
  await mount(page, { findings: [], marks: [] }, () =>
    page
      .evaluate(
        ([which, count, mark, finding]) => {
          const all = Array.from({ length: count }, (_, nth) => {
            const id = `n${nth}`;
            return which === "marks.page"
              ? { ...mark, id }
              : { ...finding, id, reason: `理由${id}` };
          });
          const pages: unknown[][] = [];
          for (let from = 0; from < count; from += 50) {
            pages.push(all.slice(from, from + 50));
          }
          window.fake.on(which, (params) => {
            const by = "which" in params ? params.which.by : "matching";
            const nth = Number(params.after ?? 0);
            return {
              items: (by === "matching" ? pages[nth] : []) as never[],
              unreadable: [],
              next: pages[nth + 1] ? String(nth + 1) : null,
            };
          });
        },
        [
          which,
          count,
          mark("m"),
          finding("f", {
            views: ["by_chapter"],
            chapter: "c1" as never,
            seen: null,
          }),
        ] as const,
      )
      .then(() => page.evaluate(countWork)),
  );
  await byChapter(page);
  // 标记都在同一句，收成一组；发现没有位置，一条一条摆。
  await expect(
    button(
      page,
      which === "marks.page"
        ? new RegExp(`这一句 ${count} 条`)
        : new RegExp(`^再看 200 条（还有 ${count - 200} 条`),
    ),
  ).toBeVisible({ timeout: 15000 });
  await settle(page);
  return page.evaluate(() => (window as unknown as { work: number }).work);
}

for (const which of ["findings.page", "marks.page"] as const) {
  test(`${which} 五十条一页，从两千五百条到五千条：处理的量跟着条数走，不是翻两番`, async ({
    page,
  }) => {
    test.setTimeout(60000);
    const half = await workFor(page, which, 2500);
    const full = await workFor(page, which, 5000);
    expect(full / half).toBeLessThan(2.5);
  });
}

test("分页的清单：头一页先摆；读到一半没读成的摆出读到的；再试接着读，不重读、不重、不漏；中途切走回来也接着读", async ({
  page,
}) => {
  const ids = Array.from({ length: 9 }, (_, nth) => `n${nth}`);
  await mount(page, {
    findings: ids.map((id, nth) =>
      finding(id, {
        views: ["by_chapter"],
        seen: { at: at("first-p2", nth, nth + 1), quote: "明" },
      }),
    ),
    trouble: { paged: ["findings.page"], stuck: ["findings.page+"] },
  });
  await byChapter(page);
  const reads = async () =>
    (await sent(page, "findings.page")).map(({ params }) => params.after);
  /** 同一句的收在一起，都点开再数。 */
  const listed = async () => {
    const more = page.getByRole("button", { name: /这一句 \d+ 条/ });
    for (const one of await more.all()) {
      if ((await one.getAttribute("aria-expanded")) !== "true") {
        await one.click();
      }
    }
    return (await rows(page).allInnerTexts()).map(
      (text) => /理由(n\d)/.exec(text)![1],
    );
  };
  await expect.poll(listed).toEqual(ids.slice(0, 3));
  // 第二页读到了，第三页还没有，这时切走。
  await page.evaluate(() => {
    window.unstick();
    window.trouble.stuck = ["findings.page++"];
  });
  await settle(page);
  expect(await reads()).toEqual([null, "2"]);
  await button(page, "书库").click();
  await expect(page.locator(".ai7-review")).toBeHidden();
  await page.evaluate(() => window.unstick());
  await page.waitForTimeout(200);
  await page.evaluate(() => {
    window.trouble.broken = ["findings.page++"];
  });
  await button(page, "桂花巷").click();
  await expect.poll(reads).toEqual([null, "2", "3", "3"]);
  await expect(page.getByText("再试一次").first()).toBeVisible();
  await expect.poll(listed).toEqual(ids.slice(0, 6));
  await page.evaluate(() => {
    window.trouble.broken = [];
  });
  await page.getByRole("button", { name: "再试一次" }).first().click();
  await expect.poll(listed).toEqual(ids);
  expect(await reads()).toEqual([null, "2", "3", "3", "3"]);
});

for (const broken of [false, true]) {
  test(`分页的清单：第二页还在路上时清单变了、通知没有到，${broken ? "核对头一页又没读成，能再试" : "自己从头再读"}，不一直停在没读全`, async ({
    page,
  }) => {
    const ids = Array.from({ length: 9 }, (_, nth) => `n${nth}`);
    await mount(page, {
      findings: ids.map((id, nth) =>
        finding(id, {
          views: ["by_chapter"],
          seen: { at: at("first-p2", nth, nth + 1), quote: "明" },
        }),
      ),
      trouble: { paged: ["findings.page"], stuck: ["findings.page+"] },
    });
    await byChapter(page);
    const reads = async () =>
      (await sent(page, "findings.page")).map(({ params }) => params.after);
    const count = page.getByRole("button", { name: /这一句 \d+ 条/ });
    await expect(count).toHaveText(/这一句 3 条/);
    await page.evaluate((broken) => {
      window.fake.change("findings", "first", false);
      if (broken) window.trouble.broken = ["findings.page"];
      window.unstick();
    }, broken);
    if (broken) {
      const retry = page.getByRole("button", { name: "再试一次" }).first();
      await expect(retry).toBeVisible();
      await page.evaluate(() => {
        window.trouble.broken = [];
      });
      await retry.click();
    }
    await expect(count).toHaveText([/这一句 7 条/, /这一句 2 条/]);
    // 没有再变，不会一直重读。
    await settle(page);
    expect(await reads()).toEqual(
      broken ? [null, "2", null, null, "2", "3"] : [null, "2", null, "2", "3"],
    );
  });
}
