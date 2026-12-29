import { existsSync, readdirSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import type { ActData } from "../../src/generated/ActData";
import type { Area } from "../../src/generated/Area";
import type { ReadOp } from "../../src/generated/ReadOp";
import { REPLIES } from "../../src/generated/replies";

// 第三、第四阶段各页共用的几样，各在自己这里测：页面做起来以前，没有别的用例走得到它们。

const PARTS = "/tests/shell/parts.html";
const id = "t" as never;
const book = "first" as never;
const manuscript = "first-manuscript" as never;
const after = null;
const house = { layer: "house" } as const;
const whole = { version: null, after };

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
  "materials",
  "skills",
  "learning",
  "talks",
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
  [
    { name: "review.corrections", params: { manuscript, after } },
    "every_kind",
    ["findings"],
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

  // 第四阶段。
  [
    { name: "documents.kinds", params: { manuscript } },
    "every_kind",
    ["catalog", "findings", "documents", "settings"],
  ],
  [
    { name: "documents.entries", params: { manuscript, document: id, after } },
    "every_standing",
    ["text", "documents"],
  ],
  [{ name: "evaluation.page" }, "own", ["settings"]],
  [
    { name: "evaluation.versions", params: { evaluation: id, after } },
    "some",
    ["settings"],
  ],
  [
    { name: "evaluation.outcomes", params: { book } },
    "every_kind",
    ["settings"],
  ],
  [{ name: "evaluation.calibration", params: { after } }, "some", []],
  [
    { name: "delivery.finals", params: { manuscript } },
    "current",
    ["text", "versions"],
  ],
  [{ name: "delivery.preview", params: { manuscript } }, "ready", []],
  [
    { name: "delivery.packages", params: { manuscript, after } },
    "some",
    ["text", "versions"],
  ],
  [
    { name: "delivery.package", params: { manuscript, delivery: id } },
    "some",
    ["text", "versions"],
  ],
  [
    { name: "maintenance.page", params: { manuscript, after } },
    "every_kind",
    ["text", "versions"],
  ],
  [
    { name: "rules.layer", params: { of: house, search: null, after } },
    "every_origin",
    ["rules"],
  ],
  [
    { name: "rules.versions", params: { of: house, rule: id, after } },
    "some",
    ["rules"],
  ],
  [{ name: "rules.clashes", params: { of: house, after } }, "some", ["rules"]],
  [
    { name: "norms.page", params: { of: null, after } },
    "some",
    ["rules", "materials"],
  ],
  [
    {
      name: "norms.clauses",
      params: { of: house, norm: id, doubtful_only: false, ...whole },
    },
    "every_doubt",
    ["rules", "materials"],
  ],
  [{ name: "words.lists" }, "some", ["rules"]],
  [
    { name: "words.entries", params: { list: id, search: null, ...whole } },
    "some",
    ["rules"],
  ],
  [{ name: "words.draft", params: { list: id, after } }, "unsure", ["rules"]],
  [
    { name: "materials.page", params: { of: null, search: null, after } },
    "every_kind",
    ["materials"],
  ],
  [
    { name: "materials.text", params: { of: null, material: id, after } },
    "translated",
    ["materials"],
  ],
  [
    {
      name: "materials.find",
      params: { manuscript: null, words: ["渡口"], after },
    },
    "some",
    ["materials"],
  ],
  [
    { name: "materials.uses", params: { of: null, material: id, after } },
    "some",
    [],
  ],
  [
    { name: "examples.page", params: { kind: null, book: null, after } },
    "some",
    ["materials"],
  ],
  [{ name: "examples.one", params: { example: id } }, "some", ["materials"]],
  [
    { name: "skills.page", params: { mount: null, after } },
    "every_origin",
    ["skills"],
  ],
  [
    { name: "skills.one", params: { skill: "typos", version: null } },
    "some",
    ["skills"],
  ],
  [
    { name: "skills.versions", params: { skill: "typos", after } },
    "some",
    ["skills"],
  ],
  [
    { name: "skills.impact", params: { skill: "typos", version: null } },
    "in_use",
    [],
  ],
  [{ name: "skills.drafts", params: { after } }, "every_result", ["skills"]],
  [{ name: "skills.draft", params: { draft: id } }, "written", ["skills"]],
  [
    { name: "review.scheme_issues", params: { scheme: id, book: null } },
    "every_trouble",
    ["settings", "skills"],
  ],
  [{ name: "learning.state" }, "on", ["learning"]],
  [
    { name: "learning.suggestions", params: { of: house, state: null, after } },
    "every_state",
    ["learning"],
  ],
  [
    {
      name: "learning.evidence",
      params: { of: { kind: "habit", habit: id }, after },
    },
    "every_kind",
    ["learning"],
  ],
  [{ name: "learning.habits", params: { after } }, "every_state", ["learning"]],
  [
    {
      name: "learning.influences",
      params: { manuscript, of: { kind: "aside", aside: id } },
    },
    "some",
    ["learning"],
  ],
  [{ name: "release.candidates" }, "some", ["skills", "learning"]],
  [
    { name: "release.comparison", params: { comparison: id } },
    "better",
    ["learning"],
  ],
  [
    { name: "release.cards", params: { all: true, after } },
    "every_state",
    ["learning"],
  ],
  [{ name: "release.history", params: { after } }, "some", ["learning"]],
  [
    { name: "release.impact", params: { purpose: "typos", to: "previous" } },
    "some",
    [],
  ],
  [
    { name: "series.one", params: { series: id } },
    "every_standing",
    ["catalog"],
  ],
  [
    {
      name: "series.impact",
      params: { series: id, change: { kind: "delete" } },
    },
    "some",
    [],
  ],
  [
    { name: "series.conflicts", params: { series: id, all: true, after } },
    "every_verdict",
    ["catalog"],
  ],
  [
    { name: "series.grants", params: { series: id } },
    "every_kind",
    ["catalog"],
  ],
  [
    { name: "series.corrections", params: { series: id, after } },
    "some",
    ["catalog"],
  ],
  [
    { name: "returned.chapters", params: { import: id, after } },
    "every_grade",
    [],
  ],
  [{ name: "returned.unplaced", params: { import: id, after } }, "some", []],
  [
    {
      name: "returned.notes",
      params: {
        of: { kind: "round", manuscript, round: id },
        unmatched_only: false,
        after,
      },
    },
    "every_kind",
    ["text", "marks", "versions"],
  ],
  [
    { name: "returned.result", params: { manuscript, round: null } },
    "every_tier",
    ["text", "versions", "findings"],
  ],
  [
    { name: "returned.premises", params: { manuscript, round: id, after } },
    "some",
    ["text", "versions", "findings"],
  ],
  [
    { name: "agreements.page", params: { manuscript, after } },
    "every_state",
    ["versions"],
  ],
  [
    { name: "factcheck.counts", params: { manuscript } },
    "some",
    ["text", "findings"],
  ],
  [
    {
      name: "factcheck.claims",
      params: {
        manuscript,
        filter: {
          standings: [],
          verdicts: [],
          tiers: [],
          chapters: [],
          mark: null,
        },
        after,
      },
    },
    "every_standing",
    ["text", "findings"],
  ],
  [
    { name: "factcheck.claim", params: { manuscript, claim: "c-1" } },
    "wrong",
    ["text", "findings"],
  ],
  [{ name: "search.settings" }, "with_a_backup", ["settings"]],
  [{ name: "clients.page" }, "every_state", []],
  [
    { name: "clients.plan", params: { client: "claude", action: "install" } },
    "install",
    [],
  ],
  [{ name: "settings.quotas" }, "every_state", ["settings"]],
  [{ name: "settings.pools" }, "some", ["settings"]],
  [{ name: "settings.addresses" }, "some", ["settings"]],
  [{ name: "upkeep.state" }, "on", ["tasks", "settings"]],
  [{ name: "connectors.page" }, "every_kind", ["settings"]],
  [
    { name: "inspect.archive", params: { of: house, part: "people", after } },
    "some",
    [],
  ],
  [
    {
      name: "inspect.candidates",
      params: { manuscript, unreviewed_only: false, after },
    },
    "some",
    ["findings"],
  ],
  [{ name: "inspect.sample", params: { manuscript } }, "done", ["findings"]],
  [
    {
      name: "workspace.conversations",
      params: { manuscript, archived: false, after },
    },
    "some",
    ["talks"],
  ],
  [
    {
      name: "workspace.turns",
      params: { manuscript, conversation: id, after },
    },
    "every_kind",
    ["talks"],
  ],
  [{ name: "workspace.folders", params: { manuscript } }, "every_folder", []],
  [
    { name: "workspace.files", params: { manuscript, after } },
    "some",
    ["talks"],
  ],
  [
    {
      name: "workspace.file",
      params: { manuscript, conversation: id, path: "人物.md" },
    },
    "some",
    ["talks"],
  ],
  [
    {
      name: "workspace.proposals",
      params: { manuscript, conversation: id, batch: null, after },
    },
    "every_fate",
    ["text", "marks", "talks"],
  ],
];

const names = FOLLOWS.map(([{ name }]) => name);

/** 有样例应答、但不是读的：办完了说点什么的。 */
const DONE: ActData["name"][] = [
  "review.correct",
  "settings.test",
  "settings.refresh_quota",
  "settings.refresh_models",
  "delivery.prepare",
  "findings.export",
  "norms.open",
  "words.open",
  "materials.add",
  "examples.add",
  "skills.open",
  "returned.open",
  "returned.adjust",
  "returned.confirm",
  "clients.detect",
  "clients.sign_in",
  "clients.check",
  "clients.install",
  "search.test",
  "inspect.diagnostics",
];

/** 这几种读操作各问过几次。 */
const asked = (page: Page) =>
  page.evaluate((names) => {
    const count = Object.fromEntries(names.map((name) => [name, 0]));
    for (const { op } of window.fake.calls) {
      if (op.name in count) count[op.name]! += 1;
    }
    return count;
  }, names as string[]);

test("第三、第四阶段每种读操作：跟着的分区变了就重读，别的分区变了不动", async ({
  page,
}) => {
  // 有样例应答的读操作，一种也不少。
  const known = REPLIES.map(({ data }) => data.name as string);
  expect([...names].sort()).toEqual(
    [...new Set(known)]
      .filter((name) => !(DONE as string[]).includes(name))
      .sort(),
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

test("页面按目录取：各页各接各的目录，没有做的先空着，忘了交出来的说清楚", async ({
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

  const parents = await page.evaluate(() => {
    const { global, book } = window.pages.pagesIn({});
    return Object.fromEntries(
      Object.entries({ ...global, ...book })
        .filter(([, entry]) => entry.under)
        .map(([name, entry]) => [name, entry.under]),
    );
  });
  expect(parents).toEqual({
    import: "library",
    series: "library",
    skills: "knowledge",
    learning: "knowledge",
    appearance: "settings",
    help: "settings",
    developer: "settings",
    returned: "review",
    factcheck: "review",
  });
  const own = [
    ...["tasks", "knowledge", "skills", "series", "learning", "appearance"],
    ...["developer", "help", "review", "factcheck", "documents", "returned"],
    "workspace",
    "book-settings",
  ];
  const joined = await page.evaluate((own) => {
    const Page = () => null;
    return own.map((folder) => {
      const made = { [`../pages/${folder}/index.tsx`]: { Page } };
      const { global, book } = window.pages.pagesIn(made);
      return Object.entries({ ...global, ...book })
        .filter(([, one]) => (one.Page as unknown) === Page)
        .map(([name]) => name);
    });
  }, own);
  expect(joined).toEqual(own.map((name) => [name]));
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

test("不属于哪本书的活写“本社”，不给去稿件的按钮；别的照旧", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.beforeOpen = (fake) => {
      const none = { items: [], unreadable: [], next: null };
      fake.on("tasks.page", ({ group }) =>
        group === "running" ? fake.reply("tasks.page", "fourth_stage") : none,
      );
      fake.on("tasks.counts", () => fake.reply("tasks.counts", "some"));
      fake.on("tasks.one", () => fake.reply("tasks.one", "fourth_stage"));
    };
  });
  await page.goto("/tests/support/app.html");
  await expect(page.locator(".ai7-bar").getByRole("status")).toHaveText(
    "已保存",
  );
  await page.evaluate(() => window.app.go({ page: "tasks" }));
  const row = (name: string) => page.getByRole("article", { name });
  const visit = { name: "去这本书", exact: true };
  await expect(row("翻译资料 · 本社")).toBeVisible();
  await expect(row("翻译资料 · 本社").getByRole("button", visit)).toHaveCount(
    0,
  );
  const other = row("联网核查 · 《渡口》");
  await expect(other.getByRole("button", visit)).toBeVisible();
  // 每一种交出来的东西都有一句话。
  await other.getByRole("button", { name: "详情和用量" }).click();
  await expect(other).toContainText("核实了 14 条，其中 2 条有误");
  await expect(other).toContainText("归纳出 2 条规则建议、1 条习惯");
  await expect(other).not.toContainText("undefined");
});

test("全局四个入口，书内六个入口，返稿和联网核查都选中审阅", async ({
  page,
}) => {
  await page.goto("/tests/support/app.html");
  const global = page.getByRole("navigation", { name: "全局" });
  const book = page.getByRole("navigation", { name: "书内" });
  await expect(book).toBeVisible();
  await page.evaluate(() => window.app.showsUnfinished.set(true));
  await expect(global.getByRole("button")).toHaveText([
    "书库",
    "规范资料",
    "任务",
    "设置",
  ]);
  await expect(book.getByRole("button")).toHaveText([
    "稿件",
    "审阅",
    "文档",
    "交付",
    "对话与专项",
    "本书设置",
  ]);
  for (const sub of ["returned", "factcheck"] as const) {
    await page.evaluate(
      (page) => window.app.go({ page, book: window.fake.books[0]!.summary.id }),
      sub,
    );
    await expect(book.locator('[aria-current="page"]')).toHaveText("审阅");
  }
});

test("设置里的开发者入口随开关出现和消失", async ({ page }) => {
  await page.addInitScript(() => {
    window.beforeOpen = (fake) => {
      fake.on("settings.read", () => fake.reply("settings.read", "one_model"));
      fake.on("settings.providers", () =>
        fake.reply("settings.providers", "every_kind"),
      );
    };
  });
  await page.goto("/tests/support/app.html");
  const global = page.getByRole("navigation", { name: "全局" });
  const developer = global.getByRole("button", { name: "开发者", exact: true });
  await expect(page.getByRole("navigation", { name: "书内" })).toBeVisible();
  await page.evaluate(() => window.app.showsUnfinished.set(true));
  await global.getByRole("button", { name: "设置" }).click();
  await expect(
    page.getByRole("heading", { name: "设置", exact: true }).first(),
  ).toBeVisible();
  await expect(developer).toHaveCount(0);
  const toggle = (on: boolean) =>
    page.evaluate((on) => {
      const fake = window.fake;
      fake.on("settings.read", () => ({
        ...fake.reply("settings.read", "one_model"),
        developer: on,
      }));
      fake.change("settings", null);
    }, on);
  await toggle(true);
  await expect(developer).toBeVisible();
  await developer.click();
  await expect(
    global.getByRole("button", { name: "设置", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await toggle(false);
  await expect(developer).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "开发者", exact: true }),
  ).toHaveCount(0);
});

test("各页补交本机留着的草稿：接上服务就叫，没去过也叫，只叫一次；收着的页摆出来才叫", async ({
  page,
}) => {
  await page.goto(PARTS);
  const resent = () => page.evaluate(() => window.resent);
  await expect.poll(resent).toEqual(["library"]);
  await page.evaluate(() => window.app.showsUnfinished.set(true));
  expect(await resent()).toEqual(["library", "documents"]);
  // 断开再接上：状态又读过一遍，就是接上以后的事都做了。
  const looked = () =>
    page.evaluate(
      () =>
        window.fake.calls.filter(({ op }) => op.name === "system.status")
          .length,
    );
  const before = await looked();
  await page.evaluate(() => window.fake.disconnect());
  await expect.poll(looked).toBeGreaterThan(before);
  await page.evaluate(() => window.app.operations.sync());
  expect(await resent()).toEqual(["library", "documents"]);
});

test("接上以后状态头一次没读成：读准以前不补交，读准了没去过的页也叫，只叫一次", async ({
  page,
}) => {
  await page.addInitScript(() => {
    let fake: Window["fake"];
    Object.defineProperty(window, "fake", {
      configurable: true,
      get: () => fake,
      set: (now) => {
        fake = now;
        fake.data = { data: "unavailable", unlisted: null };
      },
    });
  });
  await page.goto(PARTS);
  const resent = () => page.evaluate(() => window.resent);
  await expect
    .poll(() => page.evaluate(() => window.app.operations.system.value?.data))
    .toBe("unavailable");
  await page.evaluate(() => {
    const { fake } = window;
    fake.data = { data: "ready", unlisted: null };
    fake.hold("system.status");
    fake.disconnect();
  });
  const held = () =>
    page.evaluate(() => {
      const { app, fake } = window;
      return (
        app.link.value.state === "ready" &&
        fake.calls.at(-1)?.op.name === "system.status"
      );
    });
  await expect.poll(held).toBe(true);
  await page.evaluate(() => window.app.showsUnfinished.set(true));
  expect(await resent()).toEqual([]);
  await page.evaluate(() => {
    const { fake } = window;
    let left = 1;
    fake.on("system.status", () => {
      if (left-- > 0) {
        throw window.failure({
          code: "TIMED_OUT",
          reason: { kind: "nothing_written", limit_ms: 30000 },
        });
      }
      return {
        service_version: "0.0.0",
        library_format: 1,
        ...fake.data,
        operations: [],
      };
    });
    fake.release("system.status");
  });
  await expect.poll(resent).toEqual(["library", "documents"]);
  await page.waitForTimeout(1500);
  expect(await resent()).toEqual(["library", "documents"]);
});

test("书库打不开时不补交，打得开了再叫", async ({ page }) => {
  await page.addInitScript(() => {
    let fake: Window["fake"];
    Object.defineProperty(window, "fake", {
      configurable: true,
      get: () => fake,
      set: (now) => {
        fake = now;
        fake.data = { data: "unavailable", unlisted: null };
      },
    });
  });
  await page.goto(PARTS);
  await expect
    .poll(() => page.evaluate(() => window.app.operations.system.value?.data))
    .toBe("unavailable");
  await page.evaluate(() => window.app.operations.sync());
  expect(await page.evaluate(() => window.resent)).toEqual([]);
  await page.evaluate(() => {
    window.fake.data = { data: "ready", unlisted: null };
    window.fake.disconnect();
  });
  await expect
    .poll(() => page.evaluate(() => window.resent))
    .toEqual(["library"]);
});
