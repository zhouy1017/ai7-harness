// 审阅页里挑着看、一次办一批：筛选、来回切页签、一键补查、按章全部接受和一步退回、当场换模型。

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
  type Trouble,
} from "./page";

declare global {
  interface Window {
    marks: Mark[];
    /** 稿件里最近能撤的那一步。 */
    last: { intent: string; kind: "decide" | "type" } | null;
    /** 标记读不成。 */
    broken?: boolean;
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
  await filter(page, "章").selectOption({ label: "没能定位的" });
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

test("补查的框写明几处缺口，也写明按改动更新、重读、沿用各几章；稿件改动很大时跟着选的变，没读回来不能开始", async ({
  page,
}) => {
  await mount(page);
  // 两种问法缺口一样多，章数不一样。
  await page.evaluate(() => {
    const { preview } = window.served;
    window.fake.on("tasks.preview", ({ request }) => {
      const book = request.kind === "review" && request.reread === "book";
      return {
        ...preview,
        review: {
          ...preview.review!,
          first: false,
          major: true,
          gaps: 2,
          updated: book ? 2 : 1,
          reread: book ? 3 : 2,
          kept: book ? 5 : 7,
        },
      };
    });
  });
  await button(page, "覆盖与缺口").click();
  await button(page, "一键补查没复核的低把握").click();
  const box = dialog(page);
  const start = box.getByRole("button", { name: "开始补查" });
  const reused = "按改动更新 1 章，重读 2 章，其余 7 章沿用。";
  const through = "按改动更新 2 章，重读 3 章，其余 5 章沿用。";
  await expect(box).toContainText("补 2 处缺口。");
  await expect(box).toContainText(reused);
  await expect(start).toBeDisabled();

  await page.evaluate(() => window.fake.hold("tasks.preview"));
  await box.getByRole("radio", { name: "重新通读全书" }).check();
  await expect(box).not.toContainText(reused);
  await expect(start).toBeDisabled();
  await start.evaluate((one: HTMLButtonElement) => one.click());
  await page.evaluate(() => window.fake.release("tasks.preview"));
  await expect(box).toContainText(through);
  await expect(box).toContainText("补 2 处缺口。");
  await box.getByRole("radio", { name: /标明没有复核/ }).check();
  await expect(box).toContainText(reused);
  await expect(box).toContainText("补 2 处缺口。");
  await box.getByRole("radio", { name: "重新通读全书" }).check();
  await expect(box).toContainText(through);
  await expect(box).toContainText("补 2 处缺口。");
  expect(await sent(page, "tasks.start")).toEqual([]);

  await start.click();
  await expect.poll(() => sent(page, "tasks.start")).toHaveLength(1);
  await expect(box).toHaveCount(0);
  const [only, ...more] = await sent(page, "tasks.start");
  expect(more).toEqual([]);
  expect(only!.params.request).toMatchObject({ reread: "book" });
  expect((await sent(page, "tasks.preview")).at(-1)!.params.request).toEqual(
    only!.params.request,
  );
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
async function mechanicals(page: Page, trouble: Partial<Trouble> = {}) {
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
  await mount(page, { findings, trouble }, () =>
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
      fake.on("marks.page", ({ which }) => {
        if (window.broken) {
          throw window.failure({
            code: "STORAGE_FAILED",
            reason: { kind: "unreadable" },
          });
        }
        return {
          items: window.marks.filter(
            (one) => which.by !== "matching" || one.state === "open",
          ),
          unreadable: [],
          next: null,
        };
      });
      fake.on("marks.change", ({ changes, intent }) => {
        for (const one of changes) {
          if (one.kind === "decide") settle(one.mark, "accepted");
        }
        window.last = { intent, kind: "decide" };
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
    .getByRole("button", { name: "这一章的 5 条全部接受" })
    .click();
  await expect(batch(page)).toContainText("下面这 2 条会写进稿件");
  await batch(page).getByRole("button", { name: "接受这 2 条" }).click();
  await expect(page.getByText("接受了 2 条，已经写进稿件")).toBeVisible();
}

test("按章全部接受：先说几条、跳过几条，只交能接受的；别的章不动", async ({
  page,
}) => {
  await mechanicals(page);
  await page
    .getByRole("region", { name: "一　桂花", exact: true })
    .getByRole("button", { name: "这一章的 5 条全部接受" })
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
  await expect(button(page, "这一章的 3 条全部接受")).toBeVisible();
});

test("全部接受以后一步整批退回；切到覆盖再回来，撤销还在", async ({ page }) => {
  await mechanicals(page);
  await takeTwo(page);
  await button(page, "覆盖与缺口").click();
  await button(page, "批注总览").click();
  await button(page, "撤销这一批").click();
  await expect.poll(() => sent(page, "manuscript.undo")).toHaveLength(1);
  const [undo] = await sent(page, "manuscript.undo");
  const [change] = await sent(page, "marks.change");
  expect(undo!.params.undoes).toBe(change!.params.intent);
  await expect(button(page, "撤销这一批")).toHaveCount(0);
  await expect(button(page, "这一章的 5 条全部接受")).toBeVisible();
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

const openBatch = (page: Page) =>
  page
    .getByRole("region", { name: "一　桂花", exact: true })
    .getByRole("button", { name: "这一章的 5 条全部接受" })
    .click();
const accept = (page: Page) =>
  batch(page).getByRole("button", { name: /^接受这/ });
/** 别处又处置了一条，成了稿件里最近的一步。 */
const someoneElse = (page: Page) =>
  page.evaluate(() => {
    window.last = { intent: "someone-else", kind: "decide" };
  });
/** 点“撤销这一批”：别人的那一步绝不能退。 */
async function neverUndoesOthers(page: Page) {
  await button(page, "撤销这一批").click();
  await expect(page.getByRole("alert").first()).toContainText("不能单退这一批");
  expect(await sent(page, "manuscript.undo")).toHaveLength(0);
}

test("接受以后读历史慢，中间别处又处置了一条：撤销不会退掉别人的", async ({
  page,
}) => {
  await mechanicals(page);
  await openBatch(page);
  await page.evaluate(() => window.fake.hold("manuscript.history"));
  await accept(page).click();
  await expect.poll(() => sent(page, "marks.change")).toHaveLength(1);
  await someoneElse(page);
  await page.evaluate(() => window.fake.release("manuscript.history"));
  await expect(page.getByText("接受了 2 条，已经写进稿件")).toBeVisible();
  await neverUndoesOthers(page);
});

for (const others of [false, true]) {
  test(`接受写下了、回话没到，接上以后${others ? "别处又处置过：不退别人的" : "：撤销退的就是这一批"}`, async ({
    page,
  }) => {
    await mechanicals(page);
    await openBatch(page);
    await page.evaluate(() =>
      window.fake.hold("marks.change", { answered: true }),
    );
    await accept(page).click();
    await expect.poll(() => sent(page, "marks.change")).toHaveLength(1);
    if (others) await someoneElse(page);
    await page.evaluate(() => {
      // 照原来的写号再交，服务认得，不再写一遍。
      window.fake.on("marks.change", () => {});
      window.fake.disconnect();
      window.fake.release("marks.change");
    });
    await expect(page.getByText("接受了 2 条，已经写进稿件")).toBeVisible();
    const changes = await sent(page, "marks.change");
    expect(new Set(changes.map(({ id }) => id)).size).toBe(1);
    if (others) return neverUndoesOthers(page);
    await button(page, "撤销这一批").click();
    await expect.poll(() => sent(page, "manuscript.undo")).toHaveLength(1);
    expect((await sent(page, "manuscript.undo"))[0]!.params.undoes).toBe(
      changes[0]!.params.intent,
    );
  });
}

// 接受以前先核对那几条还是不是编辑看到的，再交。断开在这中间的两种先后，各定死一条：都不用编辑再点，接上以后
// 接着办成，只写一次，撤销退的就是这一批。
for (const [when, checked] of [
  ["核对的答复还没有到", false],
  ["核对完、交出去了，还没有写下", true],
] as const) {
  test(`点了接受，${when}就断开：接上以后自己接着办，只接受一次，撤销退的就是这一批`, async ({
    page,
  }) => {
    await mechanicals(page);
    await openBatch(page);
    await expect(accept(page)).toBeEnabled();
    const held = checked ? ("marks.change" as const) : ("marks.page" as const);
    // 打开时也按段读过标记，只认点了接受以后的。
    const before = await page.evaluate((held) => {
      window.fake.hold(held);
      return window.fake.calls.length;
    }, held);
    const after = (name: string) =>
      page.evaluate(
        ([name, from]) =>
          window.fake.calls.slice(from).filter(({ op }) => op.name === name)
            .length,
        [name, before] as const,
      );
    await accept(page).click();
    await expect.poll(() => after(held)).toBe(1);
    expect(await after("marks.change")).toBe(checked ? 1 : 0);
    await page.evaluate((held) => {
      window.fake.disconnect();
      window.fake.release(held);
    }, held);
    await expect(page.getByText("接受了 2 条，已经写进稿件")).toBeVisible();
    // 没核对成的从头核对；交过的照原来的写号再交，服务认得，不会写两遍。
    const changes = await sent(page, "marks.change");
    expect(changes).toHaveLength(checked ? 2 : 1);
    expect(new Set(changes.map(({ id }) => id)).size).toBe(1);
    expect(await after("marks.page")).toBeGreaterThan(checked ? 0 : 1);
    await button(page, "撤销这一批").click();
    await expect.poll(() => sent(page, "manuscript.undo")).toHaveLength(1);
    expect((await sent(page, "manuscript.undo"))[0]!.params.undoes).toBe(
      changes[0]!.params.intent,
    );
  });
}

/** 全书的修改建议读几页：`size` 条一页，`bad` 是读不出来的那几条。 */
const paging = (page: Page, size: number, bad: string[] = []) =>
  page.evaluate(
    ([size, bad]) => {
      window.fake.on("marks.page", ({ which, after }) => {
        const all = window.marks.filter(
          ({ id, state }) =>
            which.by !== "matching" || (state === "open" && !bad.includes(id)),
        );
        if (which.by !== "matching") {
          return { items: all, unreadable: [], next: null };
        }
        const from = Number(after ?? 0);
        const next = from + size;
        return {
          items: all.slice(from, next),
          unreadable: from === 0 ? bad : [],
          next: next < all.length ? String(next) : null,
        };
      });
    },
    [size, bad] as const,
  );
/** 打开“全部接受”以后，要过几次全书的清单。 */
const listings = async (page: Page) =>
  (await sent(page, "marks.page")).filter(
    ({ params }) =>
      params.which.by === "matching" &&
      params.which.filter.kinds.includes("suggestion"),
  ).length;

test("这一批里有一条的标记读不出来：单独说有几条，别的照样能接受", async ({
  page,
}) => {
  await mechanicals(page);
  await paging(page, 50, ["ok2"]);
  await openBatch(page);
  await expect(batch(page)).toContainText("这一批里有 1 条读不出来");
  await expect(batch(page)).not.toContainText("已经处置过，或者找不到了");
  await expect(accept(page)).toHaveText("接受这 1 条");
  await accept(page).click();
  await expect.poll(() => sent(page, "marks.change")).toHaveLength(1);
  expect((await sent(page, "marks.change"))[0]!.params.changes).toMatchObject([
    { kind: "decide", mark: "ok1" },
  ]);
});

test("读不出来的是别章的，这一批缺的那条其实处置过了：只说处置过，不提别章的", async ({
  page,
}) => {
  await mechanicals(page);
  await paging(page, 50, ["next"]);
  await page.evaluate(() => {
    // 别处拒绝了，这一页还不知道。
    window.marks.find(({ id }) => id === "ok2")!.state = "rejected";
  });
  await openBatch(page);
  await expect(batch(page)).toContainText("有 1 条已经处置过，或者找不到了");
  await expect(batch(page)).not.toContainText("读不出来");
  await expect(accept(page)).toHaveText("接受这 1 条");
});

for (const last of [false, true]) {
  test(`“全部接受”读到${last ? "末" : "头一"}页时切走：不再往下问，回来重读，只照现在的清单和这一批里坏的说`, async ({
    page,
  }) => {
    await mechanicals(page);
    await paging(page, 4, ["ok2", "next"]);
    await page.evaluate(() =>
      window.fake.hold("marks.page", { answered: true }),
    );
    await openBatch(page);
    await expect.poll(() => listings(page)).toBe(1);
    /** 扣着的头一页送到以前，别处拒绝了一条：后面答的都是另一版。 */
    const elsewhere = (again: boolean) =>
      page.evaluate((again) => {
        const { fake } = window;
        window.marks.find(({ id }) => id === "changed")!.state = "rejected";
        fake.change("marks", "first", false);
        fake.release("marks.page");
        if (again) fake.hold("marks.page", { answered: true });
      }, again);
    if (last) {
      // 末页答的已经是另一版：没切走就要从头再读。
      await elsewhere(true);
      await expect.poll(() => listings(page)).toBe(2);
    }
    await button(page, "书库").click();
    await expect(batch(page)).toBeHidden();
    if (last) await page.evaluate(() => window.fake.release("marks.page"));
    else await elsewhere(false);
    // 答复隔几毫秒就到，真要接着问早就问了。
    await page.waitForTimeout(300);
    expect(await listings(page)).toBe(last ? 2 : 1);
    await page.evaluate(() => window.fake.hold("marks.page"));
    await button(page, "桂花巷").click();
    // 没有重读完，不拿切走以前的给按钮。
    await expect(batch(page)).toContainText("正在看这几条能不能接受");
    await expect(accept(page)).toHaveCount(0);
    await page.evaluate(() => window.fake.release("marks.page"));
    await expect(accept(page)).toHaveText("接受这 1 条");
    await expect(batch(page)).toContainText("这一批里有 1 条读不出来");
    await expect(batch(page)).toContainText("有 1 条已经处置过，或者找不到了");
    await expect(batch(page)).not.toContainText("原句已经变了");
    await accept(page).click();
    await expect.poll(() => sent(page, "marks.change")).toHaveLength(1);
    expect((await sent(page, "marks.change"))[0]!.params.changes).toMatchObject(
      [{ kind: "decide", mark: "ok1" }],
    );
  });
}

test("“全部接受”列出来以后，有一条定到了同一段里另一处同样的字：不照旧清单写，列出现在的再由编辑点", async ({
  page,
}) => {
  await mechanicals(page);
  await page.evaluate(() => {
    // “一”在这一段里有两处，“ok2”先定在头一处。抢着那一处的拿掉。
    const one = window.marks.find(({ id }) => id === "ok2")!;
    one.quote = "一";
    one.position = { ...one.position, start: 8, end: 9 };
    const taken = ["clash", "other"];
    window.marks = window.marks.filter(({ id }) => !taken.includes(id));
  });
  await openBatch(page);
  await expect(accept(page)).toHaveText("接受这 2 条");
  await page.evaluate(() => {
    const one = window.marks.find(({ id }) => id === "ok2")!;
    one.position = { ...one.position, start: 12, end: 13 };
  });
  await accept(page).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "刚才在别处改过了" }),
  ).toBeVisible();
  await expect(accept(page)).toHaveText("接受这 2 条");
  expect(await sent(page, "marks.change")).toHaveLength(0);
  await accept(page).click();
  await expect.poll(() => sent(page, "marks.change")).toHaveLength(1);
});

for (const [what, takes] of [
  ["换了一条标记", "new"],
  ["定到了别处", "ok1"],
] as const) {
  test(`“全部接受”列出来以后，同一条发现${what}：重读回来以前旧按钮不在，读回来只交现在的`, async ({
    page,
  }) => {
    await mechanicals(page);
    await openBatch(page);
    await expect(accept(page)).toHaveText("接受这 2 条");
    await page.evaluate((takes) => {
      const { fake, served } = window;
      const old = window.marks.find(({ id }) => id === "ok1")!;
      const moved = { ...old.position, start: 1, end: 2 };
      if (takes === "new") {
        // 原来那条标记还在、还等着处置，位置和字都一样：光比位置挡不住。
        window.marks.push({ ...old, id: takes as never });
        for (const one of served.findings) {
          if (one.mark === "ok1") one.mark = takes as never;
        }
      } else {
        Object.assign(old, { quote: "子", position: moved });
        for (const one of served.findings) {
          if (one.mark === "ok1") one.seen = { at: moved, quote: "子" };
        }
      }
      fake.hold("marks.page");
      fake.change("findings", "first");
    }, takes);
    await expect(batch(page)).toContainText("正在看这几条能不能接受");
    await expect(accept(page)).toHaveCount(0);
    if (takes === "new") {
      await page.evaluate(() => {
        window.marks = window.marks.filter(({ id }) => id !== "ok1");
      });
    }
    await page.evaluate(() => window.fake.release("marks.page"));
    await expect(accept(page)).toHaveText("接受这 2 条");
    await accept(page).click();
    await expect.poll(() => sent(page, "marks.change")).toHaveLength(1);
    expect((await sent(page, "marks.change"))[0]!.params.changes).toMatchObject(
      [{ mark: "ok2" }, { mark: takes }].sort((one) =>
        one.mark === "ok1" ? -1 : 1,
      ),
    );
  });
}

test("“全部接受”切走以后那一轮没读成：不弹提示，回来重读", async ({ page }) => {
  await mechanicals(page);
  await page.evaluate(() => window.fake.hold("marks.page"));
  await openBatch(page);
  await expect.poll(() => listings(page)).toBe(1);
  await button(page, "书库").click();
  await expect(batch(page)).toBeHidden();
  await page.evaluate(() => {
    window.broken = true;
    window.fake.release("marks.page");
  });
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    window.broken = false;
  });
  await button(page, "桂花巷").click();
  await expect(accept(page)).toHaveText("接受这 2 条");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("框开着的时候清单换了：旧的那几条马上不能接受，重算、重试以后只交新的", async ({
  page,
}) => {
  await mechanicals(page);
  await openBatch(page);
  await expect(accept(page)).toHaveText("接受这 2 条");
  // 新的一版里没有头一条了，它在稿件里还等着处置。
  await page.evaluate(() => {
    const { served, fake } = window;
    served.findings = served.findings.filter(({ mark }) => mark !== "ok1");
    fake.hold("marks.page");
    fake.change("findings", "first");
  });
  await expect(button(page, "这一章的 3 条全部接受")).toHaveCount(0);
  await expect(batch(page)).toContainText("正在看这几条能不能接受");
  await expect(accept(page)).toHaveCount(0);
  // 这一次没读成，再试一次：等着的时候也不能照旧的交。
  await page.evaluate(() => {
    const { fake } = window;
    window.broken = true;
    fake.release("marks.page");
  });
  const again = batch(page).getByRole("button", { name: "再试一次" });
  await expect(again).toBeVisible();
  await expect(accept(page)).toHaveCount(0);
  await page.evaluate(() => {
    window.broken = false;
    window.fake.hold("marks.page");
  });
  await again.click();
  await expect(batch(page)).toContainText("正在看这几条能不能接受");
  await expect(accept(page)).toHaveCount(0);
  await page.evaluate(() => window.fake.release("marks.page"));
  await expect(accept(page)).toHaveText("接受这 1 条");
  await accept(page).click();
  await expect.poll(() => sent(page, "marks.change")).toHaveLength(1);
  expect((await sent(page, "marks.change"))[0]!.params.changes).toMatchObject([
    { kind: "decide", mark: "ok2" },
  ]);
});

test("清单只读到第一页：不给“全部接受”，说清为什么；读全了才给", async ({
  page,
}) => {
  await mechanicals(page, {
    paged: ["findings.page"],
    broken: ["findings.page+"],
  });
  const first = page.getByRole("region", { name: "一　桂花", exact: true });
  await expect(first).toContainText("批注没有读全，说不准这一章一共几条");
  await expect(page.getByRole("button", { name: /全部接受$/ })).toHaveCount(0);
  await page.evaluate(() => {
    window.trouble.broken = [];
  });
  await button(page, "再试一次").click();
  await expect(button(page, "这一章的 5 条全部接受")).toBeEnabled();
});

test("框开着的时候清单没核对成：不能接受，说清为什么", async ({ page }) => {
  await mechanicals(page);
  await openBatch(page);
  await expect(accept(page)).toHaveText("接受这 2 条");
  await page.evaluate(() => {
    window.trouble.broken = ["findings.page"];
    window.fake.change("findings", "first");
  });
  await expect(batch(page)).toContainText("这一章的清单没有核对成");
  await expect(accept(page)).toHaveCount(0);
  await batch(page).getByRole("button", { name: "先不接受" }).click();
  await expect(page.getByRole("button", { name: /全部接受$/ })).toHaveCount(0);
});

test("筛过以后全部接受：只算筛出来的", async ({ page }) => {
  await mechanicals(page);
  await filter(page, "章").selectOption({ label: "二　渡口" });
  await button(page, "这一章筛出来的 1 条全部接受").click();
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
