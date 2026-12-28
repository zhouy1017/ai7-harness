import { existsSync, readdirSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import type { Area } from "../../src/generated/Area";
import type { ReadOp } from "../../src/generated/ReadOp";
import { REPLIES } from "../../src/generated/replies";

// 第三阶段四页共用的几样，各在自己这里测：页面做起来以前，没有别的用例走得到它们。

const PARTS = "/tests/shell/parts.html";
const id = "t" as never;
const book = "first" as never;
const manuscript = "first-manuscript" as never;
const after = null;

const AREAS: Area[] = [
  "text",
  "marks",
  "versions",
  "rules",
  "catalog",
  "tasks",
  "findings",
  "documents",
  "settings",
];

/**
 * 每种读操作变了要重读，是跟着哪几个分区。写在这里，不引用产品里的那张表：那张表漏了一个，
 * 页面上就一直是旧的，要在这里红。没有分区的，服务不会通知它变了。
 */
const FOLLOWS: [op: ReadOp, reply: string, areas: Area[]][] = [
  [
    { name: "tasks.page", params: { book: null, group: "running", after } },
    "running",
    ["tasks"],
  ],
  [{ name: "tasks.counts", params: { book: null } }, "some", ["tasks"]],
  [{ name: "tasks.one", params: { book, task: id } }, "running", ["tasks"]],
  [
    { name: "tasks.orders", params: { book, task: id, after } },
    "every_state",
    ["tasks"],
  ],
  [
    {
      name: "tasks.preview",
      params: {
        manuscript,
        request: {
          kind: "review",
          range: { kind: "gaps", chapters: [], states: ["low"] },
          scheme: null,
          reread: "reuse",
        },
      },
    },
    "first_review",
    [],
  ],
  [
    {
      name: "tasks.sends",
      params: { book, task: id, unknown_only: false, after },
    },
    "every_outcome",
    ["tasks"],
  ],
  [
    { name: "tasks.usage", params: { book, task: null } },
    "some_not_reported",
    ["tasks"],
  ],
  [{ name: "review.schemes", params: { book } }, "house", ["settings"]],
  [
    {
      name: "findings.page",
      params: {
        manuscript,
        view: "with_author",
        filter: {
          ids: [],
          chapters: [],
          categories: [],
          sureness: [],
          fates: [],
          // 只看还等着处置的。
          states: ["open"],
          origins: [],
          task: null,
          low: null,
        },
        after,
      },
    },
    "some_handled",
    ["text", "marks", "findings"],
  ],
  [
    { name: "findings.counts", params: { manuscript, task: null } },
    "some",
    ["marks", "findings"],
  ],
  [
    { name: "coverage.book", params: { manuscript } },
    "read",
    ["text", "marks", "findings"],
  ],
  [
    { name: "coverage.chapters", params: { manuscript, after } },
    "many",
    ["text", "marks", "findings"],
  ],
  [
    {
      name: "coverage.gaps",
      params: { manuscript, task: null, states: [], after },
    },
    "every_reason",
    ["text", "marks", "findings"],
  ],
  [
    { name: "documents.page", params: { manuscript, after } },
    "every_kind",
    ["text", "documents"],
  ],
  [
    {
      name: "documents.one",
      params: { manuscript, document: id, version: null },
    },
    "report",
    ["text", "documents"],
  ],
  [
    { name: "documents.versions", params: { manuscript, document: id, after } },
    "every_source",
    ["documents"],
  ],
  [
    { name: "documents.affected", params: { manuscript, document: id, after } },
    "every_reason",
    ["text", "documents"],
  ],
  [
    {
      name: "asides.page",
      params: { manuscript, kind: "rewrite", paragraph: null, after },
    },
    "rewrites",
    ["text", "findings"],
  ],
  [
    { name: "brief.read", params: { manuscript } },
    "nothing_written",
    ["rules"],
  ],
  [
    { name: "rules.book", params: { manuscript, after } },
    "every_kind",
    ["rules"],
  ],
  [{ name: "settings.read" }, "one_model", ["settings"]],
  [{ name: "settings.providers" }, "every_kind", []],
];

const names = FOLLOWS.map(([{ name }]) => name);

/** 这几种读操作各问过几次。 */
const asked = (page: Page) =>
  page.evaluate((names) => {
    const count = Object.fromEntries(names.map((name) => [name, 0]));
    for (const { op } of window.fake.calls) {
      if (op.name in count) count[op.name]! += 1;
    }
    return count;
  }, names as string[]);

test("第三阶段每种读操作：跟着的分区变了就重读，别的分区变了不动", async ({
  page,
}) => {
  // 有样例应答的读操作，一种也不少。
  const known = REPLIES.map(({ data }) => data.name as string);
  expect([...names].sort()).toEqual(
    [...new Set(known)].filter((name) => name !== "settings.test").sort(),
  );
  await page.goto("/tests/support/app.html");
  await expect(page.locator(".ai7-bar").getByRole("status")).toHaveText(
    "已保存",
  );
  await page.evaluate((follows) => {
    const { fake, app } = window;
    for (const [op, which] of follows) {
      fake.on(op.name, (() => fake.reply(op.name, which as never)) as never);
      app.cache.watch(op, () => {});
    }
  }, FOLLOWS);
  const expected = Object.fromEntries(names.map((name) => [name as string, 1]));
  await expect.poll(() => asked(page)).toEqual(expected);
  for (const area of AREAS) {
    await page.evaluate((area) => {
      const shared = area === "catalog" || area === "settings";
      window.fake.change(area, shared ? null : "first");
    }, area);
    for (const [{ name }, , areas] of FOLLOWS) {
      if (areas.includes(area)) expected[name]! += 1;
    }
    await expect.poll(() => asked(page), area).toEqual(expected);
  }
  // 不该动的，等一会儿也没有动。
  await page.waitForTimeout(200);
  expect(await asked(page)).toEqual(expected);
});

test("清单里的一行：推来的不比读到的旧才换上，读到更新的又照读到的", async ({
  page,
}) => {
  await page.goto(PARTS);
  const row = page.getByRole("listitem");
  await expect(row).toHaveText("全面审阅：12 / 40");
  const push = (done: number, later: number) =>
    page.evaluate(
      ([done, later]) => {
        const [read] = window.fake.reply("tasks.page", "running").items;
        window.fake.task({
          ...read!,
          steps: { done: done!, total: 40 },
          changed_at: read!.changed_at + later!,
        });
      },
      [done, later],
    );
  await push(13, 5);
  await expect(row).toHaveText("全面审阅：13 / 40");
  // 一样新的用推来的：清单是听到变化以后才去读的。
  await push(14, 0);
  await expect(row).toHaveText("全面审阅：14 / 40");
  await push(3, -5);
  await expect(row).toHaveText("全面审阅：12 / 40");
  // 重新读到的比推来的新。
  await push(15, 5);
  await expect(row).toHaveText("全面审阅：15 / 40");
  await page.evaluate(() => {
    window.fake.on("tasks.page", () => {
      const all = window.fake.reply("tasks.page", "running");
      const one = all.items[0]!;
      const steps = { done: 16, total: 40 };
      const items = [{ ...one, steps, changed_at: one.changed_at + 9 }];
      return { ...all, items };
    });
    window.fake.change("tasks", null);
  });
  await expect(row).toHaveText("全面审阅：16 / 40");
});

test("页面按目录取：四页各接各的目录，没有做的先空着，忘了交出来的说清楚", async ({
  page,
}) => {
  await page.goto(PARTS);
  // 产品里用的那一份：`src/pages/` 下写了几页就找得到几页，匹配的写法错了，这里就对不上。
  const root = new URL("../../src/pages/", import.meta.url);
  const written = readdirSync(root)
    .map((folder) => `${folder}/index.tsx`)
    .filter((file) => existsSync(new URL(file, root)));
  expect(written.length).toBeGreaterThan(4);
  const found = await page.evaluate(() => Object.keys(window.pages.MADE));
  expect(found.sort()).toEqual(written.map((one) => `../pages/${one}`).sort());

  const four = ["tasks", "knowledge", "review", "documents"];
  const joined = await page.evaluate((four) => {
    const Page = () => null;
    return four.map((folder) => {
      const made = { [`../pages/${folder}/index.tsx`]: { Page } };
      const { global, book } = window.pages.pagesIn(made);
      return Object.entries({ ...global, ...book })
        .filter(([, one]) => (one.Page as unknown) === Page)
        .map(([name]) => name);
    });
  }, four);
  expect(joined).toEqual(four.map((name) => [name]));
  const problem = await page.evaluate(() => {
    try {
      window.pages.pagesIn({ "../pages/review/index.tsx": {} });
      return "没有报错";
    } catch (caught) {
      return String(caught);
    }
  });
  expect(problem).toContain("pages/review/index.tsx 没有交出 Page");
});
