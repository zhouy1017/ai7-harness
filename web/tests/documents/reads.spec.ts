// 文档页读回来的东西怎么摆：分数、跳回原句、读不成的时候。

import { expect, type Page, test } from "@playwright/test";
import { button, main, open, openDoc, say, started } from "./helpers";

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

/** 审稿报告带上评分：有半分的、编辑改过的、还没有分的，和旧版带来对不上的。 */
const scored = () => {
  const { fake, server } = window;
  const { score } = fake.reply("documents.one", "report");
  const [first, second, third] = score!.items;
  Object.assign(first!, { full: 200, computed: 145, edited: null });
  Object.assign(second!, { full: 200, computed: 140, edited: 165 });
  Object.assign(third!, { full: 100, computed: null, edited: null });
  score!.total = 885;
  score!.unmatched = [{ name: "旧项目", score: "12.5", comment: null }];
  const one = server.doc("report");
  fake.on("documents.one", () => ({
    summary: one.summary,
    version: one.versions[0]!.meta,
    edits: 0,
    body: one.versions[0]!.body,
    score,
  }));
};

const scores = (page: Page) => page.getByRole("region", { name: "评分" });

test("分数按十分之一分记，画出来除以十：半分、编辑定的、满分、总分都对，旧版带来的原样", async ({
  page,
}) => {
  await open(page, scored);
  await openDoc(page, "内部审稿报告");
  await expect(scores(page)).toContainText("总分 88.5");
  const items = scores(page).locator("summary");
  await expect(items.nth(0)).toContainText("：14.5 / 20");
  await expect(items.nth(1)).toContainText("：16.5 / 20");
  await expect(items.nth(1)).toContainText("编辑定的分");
  await expect(items.nth(2)).toContainText("：还没有分 / 10");
  await expect(scores(page)).toContainText("旧项目 12.5");
});

for (const [where, press] of [
  [
    "正文里引的",
    async (page: Page) => {
      await openDoc(page, "新闻稿（二）");
      await main(page).getByRole("button", { name: "跳到原文" }).click();
    },
  ],
  [
    "评分依据里引的",
    async (page: Page) => {
      await openDoc(page, "内部审稿报告");
      await scores(page).locator("summary").first().click();
      await scores(page)
        .getByRole("button", { name: "跳到原文" })
        .first()
        .click();
    },
  ],
  [
    "牵涉的地方",
    async (page: Page) => {
      await openDoc(page, "新闻稿（二）");
      await button(page, "核对引文").click();
      await page
        .getByRole("list", { name: "牵涉的地方" })
        .getByRole("button", { name: "跳到原文" })
        .first()
        .click();
    },
  ],
] as const) {
  test(`${where}那一句，稿件里已经不是那几个字了：说一声，不选中现在的字`, async ({
    page,
  }) => {
    await open(page, () => {
      const { fake, server } = window;
      const { score } = fake.reply("documents.one", "report");
      const at = { paragraph: "first-p0" as never, start: 0, end: 4 };
      score!.items[0]!.evidence[0]!.seen = [{ at, quote: "山色比去" }];
      const report = server.doc("report");
      const read = {
        summary: report.summary,
        version: report.versions[0]!.meta,
        edits: 0,
        body: report.versions[0]!.body,
        score,
      };
      const two = server.doc("press2");
      const { blocks } = two.versions[0]!.body.sections[0]!;
      for (const block of blocks) {
        if (block.kind === "quote" && block.at) block.text = "山色靠不得的一句";
      }
      fake.on("documents.one", ({ document }) =>
        document === report.summary.id
          ? read
          : {
              ...read,
              summary: two.summary,
              body: two.versions[0]!.body,
              score: null,
            },
      );
      fake.on("documents.affected", () => ({
        items: [
          {
            why: "changed" as never,
            then: "山色比去",
            now: { at, quote: "山色比去" },
          } as never,
        ],
        unreadable: [],
        next: null,
      }));
    });
    await press(page);
    await expect(page.getByText("原来的那几个字已经改过了")).toBeVisible();
    expect(await page.evaluate(() => getSelection()?.toString())).toBe("");
  });
}

test("牵涉的地方重新核对没读成：上一次的照旧摆着，两样都说，再试一次读得回来", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿（二）");
  await button(page, "核对引文").click();
  const places = page
    .getByRole("list", { name: "牵涉的地方" })
    .getByRole("listitem");
  await expect(places.first()).toBeVisible();
  const before = await places.count();
  await page.evaluate(() => {
    window.fake.on("documents.affected", () => {
      throw window.fake.refusal("DOCUMENT_REFUSED", "writing");
    });
    window.fake.change("documents", "first");
  });
  const bar = page.getByRole("region", { name: "稿件改过了" });
  await expect(bar).toContainText("下面是上一次读到的");
  await expect(places).toHaveCount(before);
  await page.evaluate(() =>
    window.fake.on("documents.affected", () =>
      window.fake.reply("documents.affected", "every_reason"),
    ),
  );
  await bar.getByRole("button", { name: "再试一次" }).click();
  await expect(bar).not.toContainText("下面是上一次读到的");
  await expect(places).toHaveCount(before);
});

test("右栏里那个任务读不出来：说一声，不一直写着正在开始", async ({ page }) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await page.evaluate(() =>
    window.fake.on("tasks.one", () => {
      throw window.fake.refusal("TASK_REFUSED", "no_model");
    }),
  );
  await say(page, "短一点");
  await started(page);
  const card = page.locator(".ai7-doc-card");
  await expect(card).toContainText("这个任务现在怎么样，没有读出来。");
  // 原来的钮叫“再试一次”，摆在任务旁边像是再叫 AI 写一次。
  await expect(card.getByRole("button", { name: "再看一次" })).toBeVisible();
  await expect(card).not.toContainText(/没有做|没有改动|再试一次/);
  await expect(card).not.toContainText("正在开始…");
});

test("标题清空了的写“没有标题”；没起名的版本，谁写的只写一遍", async ({
  page,
}) => {
  await open(page, () => {
    window.server.doc("synopsis").summary.title = " ";
  });
  await expect(
    page.getByRole("button", { name: /^没有标题/ }).first(),
  ).toBeVisible();
  await openDoc(page, "新闻稿");
  await button(page, "第 2 版 · 版本").click();
  const first = page
    .getByRole("list", { name: "全部版本" })
    .getByRole("button", { name: /第 1 版/ });
  await expect(first).toContainText("第 1 版 · AI7 写的");
  expect((await first.innerText()).split("AI7 写的")).toHaveLength(2);
});

test("“给谁看”里按回车：不当成开始写", async ({ page }) => {
  await open(page);
  await openDoc(page, "内容简介");
  await button(page, "换一篇，或者另写").click();
  await page.getByRole("button", { name: "另写一篇" }).click();
  await page.getByLabel("给谁看").fill("书店");
  await page.getByLabel("给谁看").press("Enter");
  await say(page, "短一点");
  await expect.poll(() => started(page)).toMatchObject({ audience: "书店" });
  expect(
    await page.evaluate(
      () =>
        window.fake.calls.filter(({ op }) => op.name === "tasks.start").length,
    ),
  ).toBe(1);
});

for (const [what, name] of [
  ["文档清单", "documents.page"],
  ["全部版本", "documents.versions"],
] as const) {
  test(`${what}读到一半没读成：再试一次从没读成的那一页接着读，头一页没变也读得齐`, async ({
    page,
  }) => {
    await page.addInitScript((name) => {
      Object.assign(window, { cutting: name });
    }, name);
    await open(page, () => {
      const { fake } = window;
      const { cutting } = window as unknown as { cutting: string };
      const cut = { "documents.page": true, "documents.versions": true };
      const on = <Item>(
        name: keyof typeof cut,
        after: unknown,
        all: Item[],
      ) => {
        if (name !== cutting) {
          return { items: all, unreadable: [], next: null };
        }
        if (!after) {
          return {
            items: all.slice(0, 1),
            unreadable: [],
            next: "more" as never,
          };
        }
        if (cut[name]) {
          cut[name] = false;
          throw window.failure({
            code: "TIMED_OUT",
            reason: { kind: "nothing_written", limit_ms: 30000 },
          });
        }
        return { items: all.slice(1), unreadable: [], next: null };
      };
      const { server } = window;
      const docs = ["report", "press"].map((id) => server.doc(id).summary);
      fake.on("documents.page", ({ after }) =>
        on("documents.page", after, docs),
      );
      const { versions } = server.doc("report");
      fake.on("documents.versions", ({ after }) =>
        on(
          "documents.versions",
          after,
          [0, 1].map((nth) => ({ ...versions[0]!.meta, number: 2 - nth })),
        ),
      );
    });
    const side = page.getByRole("complementary", { name: "这本书的文档" });
    if (name === "documents.page") {
      await side.getByRole("button", { name: "再试一次" }).click();
    }
    await expect(side).toContainText("新闻稿");
    if (name === "documents.versions") {
      await openDoc(page, "内部审稿报告");
      await page.getByRole("button", { name: /· 版本$/ }).click();
      const rail = page.getByRole("list", { name: "全部版本" });
      await page.getByRole("button", { name: "再试一次" }).click();
      await expect(rail).toContainText("第 1 版 ·");
    }
    await expect(page.getByRole("button", { name: "再试一次" })).toHaveCount(0);
    const asked = await page.evaluate(
      (name) =>
        window.fake.calls.flatMap(({ op }) =>
          op.name === name
            ? [(op.params as { after: string | null }).after]
            : [],
        ),
      name,
    );
    expect(asked).toEqual([null, "more", "more"]);
  });
}
