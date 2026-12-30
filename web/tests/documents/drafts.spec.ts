// 文档页里没存的字、没有等到回话的事：离开、断开、放弃、换过服务进程、恢复过备份以后，不丢、不改错、
// 不替编辑再做一遍。

import { expect, type Page, test } from "@playwright/test";
import type { Track } from "../../src/generated/Track";
import { asksAbout, close, lookFirst, notice } from "../library/open";
import { swapIs, swapping } from "../tasks/swaps";
import {
  aim,
  button,
  calls,
  chat,
  left,
  list,
  open,
  openDoc,
  para,
  row,
  saved,
  say,
  started,
  talk,
  type,
  versionRow,
} from "./helpers";

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

const created = (page: Page) => page.getByRole("dialog", { name: "新建文档" });
const wish = (page: Page) => created(page).getByLabel("要求");
const toManuscript = (page: Page) => button(page, "稿件").click();
const toDocuments = (page: Page) => button(page, "文档").click();
const swap = (page: Page) => button(page, "换一篇，或者另写").click();
const target = (page: Page, name: string | RegExp) =>
  page
    .getByRole("list", { name: "这句话对哪一篇做" })
    .getByRole("button", { name });

/** 点关闭，不问，直接关。 */
async function closes(page: Page): Promise<void> {
  await close(page);
  await expect
    .poll(() => page.evaluate(() => window.fake.closeAnswers.at(-1)))
    .toBe(true);
}

type Name =
  | "documents.save"
  | "documents.save_version"
  | "documents.restore"
  | "tasks.start"
  | "tasks.change";
const hold = (page: Page, name: Name, answered = false) =>
  page.evaluate(([name, answered]) => window.fake.hold(name, { answered }), [
    name,
    answered,
  ] as const);

/** 写下了（`landed`）或者没写，回话没送到，服务没了、又起一个新的。`also` 是这时别处做的。 */
async function cutOff(
  page: Page,
  name: Name,
  start: () => Promise<void>,
  { landed, also }: { landed: boolean; also?: (page: Page) => Promise<void> },
): Promise<void> {
  await hold(page, name, landed);
  const before = (await calls(page, name)).length;
  await start();
  await expect.poll(() => calls(page, name)).toHaveLength(before + 1);
  if (also) await also(page);
  const epoch = await page.evaluate(() => {
    window.fake.disconnect();
    return window.fake.epoch;
  });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const link = window.app.link.value;
        return link.state === "ready" ? link.epoch : undefined;
      }),
    )
    .not.toBe(epoch);
  await page.evaluate((name) => window.fake.release(name), name);
}

const check = async (page: Page) => {
  await lookFirst(page);
  await button(page, "查一下结果").click();
};
/** 打开版本那一栏，填名字的框。 */
const versionName = (page: Page) => {
  const name = page.getByRole("textbox", { name: "版本的名字" });
  return {
    fill: async (text: string) => {
      await button(page, "第 2 版 · 版本").click();
      await name.fill(text);
    },
  };
};
/** 这台电脑的盘写不进了。 */
const noDisk = (page: Page) =>
  page.addInitScript(() => {
    IDBDatabase.prototype.transaction = () => {
      throw new DOMException("盘满了", "QuotaExceededError");
    };
  });
const press = (page: Page) =>
  page.evaluate(() => {
    const { versions, working, summary } = window.server.doc("press");
    return { versions, working, summary };
  });

// ---- 手改

test("手改没存上、本机也没记下：关窗口要问；存上了、改回原样了就不问", async ({
  page,
}) => {
  await noDisk(page);
  await open(page);
  await openDoc(page, "新闻稿");
  await hold(page, "documents.save");
  await type(page, "又");
  await asksAbout(page, "文档“新闻稿”的手改", "还没有存好");
  await button(page, "先不关").click();
  await page.evaluate(() => window.fake.release("documents.save"));
  await expect(saved(page)).toHaveText("手改已自动保存，还没存成版本");
  await closes(page);

  await hold(page, "documents.save");
  await type(page, "改");
  await asksAbout(page, "文档“新闻稿”的手改");
  await button(page, "先不关").click();
  await page.evaluate(() => window.fake.release("documents.save"));
  await expect(saved(page)).toHaveText("手改已自动保存，还没存成版本");
  await closes(page);
});

/** 本机那一处写得慢：先占住记手改的库，`unblock` 才放。 */
const slowDisk = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((ready) => {
        const asked = indexedDB.open("ai7-document-drafts", 1);
        asked.onsuccess = () => {
          const store = asked.result
            .transaction("drafts", "readwrite")
            .objectStore("drafts");
          let go = true;
          const all = window as unknown as { unblock(): void };
          all.unblock = () => (go = false);
          const spin = (): void => {
            if (go) store.get("x").onsuccess = spin;
          };
          spin();
          ready();
        };
      }),
  );
const unblock = (page: Page) =>
  page.evaluate(() => (window as unknown as { unblock(): void }).unblock());

test("问着关不关窗口时手改才在本机记下、书库还没有收：不说都存好了", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await hold(page, "documents.save");
  await slowDisk(page);
  await type(page, "只在本机");
  await asksAbout(page, "文档“新闻稿”的手改");
  await unblock(page);
  await expect.poll(() => left(page)).toMatchObject([{ stored: true }]);
  await expect(notice(page)).not.toContainText("文档“新闻稿”的手改");
  await expect(notice(page)).toContainText("窗口先没有关");
  await expect(notice(page)).not.toContainText("都存好了");
  expect((await press(page)).working).toBeUndefined();
});

test("手改只记在本机，问的是别的一样：那一样没有了，也不说都存好了", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await hold(page, "documents.save");
  await type(page, "只在本机");
  await expect.poll(() => left(page)).toMatchObject([{ stored: true }]);
  await versionName(page).fill("送审");
  await asksAbout(page, "给这一版起的名字");
  await page.evaluate(async () => {
    const path = "/src/pages/documents/desk.ts";
    const { deskOf } = (await import(
      /* @vite-ignore */ path
    )) as typeof import("../../src/pages/documents/desk");
    deskOf(window.app).versionNamed("press" as never, "送审");
  });
  await expect(notice(page)).toContainText("窗口先没有关");
  await expect(notice(page)).not.toContainText("都存好了");
});

test("书库收下了，问着的那一句才说都存好了", async ({ page }) => {
  await noDisk(page);
  await open(page);
  await openDoc(page, "新闻稿");
  await hold(page, "documents.save");
  await type(page, "又");
  await asksAbout(page, "文档“新闻稿”的手改");
  await page.evaluate(() => window.fake.release("documents.save"));
  await expect(notice(page)).toContainText("都存好了");
});

// ---- 填到一半的

test("版本的名字填到一半：关窗口要问，说回去就摆出那一栏；清空了、存成了就不问", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await versionName(page).fill("送审");
  await openDoc(page, "内容简介");
  await page
    .getByRole("complementary", { name: "全部版本" })
    .or(page.locator("section[aria-label='全部版本']"))
    .getByRole("button", { name: "收起" })
    .click();
  await toManuscript(page);
  await asksAbout(page, "给这一版起的名字", "还没有存好");
  await button(page, "回去接着填").click();
  const name = page.getByRole("textbox", { name: "版本的名字" });
  await expect(name).toHaveValue("送审");
  await name.fill("");
  await closes(page);
  await name.fill("送审");
  await button(page, "存为版本").click();
  await expect(name).toHaveValue("");
  await closes(page);
});

test("“另写一篇”里给谁看填到一半：关窗口要问，说回去就摆出来；不另写了就不问", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await swap(page);
  await target(page, "另写一篇").click();
  const who = aim(page).getByLabel("给谁看");
  await who.fill("书店");
  await toManuscript(page);
  await asksAbout(page, "“另写一篇”里填的给谁看", "还没有存好");
  await button(page, "回去接着填").click();
  await expect(who).toHaveValue("书店");
  await button(page, "不另写了，改开着的这篇").click();
  await closes(page);
});

test("“另写一篇”照填的开始了：不再问给谁看", async ({ page }) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await swap(page);
  await target(page, "另写一篇").click();
  await aim(page).getByLabel("给谁看").fill("书店");
  await button(page, "开始写").click();
  expect(await started(page)).toMatchObject({ audience: "书店" });
  await closes(page);
});

test("手改本机记下了的，关窗口不问，下回接着交", async ({ page }) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await hold(page, "documents.save");
  await type(page, "记下了");
  await expect.poll(() => left(page)).toMatchObject([{ stored: true }]);
  await closes(page);
});

/** 有一句没交上的手改，关掉软件再打开；`before` 是打开以后、接着交以前别处做的。不去文档页。 */
async function comeBack(page: Page, before: () => void): Promise<void> {
  await open(page);
  await openDoc(page, "新闻稿");
  await hold(page, "documents.save");
  await type(page, "上次的");
  await expect.poll(() => left(page)).toMatchObject([{ stored: true }]);
  await page.goto("/tests/documents/page.html");
  await expect(page.getByRole("status").first()).toHaveText("已保存");
  await page.evaluate(before);
  await page.evaluate(() => window.app.showsUnfinished.set(true));
}

test("本机留着的手改：软件打开就接着交，不用等编辑来文档页", async ({
  page,
}) => {
  await comeBack(page, () => {});
  await expect.poll(() => calls(page, "documents.save")).toHaveLength(1);
  await expect
    .poll(async () => JSON.stringify((await press(page)).working))
    .toContain("新闻稿第二版。上次的");
  await expect(notice(page)).toBeHidden();
});

for (const [why, before, words] of [
  [
    "别处改过",
    () => window.server.elsewhere("press", "别处的一版。"),
    "在别处改过了",
  ],
  [
    "服务不收",
    () => {
      const one = window.server.doc("press");
      one.summary = { ...one.summary, writing: "somebody" as never };
    },
    "服务没有收",
  ],
] as const) {
  test(`本机留着的手改接着交时${why}：不盖，没去文档页的也说一声是哪一本哪一篇`, async ({
    page,
  }) => {
    await comeBack(page, before);
    await expect(notice(page)).toContainText("《桂花巷》的文档“新闻稿”");
    await expect(notice(page)).toContainText(words);
    expect((await press(page)).working).toBeUndefined();
    await toDocuments(page);
    await openDoc(page, "新闻稿");
    await expect(
      page.getByText("新闻稿第二版。上次的").or(para(page)),
    ).toBeVisible();
    await expect(
      page
        .getByRole("alert")
        .filter({ hasText: /还没有存(进去|上)/ })
        .last(),
    ).toBeVisible();
  });
}

test("两份对不上，用我写的：那边没存成版的手改先存成一版，找得回来", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await hold(page, "documents.save");
  await type(page, "我写的");
  await expect.poll(() => calls(page, "documents.save")).toHaveLength(1);
  await page.evaluate(() => {
    const { server, fake } = window;
    const one = server.doc("press");
    const working = structuredClone(one.versions.at(-1)!);
    working.body.sections[0]!.blocks[0] = {
      kind: "paragraph",
      text: "那边手改的。",
    };
    one.working = working;
    one.summary = { ...one.summary, at: { version: 2, edits: 1 } };
    fake.release("documents.save");
  });
  await button(page, "用我写的这一份").click();
  await expect(saved(page)).toHaveText("手改已自动保存，还没存成版本");
  const now = await press(page);
  expect(JSON.stringify(now.versions[2])).toContain("那边手改的。");
  expect(JSON.stringify(now.working)).toContain("新闻稿第二版。我写的");
});

test("两份对不上，用我写的，那边的手改没有先存成一版：不盖，两份都还在", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await hold(page, "documents.save");
  await type(page, "我写的");
  await expect.poll(() => calls(page, "documents.save")).toHaveLength(1);
  await page.evaluate(() => {
    const { server, fake } = window;
    const one = server.doc("press");
    one.working = structuredClone(one.versions[0]!);
    one.summary = { ...one.summary, at: { version: 2, edits: 1 } };
    fake.on("documents.save_version", () => {
      throw fake.refusal("DOCUMENT_REFUSED", "writing");
    });
    fake.release("documents.save");
  });
  await button(page, "用我写的这一份").click();
  await expect(notice(page)).toBeVisible();
  expect(JSON.stringify((await press(page)).working)).toContain(
    "新闻稿第一版。",
  );
  await expect(button(page, "用我写的这一份")).toBeVisible();
  await expect(para(page)).toHaveValue("新闻稿第二版。我写的");
});

/** 编辑写了一半，那边也手改了、还没存成版：两份对不上，等编辑定。 */
async function clash(page: Page): Promise<void> {
  await open(page);
  await openDoc(page, "新闻稿");
  await hold(page, "documents.save");
  await type(page, "我写的");
  await expect.poll(() => calls(page, "documents.save")).toHaveLength(1);
  await page.evaluate(() => {
    window.server.retouched("press", "那边手改甲。", false);
    window.fake.release("documents.save");
  });
  await expect(button(page, "用我写的这一份")).toBeVisible();
}
/** 没有盖：那边的字、编辑的字都在，还等着编辑定。`theirs` 是那边现在的字。 */
async function notOver(page: Page, theirs: string): Promise<void> {
  await expect(button(page, "用我写的这一份")).toBeVisible();
  await expect(para(page)).toHaveValue("新闻稿第二版。我写的");
  const { versions, working } = await press(page);
  expect(JSON.stringify(working ?? versions.at(-1))).toContain(theirs);
  expect(await calls(page, "documents.save")).toHaveLength(1);
}
const SAVE_VERSION = "documents.save_version" as const;
/** 中间恢复过一次备份，书库换了。 */
const restoredOnce = (page: Page) => swapping(page, true);

test("用我写的：替那边存成一版以后、重读以前那边又手改一次，不盖，说清楚；再点才盖，两次手改都找得回来", async ({
  page,
}) => {
  await clash(page);
  await hold(page, SAVE_VERSION, true);
  await button(page, "用我写的这一份").click();
  await expect.poll(() => calls(page, SAVE_VERSION)).toHaveLength(1);
  await page.evaluate(() => {
    window.server.retouched("press", "那边手改乙。");
    window.fake.release("documents.save_version");
  });
  await expect(notice(page)).toContainText("那边刚刚又改过");
  await notOver(page, "那边手改乙。");
  await button(page, "用我写的这一份").click();
  await expect(saved(page)).toHaveText("手改已自动保存，还没存成版本");
  await expect(notice(page)).toBeHidden();
  const now = await press(page);
  expect(JSON.stringify(now.versions)).toContain("那边手改甲。");
  expect(JSON.stringify(now.versions)).toContain("那边手改乙。");
  expect(JSON.stringify(now.working)).toContain("我写的");
});

test("用我写的：替那边存版以前那边又手改一次，服务不收：不盖，说那边又改过了", async ({
  page,
}) => {
  await clash(page);
  await hold(page, SAVE_VERSION);
  await button(page, "用我写的这一份").click();
  await expect.poll(() => calls(page, SAVE_VERSION)).toHaveLength(1);
  await page.evaluate(() => {
    window.server.retouched("press", "那边手改乙。");
    window.fake.release("documents.save_version");
  });
  await expect(notice(page)).toContainText("那边刚刚又改过");
  await notOver(page, "那边手改乙。");
  expect((await press(page)).versions).toHaveLength(2);
});

for (const [what, edited] of [
  ["替那边存了版", true],
  ["那边没有要存的", false],
] as const) {
  test(`用我写的：读到以后、盖上以前恢复过备份（${what}），不盖，编辑重新看`, async ({
    page,
  }) => {
    await clash(page);
    if (!edited) {
      await page.evaluate(() =>
        window.server.elsewhere("press", "那边手改甲。", false),
      );
    }
    const slow = edited ? SAVE_VERSION : ("documents.one" as const);
    await page.evaluate(
      (name) => window.fake.hold(name, { answered: true }),
      slow,
    );
    const before = (await calls(page, slow)).length;
    await button(page, "用我写的这一份").click();
    await expect
      .poll(async () => (await calls(page, slow)).length)
      .toBeGreaterThan(before);
    await restoredOnce(page);
    await page.evaluate((name) => window.fake.release(name), slow);
    await expect(notice(page)).toContainText("恢复或者合并过备份");
    await notOver(page, "那边手改甲。");
  });
}

test("用我写的：盖上去的那次没有写下、服务断了，接上的已经是恢复回来的库：不接着盖", async ({
  page,
}) => {
  await clash(page);
  await cutOff(
    page,
    "documents.save",
    () => button(page, "用我写的这一份").click(),
    {
      landed: false,
      also: (page) =>
        page.evaluate(() => {
          // 恢复回来的库里，那边的手改还没有存成版。
          const one = window.server.doc("press");
          const kept = one.versions.pop()!;
          one.working = { title: kept.title, body: kept.body };
          one.summary = { ...one.summary, at: { version: 2, edits: 1 } };
          window.app.swapped(true);
        }),
    },
  );
  await expect(button(page, "用我写的这一份")).toBeVisible();
  await expect(para(page)).toHaveValue("新闻稿第二版。我写的");
  expect(JSON.stringify((await press(page)).working)).toContain("那边手改甲。");
});

for (const landed of [true, false]) {
  test(`用我写的：替那边存版没有回音（${landed ? "写下了" : "没写下"}）：不说没有换成；查一下只看、照实说；再点盖上，旧提示收走`, async ({
    page,
  }) => {
    await clash(page);
    await cutOff(
      page,
      SAVE_VERSION,
      () => button(page, "用我写的这一份").click(),
      { landed },
    );
    await expect(notice(page)).toContainText(
      "还不知道那边的手改先存成一版了没有",
    );
    await expect(notice(page)).not.toContainText("没有换成");
    await notOver(page, "那边手改甲。");
    await check(page);
    await expect(notice(page)).toContainText(
      landed ? "那边的手改存成第 3 版了" : "那边的手改没有存成一版",
    );
    expect(await calls(page, SAVE_VERSION)).toHaveLength(1);
    await notOver(page, "那边手改甲。");
    await button(page, "用我写的这一份").click();
    await expect(saved(page)).toHaveText("手改已自动保存，还没存成版本");
    await expect(notice(page)).toBeHidden();
    const now = await press(page);
    expect(now.versions).toHaveLength(3);
    expect(JSON.stringify(now.versions[2])).toContain("那边手改甲。");
    expect(JSON.stringify(now.working)).toContain("我写的");
  });
}

test("点了用我写的又说不要：不替那边存版，也不盖，两种写都没有", async ({
  page,
}) => {
  await clash(page);
  await hold(page, "documents.one" as never, true);
  const before = (await calls(page, "documents.one")).length;
  await button(page, "用我写的这一份").click();
  await expect
    .poll(async () => (await calls(page, "documents.one")).length)
    .toBeGreaterThan(before);
  await button(page, "不要我写的，看现在的").click();
  await page.evaluate(() => window.fake.release("documents.one"));
  await expect(button(page, "用我写的这一份")).toHaveCount(0);
  await expect(para(page)).toHaveValue("新闻稿第二版。");
  await page.waitForTimeout(300);
  expect(await calls(page, SAVE_VERSION)).toEqual([]);
  // 只有冲突以前交过的那一次。
  expect(await calls(page, "documents.save")).toHaveLength(1);
  expect(JSON.stringify((await press(page)).working)).toContain("那边手改甲。");
});

test("用我写的：没有回音以后不查、直接再点，盖上了，旧提示一样收走", async ({
  page,
}) => {
  await clash(page);
  await cutOff(
    page,
    SAVE_VERSION,
    () => button(page, "用我写的这一份").click(),
    { landed: true },
  );
  await expect(notice(page)).toContainText("还不知道");
  await button(page, "用我写的这一份").click();
  await expect(saved(page)).toHaveText("手改已自动保存，还没存成版本");
  await expect(notice(page)).toBeHidden();
});

// ---- 写给 AI 的话、“新建”

test("没发出去的话、“新建”里填的：关窗口要问；清空了、说了不要就不问", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await chat(page).fill("短一点");
  await asksAbout(page, "写给 AI、没有发出去的那句话");
  await button(page, "先不关").click();
  await chat(page).fill("");
  await closes(page);

  await button(page, "新建").click();
  await wish(page).fill("五百字");
  await asksAbout(page, "“新建”文档的框里填的");
});

test("“新建”什么也没填，切走再回来：不留，也不说上回没有开始", async ({
  page,
}) => {
  await open(page);
  await button(page, "新建").click();
  await expect(wish(page)).toBeVisible();
  await page.evaluate(() => window.app.go({ page: "library" }));
  await expect(created(page)).toHaveCount(0);
  await page.evaluate(() =>
    window.app.go({ page: "documents", book: "first" as never }),
  );
  await expect(button(page, "新建")).toBeVisible();
  await page.waitForTimeout(300);
  await expect(created(page)).toHaveCount(0);
  await expect(page.getByText("还留着")).toHaveCount(0);
});

test("“新建”填到一半，这本书重新装过：框还摆着，字都在", async ({ page }) => {
  await open(page);
  await button(page, "新建").click();
  await wish(page).fill("要突出校注");
  await page.evaluate(() => {
    window.app.go({ page: "library" });
    window.app.release("first" as never);
  });
  await page.evaluate(() =>
    window.app.open(window.fake.books[0]!.summary, "documents"),
  );
  await expect(wish(page)).toHaveValue("要突出校注");
  await expect(wish(page)).toBeFocused();
});

test("两份“新建”都没有开始成：一份一份接着填，谁也不顶掉谁", async ({
  page,
}) => {
  await open(page);
  await hold(page, "tasks.start");
  // 头一份没有回话以前，同一种的不能再叫写，两份写的不是一种。
  for (const [nth, [what, text]] of (
    [
      ["新闻稿", "第一份"],
      ["书讯", "第二份"],
    ] as const
  ).entries()) {
    await button(page, "新建").click();
    await created(page).getByLabel(what, { exact: true }).check();
    await wish(page).fill(text);
    await created(page).getByRole("button", { name: "开始写" }).click();
    await expect.poll(() => calls(page, "tasks.start")).toHaveLength(nth + 1);
  }
  await page.evaluate(() => {
    const { fake } = window;
    fake.on("tasks.start", () => {
      throw fake.refusal("TASK_REFUSED", "no_model");
    });
    fake.release("tasks.start");
  });
  await expect(wish(page)).toHaveValue("第一份");
  await expect(list(page)).toContainText("还留着");
  await created(page).getByRole("button", { name: "取消" }).click();
  await button(page, "新建").click();
  await expect(wish(page)).toHaveValue("第二份");
  await expect(page.getByText("还留着")).toHaveCount(0);
});

test("换成改另一篇：那边先前选着另写一篇的，换回来，发出去做的是写着的", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "内容简介");
  await swap(page);
  await target(page, "另写一篇").click();
  await openDoc(page, "新闻稿");
  await swap(page);
  await target(page, /^内容简介/).click();
  await expect(aim(page)).toContainText("会改：内容简介");
  await say(page, "短一点");
  expect(await started(page)).toMatchObject({
    kind: "revise",
    document: "synopsis",
  });
});

// ---- 没有等到回话的

test("另写一篇没有回音：提示收走、切走再回来，左栏都写着叫它做的是什么；查了没有开始，话还给编辑", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await cutOff(
    page,
    "tasks.start",
    async () => {
      await button(page, "新建").click();
      await wish(page).fill("要突出校注");
      await created(page).getByRole("button", { name: "开始写" }).click();
    },
    { landed: false },
  );
  const asked = list(page).getByText(
    "有没有开始还说不准：另写一篇新闻稿，对外用，要求：要突出校注",
  );
  await expect(asked).toBeVisible();
  await button(page, "知道了").click();
  await toManuscript(page);
  await toDocuments(page);
  await expect(asked).toBeVisible();
  await expect(button(page, "查一下结果")).toHaveCount(0);
  await asksAbout(page, "还没查清开始了没有");
  await button(page, "先不关").click();
  await lookFirst(page);
  await button(page, "查一下").click();
  await expect(wish(page)).toHaveValue("要突出校注");
  await expect(asked).toHaveCount(0);
  expect(await calls(page, "tasks.start")).toHaveLength(1);
});

for (const [what, kind, restored] of [
  ["书找不到", "book", false],
  ["中间恢复过书库、任务找不到", "task", true],
] as const) {
  test(`叫它改没有回音，查的时候${what}：还是不知道，不说没有开始，话不还给编辑再发`, async ({
    page,
  }) => {
    await open(page);
    await openDoc(page, "新闻稿");
    await page.evaluate((kind) => {
      window.fake.on("tasks.one", () => {
        throw window.failure({ code: "NOT_FOUND", reason: { kind } });
      });
    }, kind);
    await cutOff(page, "tasks.start", () => say(page, "短一点"), {
      landed: false,
      ...(restored && { also: restoredOnce }),
    });
    const waiting = list(page).getByText("有没有开始还说不准");
    await expect(waiting).toBeVisible();
    for (let turn = 0; turn < 2; turn += 1) {
      const before = (await calls(page, "tasks.one")).length;
      await lookFirst(page);
      await list(page).getByRole("button", { name: "查一下" }).click();
      await expect
        .poll(async () => (await calls(page, "tasks.one")).length)
        .toBeGreaterThan(before);
      await page.waitForTimeout(200);
      await expect(waiting).toBeVisible();
    }
    await expect(page.getByText("查过了，没有开始")).toHaveCount(0);
    await expect(page.getByText("查到开始了")).toHaveCount(0);
    await expect(chat(page)).toHaveValue("");
    if (restored) await expect(notice(page)).toContainText(MAYBE_PAID);
    expect(await calls(page, "tasks.start")).toHaveLength(1);
  });
}

test("改这一篇没有回音，清单里看得出已经在写了：不用编辑去查，也不再发一遍", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await cutOff(page, "tasks.start", () => say(page, "短一点"), {
    landed: true,
  });
  await expect(talk(page)).toContainText("查到开始了。");
  await expect(list(page)).not.toContainText("有没有开始还说不准");
  await expect(button(page, "查一下结果")).toHaveCount(0);
  await expect(chat(page)).toHaveValue("");
  expect(await calls(page, "tasks.start")).toHaveLength(1);
});

test("存成了版、回话没送到：查一下认得出来，名字收走，不再存一版", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await button(page, "第 2 版 · 版本").click();
  const name = page.getByRole("textbox", { name: "版本的名字" });
  await name.fill("送审");
  await cutOff(
    page,
    "documents.save_version",
    () => button(page, "存为版本").click(),
    { landed: true },
  );
  await expect(notice(page)).toContainText("还不知道存成了“送审”这一版没有");
  await check(page);
  await expect(notice(page)).toBeHidden();
  await expect(name).toHaveValue("");
  expect(await calls(page, "documents.save_version")).toHaveLength(1);
  expect((await press(page)).versions).toHaveLength(3);
});

test("恢复旧版没有回音：查一下只看，没有恢复就说没有，恢复了就回到现在的样子", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await button(page, "第 2 版 · 版本").click();
  const restore = async () => {
    await lookFirst(page);
    await button(page, "恢复到这一版").click();
    await button(page, "确认恢复").click();
  };
  await versionRow(page, 1).click();
  await cutOff(page, "documents.restore", restore, { landed: false });
  await check(page);
  await expect(notice(page)).toContainText("没有恢复到第 1 版");
  expect(await calls(page, "documents.restore")).toHaveLength(1);
  await lookFirst(page);
  await button(page, "知道了").click();

  await cutOff(page, "documents.restore", restore, { landed: true });
  await check(page);
  await expect(para(page)).toHaveValue("新闻稿第一版。");
  await expect(notice(page)).toBeHidden();
  expect(await calls(page, "documents.restore")).toHaveLength(2);
});

test("取消写作没有回音：查一下只看，还在写就说没有停下", async ({ page }) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await say(page, "短一点");
  await started(page);
  const cancel = page.locator(".ai7-doc-card").getByRole("button", {
    name: "取消",
  });
  await cutOff(page, "tasks.change", () => cancel.click(), { landed: false });
  await check(page);
  await expect(notice(page)).toContainText("没有取消，它还在做");
  expect(await calls(page, "tasks.change")).toHaveLength(1);
});

test("读完这一篇正要存版，服务换过、库也换过了：不照先前读的存", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await button(page, "第 2 版 · 版本").click();
  await page.getByRole("textbox", { name: "版本的名字" }).fill("送审");
  await page.evaluate(() => {
    // 读的回话到了，紧跟着服务就换了：手里的版本号是先前那一个的。
    const { client } = window.app;
    const read = client.read.bind(client);
    client.read = (async (op: never, ...rest: never[]) => {
      const found = await read(op, ...rest);
      if ((op as { name: string }).name === "documents.one") {
        client.read = read as never;
        window.fake.disconnect();
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
      return found;
    }) as never;
  });
  await button(page, "存为版本").click();
  await expect(notice(page)).toContainText("后台服务刚才重新接上过");
  expect(await calls(page, "documents.save_version")).toEqual([]);
  await expect(page.getByRole("textbox", { name: "版本的名字" })).toHaveValue(
    "送审",
  );
});

// ---- 照着别的版本、别的样子做

test("手改先存成了一版、又要同意重发：确认框写的是新的那一版，照它开始", async ({
  page,
}) => {
  await open(page, () => {
    const { fake } = window;
    const sample = fake.reply("tasks.preview", "sent_before_and_unknown");
    fake.on("tasks.preview", () => ({ ...sample, review: null }));
    fake.on("tasks.start", ({ resend }) => {
      if (resend.length === 0) {
        throw fake.refusal("TASK_REFUSED", "resend_unconfirmed");
      }
    });
  });
  await openDoc(page, "新闻稿");
  await type(page, "手改");
  await expect(saved(page)).toHaveText("手改已自动保存，还没存成版本");
  await say(page, "短一点");
  const box = page.getByRole("dialog");
  await expect(box).toContainText("第 3 版");
  await box.getByRole("checkbox").check();
  await box.getByRole("button", { name: "开始" }).click();
  expect(await started(page, 2)).toMatchObject({
    base: { version: 3, edits: 0 },
  });
});

test("头一版没有写成就取消了：不收“改这一篇”，给另写一篇", async ({ page }) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await swap(page);
  await target(page, "另写一篇").click();
  await say(page, "五百字");
  await started(page);
  const fresh = page.getByRole("button", { name: /^新的一篇/ });
  await fresh.click();
  await page.locator("main").getByRole("button", { name: "取消" }).click();
  await expect(page.locator(".ai7-doc-chat")).toContainText(
    "还没有写成任何一版，没有可以改的",
  );
  await chat(page).fill("短一点");
  await expect(button(page, "发送")).toBeDisabled();
  await chat(page).press("Enter");
  expect(await calls(page, "tasks.start")).toHaveLength(1);
  await page
    .locator(".ai7-doc-chat")
    .getByRole("button", { name: "另写一篇", exact: true })
    .click();
  await expect(aim(page)).toContainText("会另写一篇");
});

test("刚叫写的那一篇还没进清单就停下了：不一直说正在开始写", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await swap(page);
  await target(page, "另写一篇").click();
  // 开始了，清单里一直没有它。
  await page.evaluate(() => {
    const { fake, server } = window;
    fake.on("documents.page", () => ({
      items: server.docs
        .filter(({ versions }) => versions.length > 0)
        .map((one) => one.summary),
      unreadable: [],
      next: null,
    }));
  });
  await say(page, "五百字");
  await expect(page.getByText("正在开始写…")).toBeVisible();
  await page.evaluate(() => {
    const [task, detail] = [...window.server.tasks][0]!;
    const summary = { ...detail.summary, state: "failed" as const };
    window.server.tasks.set(task, { ...detail, summary });
    window.fake.change("tasks", "first");
  });
  await expect(page.getByText("正在开始写…")).toHaveCount(0);
  await expect(page.getByText("停下了，没有写成")).toBeVisible();
  await expect(row(page, "新闻稿")).toBeVisible();
});

test("填到一半的版本名字：换一栏、切走再回来还在", async ({ page }) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await button(page, "第 2 版 · 版本").click();
  const name = page.getByRole("textbox", { name: "版本的名字" });
  await name.fill("送营");
  await button(page, "和 AI 改这一篇").click();
  await expect(name).toHaveCount(0);
  await toManuscript(page);
  await toDocuments(page);
  await button(page, "第 2 版 · 版本").click();
  await expect(name).toHaveValue("送营");
});

test("交的时候又打了字：回话来了接着交后打的，两回都存上", async ({ page }) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await page.evaluate(() =>
    window.fake.hold("documents.save", { answered: true }),
  );
  await type(page, "先打的，");
  await expect.poll(() => calls(page, "documents.save")).toHaveLength(1);
  await page.keyboard.type("后打的。");
  await page.evaluate(() => window.fake.release("documents.save"));
  await expect.poll(() => calls(page, "documents.save")).toHaveLength(2);
  await expect(saved(page)).toHaveText("手改已自动保存，还没存成版本");
  await expect(para(page)).toHaveValue("新闻稿第二版。先打的，后打的。");
  expect(
    await page.evaluate(() => window.server.doc("press").working!.body),
  ).toMatchObject({
    sections: [
      { blocks: [{ text: "新闻稿第二版。先打的，后打的。" }, {}, {}] },
    ],
  });
});

test("手改赶上 AI 正在写这一篇，没有收：写的停下以后自己再交，不用编辑去点", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  const writing = (task: string | null) =>
    page.evaluate((task) => {
      const press = window.server.doc("press");
      press.summary = { ...press.summary, writing: task as never };
      window.fake.change("documents", "first");
    }, task);
  await page.evaluate(() => window.fake.hold("documents.save"));
  await type(page, "赶上了。");
  await expect.poll(() => calls(page, "documents.save")).toHaveLength(1);
  // 交到的时候这一篇已经在写了，服务不收。
  await writing("somebody");
  await expect(row(page, "新闻稿")).toContainText("在改…");
  await page.evaluate(() => window.fake.release("documents.save"));
  await expect(row(page, "新闻稿")).toContainText("手改还没存上");
  await page.waitForTimeout(300);
  await writing(null);
  await expect(saved(page)).toHaveText("手改已自动保存，还没存成版本");
  await expect(para(page)).toHaveValue("新闻稿第二版。赶上了。");
});

test("手改先存成一版，那一步没有回音：不说准就不让 AI 开始，话还在", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await type(page, "手改的一句。");
  await expect(saved(page)).toHaveText("手改已自动保存，还没存成版本");
  await page.evaluate(() => window.fake.hold("documents.save_version"));
  await say(page, "短一点");
  await expect
    .poll(() => calls(page, "documents.save_version"))
    .toHaveLength(1);
  await page.evaluate(() => {
    window.fake.disconnect();
    window.fake.release("documents.save_version");
  });
  await expect(chat(page)).toHaveValue("短一点");
  await page.waitForTimeout(300);
  expect(await calls(page, "tasks.start")).toEqual([]);
});

const elsewhere = (page: Page) =>
  page.evaluate(() => window.server.elsewhere("press", "别处的一版。", false));
for (const [what, landed, also, words, not] of [
  ["存成了", true, undefined, "手改存成一版了", "看不出"],
  ["没有存", false, undefined, "手改没有先存成一版", "看不出"],
  [
    "没有存，别处另出了一版",
    false,
    elsewhere,
    "现在有了新的第 3 版",
    "手改存成一版了",
  ],
  ["存成了，别处接着又出了一版", true, elsewhere, "手改存成一版了", "看不出"],
  ["恢复过备份", true, restoredOnce, "恢复或者合并过备份", "手改存成一版了"],
] as const) {
  test(`手改先存成一版没有回音，查一下（${what}）：认准了才说存成了，AI 没有开始改`, async ({
    page,
  }) => {
    await open(page);
    await openDoc(page, "新闻稿");
    await type(page, "手改的一句。");
    await expect(saved(page)).toHaveText("手改已自动保存，还没存成版本");
    await cutOff(page, SAVE_VERSION, () => say(page, "短一点"), {
      landed,
      ...(also && { also }),
    });
    await expect(notice(page)).toContainText("还不知道手改先存成一版了没有");
    await check(page);
    const told = page
      .getByRole("alert")
      .or(talk(page))
      .filter({ hasText: words });
    await expect(told.first()).toBeVisible();
    await expect(told.first()).not.toContainText(not);
    await expect(talk(page)).not.toContainText(not);
    expect(await calls(page, SAVE_VERSION)).toHaveLength(1);
    expect(await calls(page, "tasks.start")).toEqual([]);
    await expect(chat(page)).toHaveValue("短一点");
  });
}

for (const [when, held] of [
  ["头一次读的回话在路上", "first"],
  ["存版的回话在路上", "save"],
  ["存了版、第二次读的回话在路上", "second"],
] as const) {
  test(`叫它改，${when}恢复过备份，那边同一篇同一版是别的字：不开始，说清楚，话还在`, async ({
    page,
  }) => {
    await open(page);
    await openDoc(page, "新闻稿");
    if (held !== "first") {
      await type(page, "手改的一句。");
      await expect(saved(page)).toHaveText("手改已自动保存，还没存成版本");
    }
    const reads = async () => (await calls(page, "documents.one")).length;
    /** 扣住下一次读这一篇的回话。 */
    const holdRead = () =>
      page.evaluate(() =>
        window.fake.hold("documents.one", { answered: true }),
      );
    let before = await reads();
    if (held === "first") await holdRead();
    else await hold(page, SAVE_VERSION, true);
    await say(page, "短一点");
    if (held !== "first") {
      await expect.poll(() => calls(page, SAVE_VERSION)).toHaveLength(1);
    }
    if (held === "second") {
      before = await reads();
      await holdRead();
      await page.evaluate(() => window.fake.release("documents.save_version"));
    }
    if (held !== "save") await expect.poll(reads).toBeGreaterThan(before);
    await restoredOnce(page);
    await page.evaluate(() => {
      // 恢复回来的库里，也正好是这一版、没有手改，字不一样。
      window.server.doc("press").versions.at(-1)!.title = "另一个库里的";
      window.fake.release("documents.save_version");
      window.fake.release("documents.one");
    });
    await expect(notice(page)).toContainText("恢复或者合并过备份");
    await expect(talk(page)).toContainText("AI 没有开始改");
    await expect(chat(page)).toHaveValue("短一点");
    await page.waitForTimeout(300);
    expect(await calls(page, "tasks.start")).toEqual([]);
  });
}

test("叫它改，存版的回话来的时候正在恢复备份：不开始，说清楚，话还在", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await type(page, "手改的一句。");
  await expect(saved(page)).toHaveText("手改已自动保存，还没存成版本");
  await hold(page, SAVE_VERSION, true);
  await say(page, "短一点");
  await expect.poll(() => calls(page, SAVE_VERSION)).toHaveLength(1);
  await swapping(page, false);
  await page.evaluate(() => window.fake.release("documents.save_version"));
  await expect(notice(page)).toContainText("正在恢复备份");
  await expect(chat(page)).toHaveValue("短一点");
  await page.waitForTimeout(300);
  expect(await calls(page, "tasks.start")).toEqual([]);
});

// ---- 查结果的时候这次读也没有成

/** 失败的影响和怎么办说的是这次读，不能摆出来：编辑会当成那次写没有做，再做一遍就花两份钱。 */
async function neverUrges(page: Page): Promise<void> {
  for (const words of ["没有做", "没有改动", "再试一次"]) {
    await expect(page.getByText(words)).toHaveCount(0);
  }
}
/** 查的时候超时。 */
const slowRead = (page: Page, name: "tasks.one" | "documents.one") =>
  page.evaluate((name) => {
    window.fake.on(name, () => {
      throw window.failure({
        code: "TIMED_OUT",
        reason: { kind: "nothing_written", limit_ms: 30000 },
      });
    });
  }, name);

/** 打开“新建”，选上写哪一种。 */
async function startNew(page: Page, what: string): Promise<void> {
  await button(page, "新建").click();
  await created(page).getByLabel(what, { exact: true }).check();
}
const goOn = (page: Page) =>
  created(page).getByRole("button", { name: "开始写" });
/** 右栏里叫它另写一篇新闻稿。 */
async function sayNew(page: Page): Promise<void> {
  await swap(page);
  await target(page, "另写一篇").click();
  await say(page, "要突出校注");
}

test("“新建”开始了、回话没送到，接上以后自动查又断开：留着“查一下结果”，没查清不能再写一篇同样的", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await page.evaluate(() => window.fake.hold("tasks.one"));
  await cutOff(
    page,
    "tasks.start",
    async () => {
      await startNew(page, "新闻稿");
      await created(page).getByRole("button", { name: "开始写" }).click();
    },
    { landed: true },
  );
  // 清单里看得出已经在写了，自己去查，这时服务又断了。
  await expect
    .poll(async () => (await calls(page, "tasks.one")).length)
    .toBeGreaterThan(0);
  await page.evaluate(() => window.fake.disconnect());
  await expect(notice(page)).toContainText(
    "还不知道 AI 开始了没有。点“查一下结果”，只去看，不会再开始一次",
  );
  await expect(notice(page)).toContainText(
    "刚才查过，没有查出来：后台服务断开了。先别再做一次，过一会儿再查。",
  );
  await neverUrges(page);
  await expect(button(page, "查一下结果")).toHaveCount(1);
  await expect(list(page)).toContainText("有没有开始还说不准：另写一篇新闻稿");

  // 同一种的不能再写一篇，别的照常。
  await startNew(page, "新闻稿");
  const go = created(page).getByRole("button", { name: "开始写" });
  await expect(created(page)).toContainText("有没有开始还没查清");
  await expect(go).toBeDisabled();
  await created(page).getByLabel("书讯", { exact: true }).check();
  await expect(go).toBeEnabled();
  await created(page).getByRole("button", { name: "取消" }).click();
  // 从右栏里叫另写一篇，也一样。
  await swap(page);
  await target(page, "另写一篇").click();
  await say(page, "要突出校注");
  await expect(talk(page)).toContainText("有没有开始还没查清");
  await expect(chat(page)).toHaveValue("要突出校注");
  expect(await calls(page, "tasks.start")).toHaveLength(1);
  // 拦下来的那句话自己带着“查一下结果”，只有这一个。
  await expect(notice(page)).toContainText("先不能再来一次");
  await expect(button(page, "查一下结果")).toHaveCount(1);
  const looked = (await calls(page, "tasks.one")).length;
  await button(page, "查一下结果").click();
  await expect
    .poll(async () => (await calls(page, "tasks.one")).length)
    .toBeGreaterThan(looked);

  // 查清了：开始了，也就能再写。
  await page.evaluate(() => window.fake.release("tasks.one"));
  await expect(list(page)).not.toContainText("有没有开始还说不准");
  await expect(button(page, "查一下结果")).toHaveCount(0);
  await startNew(page, "新闻稿");
  await expect(go).toBeEnabled();
  expect(await calls(page, "tasks.start")).toHaveLength(1);
});

test("叫它改没有回音，在左栏查也没有查成：不说没有做，提示和左栏都还能再查，查清了两处都收走", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await slowRead(page, "tasks.one");
  await cutOff(page, "tasks.start", () => say(page, "短一点"), {
    landed: false,
  });
  for (let turn = 0; turn < 2; turn += 1) {
    await lookFirst(page);
    await list(page).getByRole("button", { name: "查一下" }).click();
    await expect(notice(page)).toContainText(
      "刚才查过，没有查出来：等的时间太长",
    );
    await neverUrges(page);
    await expect(button(page, "查一下结果")).toHaveCount(1);
  }
  await lookFirst(page);
  await button(page, "查一下结果").click();
  await expect(notice(page)).toContainText("刚才查过，没有查出来");
  await page.evaluate(() =>
    window.fake.on("tasks.one", () => {
      throw window.failure({ code: "NOT_FOUND", reason: { kind: "task" } });
    }),
  );
  await lookFirst(page);
  await button(page, "查一下结果").click();
  await expect(notice(page)).toContainText("查过了，没有开始");
  await expect(button(page, "查一下结果")).toHaveCount(0);
  await expect(list(page)).not.toContainText("有没有开始还说不准");
  await expect(chat(page)).toHaveValue("短一点");
  expect(await calls(page, "tasks.start")).toHaveLength(1);
});

test("用我写的：替那边存版写下了、没有回音，查的时候没读成：不说没有改动", async ({
  page,
}) => {
  await clash(page);
  await cutOff(
    page,
    SAVE_VERSION,
    () => button(page, "用我写的这一份").click(),
    { landed: true },
  );
  await expect(notice(page)).toContainText("还不知道那边的手改");
  await slowRead(page, "documents.one");
  await check(page);
  await expect(notice(page)).toContainText(
    "刚才查过，没有查出来：等的时间太长，这一步停下了。先别再做一次，过一会儿再查。",
  );
  await neverUrges(page);
  await expect(button(page, "查一下结果")).toBeVisible();
  expect(await calls(page, SAVE_VERSION)).toHaveLength(1);
  expect(await calls(page, "tasks.start")).toEqual([]);
});

for (const from of ["左栏新建", "右栏另写一篇"] as const) {
  test(`叫写新闻稿的回话还在路上，从${from}再叫写一篇新闻稿：不发第二次；有了结果就能再写`, async ({
    page,
  }) => {
    await open(page);
    await openDoc(page, "新闻稿");
    await hold(page, "tasks.start", true);
    await startNew(page, "新闻稿");
    await goOn(page).click();
    await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
    const again = async () => {
      if (from === "左栏新建") await startNew(page, "新闻稿");
      else await sayNew(page);
    };
    await openDoc(page, "新闻稿");
    await again();
    if (from === "左栏新建") {
      await expect(created(page)).toContainText("sample-small");
      await expect(goOn(page)).toBeDisabled();
      await expect(created(page)).toContainText("还在等回话");
      // 别的照常。
      await created(page).getByLabel("书讯", { exact: true }).check();
      await expect(goOn(page)).toBeEnabled();
      await created(page).getByLabel("新闻稿", { exact: true }).check();
    } else {
      await page.waitForTimeout(200);
      expect(await calls(page, "tasks.start")).toHaveLength(1);
      await expect(talk(page)).toContainText("还在等回话");
      await expect(chat(page)).toHaveValue("要突出校注");
    }
    expect(await calls(page, "tasks.start")).toHaveLength(1);
    await page.evaluate(() => window.fake.release("tasks.start"));
    if (from === "左栏新建") {
      await expect(goOn(page)).toBeEnabled();
      await goOn(page).click();
    } else {
      await expect(async () => {
        await chat(page).press("Enter");
        expect(await calls(page, "tasks.start")).toHaveLength(2);
      }).toPass();
    }
    await expect.poll(() => calls(page, "tasks.start")).toHaveLength(2);
  });
}

for (const [how, end] of [
  ["没有办成", { result: "failed" }],
  ["取消了", { result: "cancelled" }],
  ["办成了", { result: "succeeded" }],
] as const) {
  for (const kind of ["backup.restore", "merge.apply"] as const) {
    test(`叫写新闻稿没有回话，接着${kind === "merge.apply" ? "合并" : "恢复"}${how}、马上又断开重接：两处都不能再写一篇新闻稿，还能查`, async ({
      page,
    }) => {
      await open(page);
      await openDoc(page, "新闻稿");
      await slowRead(page, "tasks.one");
      await cutOff(
        page,
        "tasks.start",
        async () => {
          await startNew(page, "新闻稿");
          await goOn(page).click();
        },
        { landed: true },
      );
      await expect(notice(page)).toContainText("还不知道 AI 开始了没有");
      const error = await page.evaluate(
        () =>
          window.failure({
            code: "TIMED_OUT",
            reason: { kind: "nothing_written", limit_ms: 30000 },
          }).error,
      );
      const { result } = end;
      await swapIs(
        page,
        {
          state: "ended",
          end: result === "failed" ? { result, error } : { result },
        },
        kind,
      );
      const epoch = await page.evaluate(() => window.fake.epoch);
      await page.evaluate(() => window.fake.disconnect());
      await expect
        .poll(() =>
          page.evaluate(() => {
            const link = window.app.link.value;
            return link.state === "ready" ? link.epoch : undefined;
          }),
        )
        .not.toBe(epoch);
      await openDoc(page, "新闻稿");
      await startNew(page, "新闻稿");
      // 模型读到了，要是没有拦着，这时就能按。
      await expect(created(page)).toContainText("sample-small");
      await expect(goOn(page)).toBeDisabled();
      await expect(created(page)).toContainText("先不能再来一次");
      // 框里就能查，查不出来的缘由也写在框里。
      await created(page).getByRole("button", { name: "查一下" }).click();
      await expect(created(page)).toContainText("没有查出来");
      await expect(goOn(page)).toBeDisabled();
      await created(page).getByRole("button", { name: "取消" }).click();
      await sayNew(page);
      await expect(talk(page)).toContainText("先不能再来一次");
      await expect(notice(page)).toContainText("先不能再来一次");
      await button(page, "查一下结果").click();
      await expect(notice(page)).toContainText("刚才查过，没有查出来");
      await expect(button(page, "查一下结果")).toHaveCount(1);
      // 角上那条说的是恢复、合并自己没有办成，不算；这一件的几处都不催着再做。
      for (const place of [notice(page), talk(page), list(page)]) {
        await expect(place).not.toContainText(/没有做|没有改动|再试一次/);
      }
      expect(await calls(page, "tasks.start")).toHaveLength(1);
    });
  }
}

test("拦下再写一篇的时候，眼前摆着的是另一件没有回音的事：两件的“查一下结果”都在", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await slowRead(page, "tasks.one");
  await cutOff(
    page,
    "tasks.start",
    async () => {
      await startNew(page, "新闻稿");
      await goOn(page).click();
    },
    { landed: true },
  );
  await expect(notice(page)).toContainText("还不知道 AI 开始了没有");
  await openDoc(page, "新闻稿");
  await cutOff(page, "tasks.start", () => say(page, "短一点"), {
    landed: true,
  });
  await expect(list(page).getByRole("button", { name: "查一下" })).toHaveCount(
    2,
  );
  await sayNew(page);
  await expect(notice(page)).toContainText("先不能再来一次");
  const waiting = await page.evaluate(() =>
    [window.app.notice.value, ...window.app.doubts.value].map((one) =>
      one!.buttons.some(([name]) => name === "查一下结果"),
    ),
  );
  expect(waiting).toEqual([true, true]);
  expect(await calls(page, "tasks.start")).toHaveLength(2);
});

test("一直查不清的“新建”：“不查了”先说可能花两份钱，认了才放开；填过的还在", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await slowRead(page, "tasks.one");
  await cutOff(
    page,
    "tasks.start",
    async () => {
      await startNew(page, "新闻稿");
      await wish(page).fill("五百字");
      await goOn(page).click();
    },
    { landed: true },
  );
  await expect(notice(page)).toContainText("还不知道 AI 开始了没有");
  // 收了提示、切页回来，都还拦着，还能查，也还有出路。
  await lookFirst(page);
  await button(page, "知道了").click();
  await toManuscript(page);
  await toDocuments(page);
  await startNew(page, "新闻稿");
  await expect(goOn(page)).toBeDisabled();
  const drop = created(page).getByRole("button", { name: "不查了" });
  await drop.click();
  await expect(created(page)).toContainText("它可能已经开始了");
  await expect(created(page)).toContainText("花两份钱");
  await expect(goOn(page)).toBeDisabled();
  await button(page, "再等等").click();
  await expect(goOn(page)).toBeDisabled();
  await drop.click();
  await button(page, "认了，不查了").click();
  await expect(goOn(page)).toBeEnabled();
  expect(await calls(page, "tasks.start")).toHaveLength(1);
  await expect(list(page)).not.toContainText("有没有开始还说不准");
  await created(page).getByRole("button", { name: "取消" }).click();
  await expect(button(page, "查一下结果")).toHaveCount(0);
  await button(page, "新建").click();
  await expect(wish(page)).toHaveValue("五百字");
  await goOn(page).click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(2);
});

test("叫它改没有查清：再说一句不发第二次，话还在；左栏“不查了”认了才放开", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await slowRead(page, "tasks.one");
  await cutOff(page, "tasks.start", () => say(page, "短一点"), {
    landed: false,
  });
  await expect(list(page)).toContainText("有没有开始还说不准");
  await say(page, "再短一点");
  await page.waitForTimeout(300);
  expect(await calls(page, "tasks.start")).toHaveLength(1);
  await expect(talk(page)).toContainText("先不能再来一次");
  await expect(chat(page)).toHaveValue("再短一点");
  await expect(button(page, "查一下结果")).toHaveCount(1);
  await list(page).getByRole("button", { name: "不查了" }).click();
  await button(page, "认了，不查了").click();
  await expect(list(page)).not.toContainText("有没有开始还说不准");
  await expect(chat(page)).toHaveValue(/再短一点/);
  await chat(page).press("Enter");
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(2);
});

/** 点开确认框。 */
const asks: Record<string, (page: Page) => Promise<unknown>> = {
  按改动更新: async (page) => {
    await openDoc(page, "新闻稿（二）");
    await button(page, "按改动更新另起一版").click();
  },
  整篇重写: async (page) => {
    await openDoc(page, "新闻稿（二）");
    await button(page, "整篇重写").click();
  },
  重发确认: async (page) => {
    await openDoc(page, "新闻稿");
    await say(page, "短一点");
    await page.getByRole("dialog").getByRole("checkbox").check();
  },
};
for (const [what, ask] of Object.entries(asks)) {
  test(`${what}的确认框开着时恢复过备份，再点开始：不在换上来的库里开始，说清楚，话还在`, async ({
    page,
  }) => {
    const resending = what === "重发确认";
    await open(page, () => {});
    if (resending) {
      await page.evaluate(() => {
        const { fake } = window;
        const sample = fake.reply("tasks.preview", "sent_before_and_unknown");
        fake.on("tasks.preview", () => ({ ...sample, review: null }));
        fake.on("tasks.start", ({ resend }) => {
          if (resend.length === 0) {
            throw fake.refusal("TASK_REFUSED", "resend_unconfirmed");
          }
        });
      });
    }
    await ask(page);
    const go = page.getByRole("dialog").getByRole("button", { name: "开始" });
    await expect(go).toBeEnabled();
    const before = (await calls(page, "tasks.start")).length;
    await restoredOnce(page);
    // 刚换过的那一会儿本来就不让开始，等它过去。
    await page.waitForTimeout(1000);
    if (resending) {
      // 换库以前同意的重发不算了。
      const agree = page.getByRole("dialog").getByRole("checkbox");
      await expect(agree).not.toBeChecked();
      await expect(go).toBeDisabled();
      await agree.check();
    }
    await go.click();
    await page.waitForTimeout(300);
    expect(await calls(page, "tasks.start")).toHaveLength(before);
    await expect(notice(page)).toContainText("恢复或者合并过备份");
    await expect(talk(page)).toContainText("AI 没有开始改");
    if (resending) await expect(chat(page)).toHaveValue("短一点");
  });
}

for (const from of ["新建", "叫它改"] as const) {
  test(`${from}说了“不查了”不等于同意重发：再来一次，服务说以前发过、结果不明的，照旧另外问，同意了才带上号`, async ({
    page,
  }) => {
    await open(page);
    await openDoc(page, "新闻稿");
    await slowRead(page, "tasks.one");
    const start = async () => {
      if (from === "叫它改") return say(page, "短一点");
      await startNew(page, "新闻稿");
      await goOn(page).click();
    };
    // 改这一篇真开始了的，正在写，本来就不能再改。
    const landed = from === "新建";
    await cutOff(page, "tasks.start", start, { landed });
    await expect(list(page)).toContainText("有没有开始还说不准");
    const unknown = await page.evaluate(() => {
      const { fake } = window;
      const sample = fake.reply("tasks.preview", "sent_before_and_unknown");
      fake.on("tasks.preview", () => ({ ...sample, review: null }));
      fake.on("tasks.start", ({ resend }) => {
        if (resend.length === 0) {
          throw fake.refusal("TASK_REFUSED", "resend_unconfirmed");
        }
      });
      return sample.unknown.map(({ attempt }) => attempt);
    });
    await list(page).getByRole("button", { name: "不查了" }).click();
    await button(page, "认了，不查了").click();
    await expect(list(page)).not.toContainText("有没有开始还说不准");
    const box = page.getByRole("dialog");
    const go = box.getByRole("button", { name: /^开始/ });
    if (from === "叫它改") {
      // 不带号交了，服务不收，才问。
      await chat(page).press("Enter");
      await expect.poll(() => calls(page, "tasks.start")).toHaveLength(2);
      expect((await calls(page, "tasks.start"))[1]!.params["resend"]).toEqual(
        [],
      );
    }
    // “新建”填过的自己又摆出来了。
    const agree = box.getByRole("checkbox");
    await expect(agree).toBeVisible();
    await expect(agree).not.toBeChecked();
    await expect(go).toBeDisabled();
    await agree.check();
    const before = (await calls(page, "tasks.start")).length;
    await go.click();
    await expect
      .poll(() => calls(page, "tasks.start"))
      .toHaveLength(before + 1);
    const last = (await calls(page, "tasks.start")).at(-1)!;
    expect(last.params["resend"]).toEqual(unknown);
  });
}

test("重新接上以后状态头一次没读成、第二次读准，没去过文档页：读准以前不登记不补交，读准了恰好一次", async ({
  page,
}) => {
  await comeBack(page, () => {
    const { fake, app } = window;
    const seen = { asked: 0, opens: 0, ready: false };
    Object.assign(window, { seen });
    const open = indexedDB.open.bind(indexedDB);
    indexedDB.open = (name, version) => {
      if (name === "ai7-document-drafts") seen.opens += 1;
      return open(name, version);
    };
    fake.on("system.status", () => {
      seen.asked += 1;
      if (!seen.ready) {
        throw window.failure({
          code: "TIMED_OUT",
          reason: { kind: "nothing_written", limit_ms: 30000 },
        });
      }
      return {
        service_version: "0.0.0",
        library_format: 1,
        data: "ready" as const,
        unlisted: null,
        operations: [],
      };
    });
    // 断开着的时候才说可以补交，接上以后读准了才轮得到。
    const { showsUnfinished } = app;
    const set = showsUnfinished.set.bind(showsUnfinished);
    showsUnfinished.set = () => {};
    const stop = app.link.subscribe((link) => {
      if (link.state === "ready") return;
      set(true);
      stop();
    });
    fake.disconnect();
  });
  const seen = () =>
    page.evaluate(
      () =>
        (window as unknown as { seen: { asked: number; opens: number } }).seen,
    );
  await expect.poll(async () => (await seen()).asked).toBeGreaterThan(0);
  await page.waitForTimeout(300);
  expect((await seen()).opens).toBe(0);
  expect(await calls(page, "documents.save")).toEqual([]);
  expect(await calls(page, "documents.one")).toEqual([]);
  await page.evaluate(() => {
    (window as unknown as { seen: { ready: boolean } }).seen.ready = true;
  });
  await expect.poll(() => calls(page, "documents.save")).toHaveLength(1);
  // 再断开重接一次，也不重登记、不重交。
  await page.evaluate(() => window.fake.disconnect());
  await page.waitForTimeout(1500);
  expect((await seen()).opens).toBe(1);
  expect(await calls(page, "documents.save")).toHaveLength(1);
  await expect
    .poll(async () => JSON.stringify((await press(page)).working))
    .toContain("上次的");
});

const MAYBE_PAID = "换过书库，现在的书库里没有这一次，它可能已经发出去、花过钱";

/** 叫写新闻稿，回话丢了，一时也查不出来；清单里也看不出在写，不会自己去查。 */
async function loseNew(page: Page, wanted = ""): Promise<void> {
  await slowRead(page, "tasks.one");
  await cutOff(
    page,
    "tasks.start",
    async () => {
      await startNew(page, "新闻稿");
      if (wanted) await wish(page).fill(wanted);
      await goOn(page).click();
    },
    { landed: false },
  );
  await expect(list(page)).toContainText("有没有开始还说不准");
}
/** 恢复或者合并办成了。`found` 是换上来的库里那个任务怎么样，空着是没有它。 */
const swapped = async (
  page: Page,
  name: "backup.restore" | "merge.apply",
  found?: "interrupted" | "running",
) => {
  await page.evaluate((state) => {
    const { fake } = window;
    fake.on("tasks.one", () => {
      if (!state) {
        const reason = { kind: "task" as const };
        throw window.failure({ code: "NOT_FOUND", reason });
      }
      const one = fake.reply("tasks.one", "running");
      return { ...one, summary: { ...one.summary, state, plan: null } };
    });
  }, found);
  await swapping(page, true, name);
};

for (const [what, kind] of [
  ["恢复了开始以前的备份", "backup.restore"],
  ["合并过备份", "merge.apply"],
] as const) {
  test(`叫写新闻稿没有回话，${what}，现在的库里没有它：说清楚可能花过钱，不说没有开始；认了“不查了”才发得出第二次`, async ({
    page,
  }) => {
    await open(page);
    await openDoc(page, "新闻稿");
    await loseNew(page);
    await swapped(page, kind);
    await openDoc(page, "新闻稿");
    await startNew(page, "新闻稿");
    await expect(created(page)).toContainText("sample-small");
    await expect(goOn(page)).toBeDisabled();
    await expect(created(page)).toContainText("中间又换过书库");
    await created(page).getByRole("button", { name: "查一下" }).click();
    await expect(created(page)).toContainText(MAYBE_PAID);
    await expect(goOn(page)).toBeDisabled();
    for (const wrong of [/(?<!有)没有开始/, /再点一次/]) {
      await expect(notice(page)).not.toContainText(wrong);
      await expect(created(page)).not.toContainText(wrong);
    }
    await created(page).getByRole("button", { name: "不查了" }).click();
    await expect(created(page)).toContainText("花两份钱");
    expect(await calls(page, "tasks.start")).toHaveLength(1);
    await button(page, "认了，不查了").click();
    await expect(goOn(page)).toBeEnabled();
    await goOn(page).click();
    await expect.poll(() => calls(page, "tasks.start")).toHaveLength(2);
  });
}

for (const [what, state, words] of [
  ["恢复回来有这个任务、停着", "interrupted", "停下了"],
  ["只恢复了别的书、这本查得到", "running", "正在做"],
] as const) {
  test(`叫写新闻稿没有回话，${what}：算开始了，照查到的样子说，不自己再发`, async ({
    page,
  }) => {
    await open(page);
    await openDoc(page, "新闻稿");
    await loseNew(page, "五百字");
    await swapped(page, "backup.restore", state);
    await lookFirst(page);
    await list(page).getByRole("button", { name: "查一下" }).click();
    await expect(notice(page)).toContainText(
      `《桂花巷》（样例作者）：刚才叫 AI 写新闻稿，查到它开始过。中间恢复或者合并过备份，它现在是“${words}”，到任务页去看。`,
    );
    await expect(list(page)).not.toContainText("有没有开始还说不准");
    await expect(button(page, "查一下结果")).toHaveCount(0);
    // 算开始了，填的不又摆出来叫人再写。
    await page.waitForTimeout(300);
    await expect(created(page)).toHaveCount(0);
    expect(await calls(page, "tasks.start")).toHaveLength(1);
  });
}

/** 从别的页回到这本书的文档。 */
const backTo = (page: Page, nth = 0) =>
  page.evaluate(
    (nth) => window.app.open(window.fake.books[nth]!.summary, "documents"),
    nth,
  );
const DROPPED = "有没有开始没查清，可能已经开始写了";
for (const where of ["左栏", "任务页", "左栏，正在正文打字"] as const) {
  test(`“新建”在${where}认了“不查了”，再摆出来：填的都在，不说没有开始，也不自己再发`, async ({
    page,
  }) => {
    await open(page);
    await openDoc(page, "新闻稿");
    await loseNew(page, "五百字");
    if (where === "任务页") {
      await page.evaluate(() => {
        window.fake.on("tasks.page", () =>
          window.fake.reply("tasks.page", "empty"),
        );
        window.app.go({ page: "tasks" });
      });
      const held = page.locator(".ai7-tasks").getByRole("status");
      await held.getByRole("button", { name: "不查了" }).click();
      await held.getByRole("button", { name: "认了，不查了" }).click();
      await backTo(page);
    } else {
      await list(page).getByRole("button", { name: "不查了" }).click();
      const sure = button(page, "认了，不查了");
      if (where === "左栏") await sure.click();
      else {
        await para(page).click();
        await sure.evaluate((one) => (one as HTMLButtonElement).click());
        await expect(list(page)).toContainText(DROPPED);
        await expect(created(page)).toHaveCount(0);
        await button(page, "新建").click();
      }
    }
    await expect(created(page)).toContainText(DROPPED);
    await expect(wish(page)).toHaveValue("五百字");
    await expect(page.getByText("没有开始写")).toHaveCount(0);
    // 去别的页再回来，还是这么说。
    await page.evaluate(() => window.app.go({ page: "settings" }));
    await expect(created(page)).toHaveCount(0);
    await backTo(page);
    await expect(created(page)).toContainText(DROPPED);
    await expect(page.getByText("没有开始写")).toHaveCount(0);
    expect(await calls(page, "tasks.start")).toHaveLength(1);
  });
}

for (const first of ["桂花巷", "渡口"] as const) {
  test(`两本书都叫写新闻稿、都没查清（先是《${first}》）：任务页认得出是哪一本，放开《渡口》，《桂花巷》仍占着`, async ({
    page,
  }) => {
    await open(page);
    const nth = { 桂花巷: 0, 渡口: 1 };
    const visit = async (title: keyof typeof nth) => {
      await backTo(page, nth[title]);
      await expect(
        list(page).getByRole("button", { name: "新建" }),
      ).toBeVisible();
    };
    const lose = async (title: keyof typeof nth) => {
      await visit(title);
      await loseNew(page);
    };
    const second = first === "渡口" ? "桂花巷" : "渡口";
    await lose(first);
    await lose(second);
    await page.evaluate(() => {
      window.fake.on("tasks.page", () =>
        window.fake.reply("tasks.page", "empty"),
      );
      window.app.go({ page: "tasks" });
    });
    const held = page.locator(".ai7-tasks").getByRole("status");
    await expect(held).toHaveCount(2);
    const that = held.filter({
      hasText: "《渡口》（样例作者）：刚才叫 AI 写新闻稿",
    });
    await expect(that).toHaveCount(1);
    await that.getByRole("button", { name: "不查了" }).click();
    await expect(that).toContainText(
      "《渡口》（样例作者）：叫 AI 写新闻稿的那一次，不查了吗",
    );
    await that.getByRole("button", { name: "认了，不查了" }).click();
    await expect(held).toHaveCount(1);
    await expect(held).toContainText(
      "《桂花巷》（样例作者）：刚才叫 AI 写新闻稿",
    );
    await visit("桂花巷");
    await startNew(page, "新闻稿");
    await expect(created(page)).toContainText("sample-small");
    await expect(goOn(page)).toBeDisabled();
    await created(page).getByRole("button", { name: "取消" }).click();
    await visit("渡口");
    // 认了不查的那一份，回来自己又摆出来。
    await expect(created(page)).toBeVisible();
    await expect(goOn(page)).toBeEnabled();
    expect(await calls(page, "tasks.start")).toHaveLength(2);
  });
}

for (const from of ["新建", "整篇重写"] as const) {
  test(`${from}：框里勾着同意重发的时候，上一笔认了“不查了”，还是那几次也要重新勾`, async ({
    page,
  }) => {
    await open(page);
    await openDoc(page, "新闻稿（二）");
    await page.evaluate(() => {
      const { fake } = window;
      const sample = fake.reply("tasks.preview", "sent_before_and_unknown");
      fake.on("tasks.preview", () => ({ ...sample, review: null }));
    });
    const box = page.getByRole("dialog");
    const go = box.getByRole("button", { name: /^开始/ });
    const agree = box.getByRole("checkbox");
    const ask = async () => {
      if (from === "新建") await startNew(page, "新闻稿");
      else await button(page, "整篇重写").click();
      await agree.check();
    };
    await slowRead(page, "tasks.one");
    const start = async () => {
      await ask();
      await go.click();
    };
    await cutOff(page, "tasks.start", start, { landed: false });
    await expect(list(page)).toContainText("有没有开始还说不准");
    await openDoc(page, "新闻稿（二）");
    await ask();
    await expect(go).toBeDisabled();
    await box.getByRole("button", { name: "不查了" }).click();
    await expect(agree).toBeChecked();
    await box.getByRole("button", { name: "认了，不查了" }).click();
    await expect(agree).not.toBeChecked();
    await expect(go).toBeDisabled();
    await agree.check();
    await expect(go).toBeEnabled();
    expect(await calls(page, "tasks.start")).toHaveLength(1);
  });
}

test("已经重连、状态还没读准，旧的状态说书库是好的，这时才放开补交：读准以前不登记不读不写，读准了各一次", async ({
  page,
}) => {
  await comeBack(page, () => {
    const { fake, app } = window;
    const seen = { opens: 0, state: "" };
    Object.assign(window, { seen });
    const open = indexedDB.open.bind(indexedDB);
    indexedDB.open = (name, version) => {
      if (name === "ai7-document-drafts") seen.opens += 1;
      return open(name, version);
    };
    fake.hold("system.status");
    // 接上了、状态还扣着的时候，才放开。
    const { showsUnfinished, operations, link } = app;
    const set = showsUnfinished.set.bind(showsUnfinished);
    showsUnfinished.set = () => {};
    let cut = false;
    link.subscribe(({ state }) => {
      if (state !== "ready") cut = true;
      else if (cut && !seen.state) {
        setTimeout(() => {
          seen.state = `${link.value.state} ${operations.judged.value} ${operations.system.value?.data}`;
          set(true);
        }, 100);
      }
    });
    fake.disconnect();
  });
  const seen = () =>
    page.evaluate(
      () =>
        (window as unknown as { seen: { opens: number; state: string } }).seen,
    );
  await expect.poll(async () => (await seen()).state).toBe("ready false ready");
  await page.waitForTimeout(400);
  expect((await seen()).opens).toBe(0);
  expect(await calls(page, "documents.save")).toEqual([]);
  expect(await calls(page, "documents.one")).toEqual([]);
  await page.evaluate(() => window.fake.release("system.status"));
  await expect.poll(() => calls(page, "documents.save")).toHaveLength(1);
  await page.waitForTimeout(400);
  expect((await seen()).opens).toBe(1);
  expect(await calls(page, "documents.save")).toHaveLength(1);
  await expect
    .poll(async () => JSON.stringify((await press(page)).working))
    .toContain("新闻稿第二版。上次的");
});

for (const done of [false, true]) {
  test(`“新建”框开着时${done ? "换过书库" : "正在换书库"}：点开始不开始，说清楚，填的留着；换好了看过再点才开始`, async ({
    page,
  }) => {
    await open(page);
    await openDoc(page, "新闻稿");
    await startNew(page, "书讯");
    await wish(page).fill("要突出校注");
    await expect(goOn(page)).toBeEnabled();
    await swapping(page, done);
    await goOn(page).click();
    await page.waitForTimeout(300);
    expect(await calls(page, "tasks.start")).toEqual([]);
    await expect(created(page).getByRole("alert")).toContainText(
      done ? "中间恢复或者合并过备份，AI 没有开始" : "正在恢复备份",
    );
    await expect(wish(page)).toHaveValue("要突出校注");
    await expect(created(page).getByLabel("书讯")).toBeChecked();
    if (!done) await swapping(page, true);
    if (!done) await goOn(page).click();
    await goOn(page).click();
    expect(await started(page)).toMatchObject({ asked: "要突出校注" });
  });
}

test("右栏另写一篇，正在换书库：不开始，说清楚，话还在", async ({ page }) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await swap(page);
  await target(page, "另写一篇").click();
  await swapping(page, false);
  await say(page, "要突出校注");
  await page.waitForTimeout(300);
  expect(await calls(page, "tasks.start")).toEqual([]);
  await expect(talk(page)).toContainText("正在恢复备份");
  await expect(chat(page)).toHaveValue("要突出校注");
});

/**
 * 到任务页把结果不明的头一次重发，服务也说不准发没发；`done` 是发成了。返回任务页上待查的那一条。
 */
const resendElsewhere = async (page: Page, done = false) => {
  await page.evaluate((done) => {
    const { fake } = window;
    const waiting = fake.reply("tasks.page", "needs_editor");
    const unknown = fake.reply("tasks.preview", "sent_before_and_unknown");
    fake.on("tasks.page", ({ group }) => ({
      items:
        group === "needs_editor"
          ? [{ ...waiting.items[0]!, actions: ["resend" as const] }]
          : [],
      unreadable: [],
      next: null,
    }));
    fake.on("tasks.sends", () => ({
      items: unknown.unknown.slice(0, 1),
      unreadable: [],
      next: null,
    }));
    fake.on("tasks.change", () => {
      if (done) return;
      throw window.failure({
        code: "OUTCOME_UNKNOWN",
        reason: { kind: "no_receipt" },
      });
    });
    fake.change("tasks", null);
    window.app.go({ page: "tasks" });
  }, done);
  const tasks = page.locator(".ai7-tasks");
  const resend = tasks.getByRole("button", { name: "看说明，再决定重发" });
  await resend.click();
  await page.getByRole("button", { name: "看过了，重发这 1 次" }).click();
  const held = tasks.getByRole("status").filter({ hasText: "还没查清" });
  if (done) {
    await expect.poll(() => calls(page, "tasks.change")).toHaveLength(1);
    // 有了回话，这一条才又点得动。
    await expect(resend).toBeEnabled();
  } else await expect(held).toHaveCount(1);
  return held;
};
const sentBefore = (page: Page) =>
  page.evaluate(() => {
    const { fake } = window;
    const sample = fake.reply("tasks.preview", "sent_before_and_unknown");
    fake.on("tasks.preview", () => ({ ...sample, review: null }));
  });

test("任务页重发的那一次没查清：“新建”里的同意重发带着它，也先不让交，框里能查、能不查了", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await sentBefore(page);
  await resendElsewhere(page);
  await backTo(page);
  await startNew(page, "新闻稿");
  await created(page).getByRole("checkbox").check();
  await expect(goOn(page)).toBeDisabled();
  const inBox = created(page).getByRole("status");
  await expect(inBox).toContainText("里结果不明的那几次");
  await inBox.getByRole("button", { name: "不查了" }).click();
  await inBox.getByRole("button", { name: "认了，不查了" }).click();
  await expect(created(page).getByRole("checkbox")).not.toBeChecked();
  await expect(goOn(page)).toBeDisabled();
  await created(page).getByRole("checkbox").check();
  await expect(goOn(page)).toBeEnabled();
  expect(await calls(page, "tasks.start")).toEqual([]);
});

test("整篇重写同意了重发、正等着读，那一次在任务页交过又不查了：不拿旧的同意开始", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿（二）");
  await sentBefore(page);
  await button(page, "整篇重写").click();
  const box = page.getByRole("dialog");
  await box.getByRole("checkbox").check();
  await page.evaluate(() => window.fake.hold("documents.one"));
  const before = (await calls(page, "documents.one")).length;
  await box.getByRole("button", { name: /^开始/ }).click();
  await expect
    .poll(async () => (await calls(page, "documents.one")).length)
    .toBeGreaterThan(before);
  const held = await resendElsewhere(page);
  await held.getByRole("button", { name: "不查了" }).click();
  await held.getByRole("button", { name: "认了，不查了" }).click();
  await backTo(page);
  await page.evaluate(() => window.fake.release("documents.one"));
  await expect(talk(page)).toContainText("刚才在别处交过、又没有查清");
  expect(await calls(page, "tasks.start")).toEqual([]);
});

// ---- 恢复回来的，和换过书库以后照什么定

const SEND_AGAIN = "备份以后做过的可能会重新发送，再算一次钱";
const known = (page: Page) =>
  page
    .getByRole("dialog")
    .getByRole("checkbox", { name: /知道了，还是要开始/ });
/** 开始写、开始改的那个钮。 */
const begin = (page: Page) =>
  page.getByRole("dialog").getByRole("button", { name: /^开始/ });

/** 两种开始的框：新写一篇，和点按钮叫它改。 */
const BEGINS: Record<string, (page: Page) => Promise<unknown>> = {
  新建: async (page) => {
    await openDoc(page, "新闻稿");
    await startNew(page, "书讯");
    await wish(page).fill("要突出校注");
  },
  整篇重写: async (page) => {
    await openDoc(page, "新闻稿（二）");
    await button(page, "整篇重写").click();
  },
};

for (const [what, ask] of Object.entries(BEGINS)) {
  test(`${what}，预览说里面有从备份恢复的：先说可能再算一次钱，勾了才能开始，带着记号交`, async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(() => {
      const { fake } = window;
      const sample = fake.reply("tasks.preview", "restored_and_unfinished");
      fake.on("tasks.preview", () => ({
        ...sample,
        review: null,
        unknown: [],
        missing: [],
      }));
    });
    await ask(page);
    await expect(page.getByRole("dialog")).toContainText(SEND_AGAIN);
    await expect(begin(page)).toBeDisabled();
    expect(await calls(page, "tasks.start")).toEqual([]);
    await known(page).check();
    await begin(page).click();
    await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
    const [only] = await calls(page, "tasks.start");
    expect(only!.params).toMatchObject({ saw_restored: true, resend: [] });
  });

  test(`${what}，没有从备份恢复的：不多问，也不带记号`, async ({ page }) => {
    await open(page);
    await ask(page);
    await expect(begin(page)).toBeEnabled();
    await expect(known(page)).toHaveCount(0);
    await begin(page).click();
    await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
    const [only] = await calls(page, "tasks.start");
    expect(only!.params).not.toHaveProperty("saw_restored");
  });
}

for (const [from, act] of [
  [
    "新建",
    async (page: Page) => {
      await BEGINS["新建"]!(page);
      await begin(page).click();
    },
  ],
  [
    "叫它改",
    async (page: Page) => {
      await openDoc(page, "新闻稿");
      await say(page, "要突出校注");
    },
  ],
  [
    "右栏另写一篇",
    async (page: Page) => {
      await openDoc(page, "新闻稿");
      await sayNew(page);
    },
  ],
] as const) {
  test(`${from}交了，服务说里面有从备份恢复的没认过：摆出来问，要求还在，勾了才再交`, async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(() => {
      const { fake } = window;
      fake.on("tasks.start", ({ saw_restored }) => {
        if (!saw_restored) {
          throw fake.refusal("TASK_REFUSED", "restored_unconfirmed");
        }
      });
    });
    await act(page);
    await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
    await expect(page.getByRole("dialog")).toContainText(SEND_AGAIN);
    await expect(begin(page)).toBeDisabled();
    if (from !== "叫它改") await expect(wish(page)).toHaveValue("要突出校注");
    await known(page).check();
    await begin(page).click();
    await expect.poll(() => calls(page, "tasks.start")).toHaveLength(2);
    const [, second] = await calls(page, "tasks.start");
    expect(second!.params).toMatchObject({ saw_restored: true });
    expect(JSON.stringify(second!.params)).toContain("要突出校注");
  });
}

/** 钮是灰的，硬点也不交。 */
const cannotYet = async (page: Page) => {
  await expect(begin(page)).toBeDisabled();
  await expect(page.getByRole("dialog")).toContainText(
    "照现在的重新读过才能定",
  );
  await begin(page).evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
  });
  await page.waitForTimeout(200);
  expect(await calls(page, "tasks.start")).toEqual([]);
};
const broken = (page: Page, now: boolean) =>
  page.evaluate((now) => {
    const { fake } = window;
    fake.on("tasks.preview", () => {
      if (!now) return fake.reply("tasks.preview", "first_review");
      throw window.failure({
        code: "TIMED_OUT",
        reason: { kind: "nothing_written", limit_ms: 30000 },
      });
    });
  }, now);

for (const how of ["还没读回来", "没读成", "旧的回话晚到"] as const) {
  test(`“新建”框开着时换过书库，要用哪个模型${how}：钮是灰的，填的都在；读到现在的才能开始`, async ({
    page,
  }) => {
    await open(page);
    if (how === "旧的回话晚到") {
      await page.evaluate(() =>
        window.fake.hold("tasks.preview", { answered: true }),
      );
    }
    await BEGINS["新建"]!(page);
    if (how === "旧的回话晚到") {
      await expect.poll(() => calls(page, "tasks.preview")).not.toEqual([]);
      await page.evaluate(() => {
        const { fake } = window;
        fake.operation("r", {
          kind: { name: "backup.restore" },
          status: { state: "ended", end: { result: "succeeded" } },
        });
        fake.release("tasks.preview");
        fake.hold("tasks.preview");
      });
    } else {
      await expect(begin(page)).toBeEnabled();
      if (how === "没读成") await broken(page, true);
      else await page.evaluate(() => window.fake.hold("tasks.preview"));
    }
    await swapping(page, true);
    await cannotYet(page);
    await expect(wish(page)).toHaveValue("要突出校注");
    if (how === "没读成") {
      // 真的没读成了再放开：放早了，正在路上的那一次会读成。
      await expect(retry(page)).toBeVisible();
      await broken(page, false);
      await retry(page).click();
    } else {
      await page.evaluate(() => window.fake.release("tasks.preview"));
    }
    await expect(begin(page)).toBeEnabled();
    await begin(page).click();
    await expect(created(page).getByRole("alert")).toContainText("AI 没有开始");
    await begin(page).click();
    expect(await started(page)).toMatchObject({ asked: "要突出校注" });
  });
}

for (const [what, ask] of Object.entries(BEGINS)) {
  test(`换过书库才打开${what}的框，要用哪个模型没读成：不拿以前读到的顶；读成了一下就开始`, async ({
    page,
  }) => {
    await open(page);
    // 换库以前开过一次，读到过。
    await ask(page);
    await expect(begin(page)).toBeEnabled();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "取消" })
      .click();
    await swapping(page, true);
    await broken(page, true);
    await ask(page);
    await cannotYet(page);
    await expect(retry(page)).toBeVisible();
    await broken(page, false);
    await retry(page).click();
    await begin(page).click();
    await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  });
}

test("“新建”里同意了重发，再换过书库：同样的号也要重新同意，填的都在", async ({
  page,
}) => {
  await open(page);
  await sentBefore(page);
  await BEGINS["新建"]!(page);
  const agree = created(page).getByRole("checkbox", { name: /同意重发/ });
  await agree.check();
  await expect(begin(page)).toBeEnabled();
  await swapping(page, true);
  await expect(agree).not.toBeChecked();
  await expect(begin(page)).toBeDisabled();
  await expect(wish(page)).toHaveValue("要突出校注");
  expect(await calls(page, "tasks.start")).toEqual([]);
  await agree.check();
  await begin(page).click();
  await begin(page).click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
});

/** 预览里两种勾都要问。`track` 是走哪条通道，模型的名字不变。 */
const asksBoth = (page: Page, track: Track = "direct") =>
  page.evaluate((track) => {
    const { fake } = window;
    const now = fake.reply("tasks.preview", "sent_before_and_unknown");
    fake.on("tasks.preview", () => ({
      ...now,
      review: null,
      restored: 1,
      routes: now.routes.map((one) => ({
        ...one,
        route: one.route && { ...one.route, track },
      })),
    }));
  }, track);
const ticks = (page: Page) => [
  known(page),
  page.getByRole("dialog").getByRole("checkbox", { name: /同意重发/ }),
];
const cannotTick = async (page: Page) => {
  await expect(begin(page)).toBeDisabled();
  for (const tick of ticks(page)) {
    if ((await tick.count()) === 0) continue;
    await expect(tick).toBeDisabled();
    await tick.evaluate((box: HTMLInputElement) => box.click());
    await expect(tick).not.toBeChecked();
  }
};
/** 这一份现在读不成；`now` 是假就又读得成了。 */
const breaks = (page: Page, name: "tasks.preview" | "settings.read") =>
  page.evaluate((name) => {
    window.fake.on(name, () => {
      throw window.failure({
        code: "TIMED_OUT",
        reason: { kind: "nothing_written", limit_ms: 30000 },
      });
    });
  }, name);
const retry = (page: Page) =>
  page.getByRole("dialog").getByRole("button", { name: "再试一次" });

for (const [what, ask] of Object.entries(BEGINS)) {
  for (const [read, how] of [
    ["tasks.preview", "还没读回来"],
    ["tasks.preview", "没读成"],
    ["settings.read", "还没读回来"],
    ["settings.providers", "还没读回来"],
  ] as const) {
    test(`${what}的框开着时换过书库，${read} ${how}：两种勾都打不上；同名的模型换了通道写得出来，照眼前的勾`, async ({
      page,
    }) => {
      await open(page);
      await asksBoth(page);
      await ask(page);
      const lines = page.getByRole("list", { name: "用的模型" });
      await expect(lines).toContainText("用密钥接入");
      for (const tick of ticks(page)) await expect(tick).toBeEnabled();
      await asksBoth(page, "official_client");
      if (how === "没读成") await breaks(page, "tasks.preview");
      else await page.evaluate((read) => window.fake.hold(read), read);
      await swapping(page, true);
      await expect(page.getByRole("dialog")).toContainText(
        "照现在的重新读过才能定",
      );
      await cannotTick(page);
      if (how === "没读成") {
        await expect(retry(page)).toBeVisible();
        await asksBoth(page, "official_client");
        await retry(page).click();
      } else await page.evaluate((read) => window.fake.release(read), read);
      await expect(lines).toContainText("用官方客户端");
      await expect(lines).not.toContainText("用密钥接入");
      for (const tick of ticks(page)) {
        await expect(tick).not.toBeChecked();
        await expect(begin(page)).toBeDisabled();
        await tick.check();
      }
      await expect(begin(page)).toBeEnabled();
      expect(await calls(page, "tasks.start")).toEqual([]);
    });
  }
}

for (const [from, act] of [
  [
    "新建",
    async (page: Page) => {
      await BEGINS["新建"]!(page);
      await begin(page).click();
    },
  ],
  [
    "整篇重写",
    async (page: Page) => {
      await BEGINS["整篇重写"]!(page);
      await begin(page).click();
    },
  ],
  [
    "右栏另写一篇",
    async (page: Page) => {
      await openDoc(page, "新闻稿");
      await sayNew(page);
    },
  ],
] as const) {
  for (const how of ["还没读回来", "没读成"] as const) {
    test(`${from}交了，服务说有恢复回来的没认过，重新问的预览${how}：不拿上回的顶，不能勾也不能交；读成了照新的问`, async ({
      page,
    }) => {
      await open(page);
      await page.evaluate((how) => {
        const { fake } = window;
        fake.on("tasks.start", ({ saw_restored }) => {
          if (saw_restored) return;
          if (how === "还没读回来") fake.hold("tasks.preview");
          else {
            fake.on("tasks.preview", () => {
              throw window.failure({
                code: "TIMED_OUT",
                reason: { kind: "nothing_written", limit_ms: 30000 },
              });
            });
          }
          throw fake.refusal("TASK_REFUSED", "restored_unconfirmed");
        });
      }, how);
      await act(page);
      await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
      const box = page.getByRole("dialog");
      await expect(box).toBeVisible();
      if (how === "没读成") await expect(retry(page)).toBeVisible();
      else await expect(box).toContainText("正在看用哪个模型");
      await cannotTick(page);
      expect(await calls(page, "tasks.start")).toHaveLength(1);
      if (how === "没读成") {
        await broken(page, false);
        await retry(page).click();
      } else await page.evaluate(() => window.fake.release("tasks.preview"));
      await expect(known(page)).toBeEnabled();
      await expect(begin(page)).toBeDisabled();
      await known(page).check();
      await begin(page).click();
      await expect.poll(() => calls(page, "tasks.start")).toHaveLength(2);
      const [, second] = await calls(page, "tasks.start");
      expect(second!.params).toMatchObject({ saw_restored: true });
    });
  }
}

/** “旧草稿甲”交了还没有回话。到时候它开始不成；别的要编辑先认。 */
const olderDraft = async (page: Page) => {
  await page.evaluate(() => {
    const { fake } = window;
    fake.on("tasks.start", (params) => {
      if (JSON.stringify(params).includes("旧草稿甲")) {
        throw fake.refusal("TASK_REFUSED", "nothing_to_do");
      }
      if (params.saw_restored) return;
      throw fake.refusal("TASK_REFUSED", "restored_unconfirmed");
    });
    fake.hold("tasks.start");
  });
  await startNew(page, "书讯");
  await wish(page).fill("旧草稿甲");
  await goOn(page).click();
};
/** 都有回话了。编辑正在右栏里打字，旧草稿留着，框不自己弹出来。 */
const answers = async (page: Page) => {
  await chat(page).click();
  await page.evaluate(() => window.fake.release("tasks.start"));
  await expect(list(page)).toContainText("没有开始写");
};
/** 摆出来的是刚被拒的那一份，认了交的也是它；旧的照样留着。 */
const asksForRefused = async (page: Page, asked: string) => {
  await expect(wish(page)).toHaveValue(asked);
  await expect(begin(page)).toBeDisabled();
  await known(page).check();
  await begin(page).click();
  await expect
    .poll(async () =>
      (await calls(page, "tasks.start"))
        .filter(({ params }) => params.saw_restored)
        .map(({ params }) => JSON.stringify(params).includes(asked)),
    )
    .toEqual([true]);
  await expect(list(page)).toContainText("没有开始写");
  await button(page, "新建").click();
  await expect(wish(page)).toHaveValue("旧草稿甲");
};

test("手里压着没开始的旧草稿，右栏另写一篇被拒：摆出来的是刚说的那一份，旧的还留着", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await olderDraft(page);
  await answers(page);
  await expect(created(page)).toHaveCount(0);
  await sayNew(page);
  await asksForRefused(page, "要突出校注");
});

test("手里压着没开始的旧草稿，“新建”里交的被拒：摆出来的是刚交的那一份，旧的还留着", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await olderDraft(page);
  await startNew(page, "新闻稿");
  await wish(page).fill("新草稿乙");
  await goOn(page).click();
  await answers(page);
  await asksForRefused(page, "新草稿乙");
});

test("整篇重写的框开着时换过书库，在开始钮上按住回车：一次也不交，说清楚", async ({
  page,
}) => {
  await open(page);
  await BEGINS["整篇重写"]!(page);
  await swapping(page, true);
  await expect(begin(page)).toBeEnabled();
  await begin(page).focus();
  for (let nth = 0; nth < 10; nth += 1) {
    await page.keyboard.down("Enter");
    await page.waitForTimeout(60);
  }
  await page.keyboard.up("Enter");
  await page.waitForTimeout(300);
  expect(await calls(page, "tasks.start")).toEqual([]);
  await expect(talk(page)).toContainText("AI 没有开始改");
});

test("“新建”框开着时换过书库，在开始钮上按住回车：只说清楚，不接着交，填的还在", async ({
  page,
}) => {
  await open(page);
  await BEGINS["新建"]!(page);
  await swapping(page, true);
  await expect(begin(page)).toBeEnabled();
  await begin(page).focus();
  for (let nth = 0; nth < 6; nth += 1) {
    await page.keyboard.down("Enter");
    await page.waitForTimeout(40);
  }
  await page.keyboard.up("Enter");
  await expect(created(page).getByRole("alert")).toBeFocused();
  await page.waitForTimeout(200);
  expect(await calls(page, "tasks.start")).toEqual([]);
  await expect(wish(page)).toHaveValue("要突出校注");
  await begin(page).click();
  expect(await started(page)).toMatchObject({ asked: "要突出校注" });
});

// ---- 一次勾只管一次交：变回来也要重新勾

const tickBoth = async (page: Page) => {
  for (const tick of ticks(page)) {
    await expect(tick).not.toBeChecked();
    await tick.check();
  }
  await expect(begin(page)).toBeEnabled();
};
const noneTicked = async (page: Page) => {
  for (const tick of ticks(page)) {
    await expect(tick).toBeEnabled();
    await expect(tick).not.toBeChecked();
  }
  await expect(begin(page)).toBeDisabled();
};
const kind = (page: Page, name: string) =>
  created(page).getByLabel(name, { exact: true });

test("“新建”勾好了，换写什么再换回来：两种勾都不自己回来；只改给谁看、改要求，勾还在", async ({
  page,
}) => {
  await open(page);
  await asksBoth(page);
  await BEGINS["新建"]!(page);
  await tickBoth(page);
  await kind(page, "内容简介").check();
  await noneTicked(page);
  await kind(page, "书讯").check();
  await noneTicked(page);
  await tickBoth(page);
  await wish(page).fill("要突出校注，短一点");
  await created(page).getByLabel("给谁看").fill("书店");
  await page.waitForTimeout(200);
  for (const tick of ticks(page)) await expect(tick).toBeChecked();
  await begin(page).click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
});

for (const [what, ask] of Object.entries(BEGINS)) {
  test(`${what}勾好了，用的模型只换了思考强度：勾不算了，旁边说一句；重启后读出来一样的，勾还在`, async ({
    page,
  }) => {
    await open(page);
    await asksBoth(page);
    await ask(page);
    await tickBoth(page);
    const restart = async () => {
      const before = (await calls(page, "tasks.preview")).length;
      await page.evaluate(() => window.fake.disconnect());
      await expect
        .poll(async () => (await calls(page, "tasks.preview")).length)
        .toBeGreaterThan(before);
      await expect(ticks(page)[0]!).toBeEnabled();
    };
    await restart();
    for (const tick of ticks(page)) await expect(tick).toBeChecked();
    await page.evaluate(() => {
      const { fake } = window;
      const now = fake.reply("tasks.preview", "sent_before_and_unknown");
      fake.on("tasks.preview", () => ({
        ...now,
        review: null,
        restored: 1,
        routes: now.routes.map((one) => ({
          ...one,
          route: one.route && {
            ...one.route,
            track: "direct" as const,
            effort: "low",
          },
        })),
      }));
    });
    await restart();
    await expect(page.getByRole("dialog")).toContainText(
      "用的模型设置变了，再看一眼",
    );
    await noneTicked(page);
  });
}

test("整篇重写带着同意正在路上，“新建”里勾了其中一样的几次；那一笔交出去成了：这里的勾不算了", async ({
  page,
}) => {
  await open(page);
  await asksBoth(page);
  await BEGINS["整篇重写"]!(page);
  await tickBoth(page);
  await page.evaluate(() => window.fake.hold("documents.one"));
  await begin(page).click();
  await startNew(page, "书讯");
  await tickBoth(page);
  expect(await calls(page, "tasks.start")).toEqual([]);
  await page.evaluate(() => window.fake.release("documents.one"));
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  await noneTicked(page);
});

test("整篇重写同意了重发、正等着读，那一次在任务页重发成了：不拿旧的同意开始", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿（二）");
  await sentBefore(page);
  await button(page, "整篇重写").click();
  const box = page.getByRole("dialog");
  await box.getByRole("checkbox").check();
  await page.evaluate(() => window.fake.hold("documents.one"));
  const before = (await calls(page, "documents.one")).length;
  await box.getByRole("button", { name: /^开始/ }).click();
  await expect
    .poll(async () => (await calls(page, "documents.one")).length)
    .toBeGreaterThan(before);
  await resendElsewhere(page, true);
  await backTo(page);
  await page.evaluate(() => window.fake.release("documents.one"));
  await expect(talk(page)).toContainText(
    "刚才在别处交过，可能已经发出去了，AI 没有开始改",
  );
  expect(await calls(page, "tasks.start")).toEqual([]);
});

/** 整篇重写点了开始，正等着读这一篇。有要认的（`asks`），两种勾都打好了。 */
const rewriting = async (page: Page, asks = true) => {
  await open(page);
  if (asks) await asksBoth(page);
  await BEGINS["整篇重写"]!(page);
  if (asks) await tickBoth(page);
  const before = (await calls(page, "documents.one")).length;
  await page.evaluate(() => window.fake.hold("documents.one"));
  await begin(page).click();
  await expect
    .poll(async () => (await calls(page, "documents.one")).length)
    .toBeGreaterThan(before);
};

for (const what of ["恢复的处数", "线路", "结果不明的那几次"] as const) {
  test(`整篇重写认过了、正等着读，${what}变了：不拿旧的同意开始，说清楚，重新认过才交`, async ({
    page,
  }) => {
    await rewriting(page);
    await page.evaluate((what) => {
      const { fake } = window;
      const now = fake.reply("tasks.preview", "sent_before_and_unknown");
      fake.on("tasks.preview", () => ({
        ...now,
        review: null,
        restored: what === "恢复的处数" ? 7 : 1,
        routes: now.routes.map((one) => ({
          ...one,
          route: one.route && {
            ...one.route,
            track:
              what === "线路"
                ? ("official_client" as const)
                : ("direct" as const),
          },
        })),
        unknown:
          what === "结果不明的那几次" ? now.unknown.slice(1) : now.unknown,
      }));
      fake.release("documents.one");
    }, what);
    await expect(talk(page)).toContainText("要做的变了，和你认过的不一样了");
    expect(await calls(page, "tasks.start")).toEqual([]);
    await button(page, "整篇重写").click();
    await tickBoth(page);
    await begin(page).click();
    await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  });
}

test("整篇重写认过了、正等着读，什么也没变：照旧交一次，带着认过的", async ({
  page,
}) => {
  await rewriting(page);
  await page.evaluate(() => window.fake.release("documents.one"));
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  const [only] = await calls(page, "tasks.start");
  expect(only!.params.saw_restored).toBe(true);
  expect(only!.params.resend).not.toEqual([]);
  expect(Object.keys(only!.params).sort()).toEqual(
    [
      "manuscript",
      "request",
      "resend",
      "routes",
      "saw_restored",
      "task",
    ].sort(),
  );
});

/** 去任务页接着做这部稿件上停下的一个任务，再回来。 */
const continueElsewhere = async (page: Page) => {
  await page.evaluate(() => {
    const { fake } = window;
    const { items } = fake.reply("tasks.page", "needs_editor");
    const one = {
      ...items[0]!,
      why: null,
      manuscript: fake.calls.flatMap(({ op }) =>
        op.name === "tasks.preview" ? [op.params.manuscript] : [],
      )[0]!,
      actions: ["continue" as const],
    };
    fake.on("tasks.page", ({ group }) => ({
      items: group === "needs_editor" ? [one] : [],
      unreadable: [],
      next: null,
    }));
    fake.on("tasks.change", () => {});
    fake.change("tasks", null);
    window.app.go({ page: "tasks" });
  });
  await page
    .locator(".ai7-tasks")
    .getByRole("button", { name: "接着做" })
    .click();
  await expect.poll(() => calls(page, "tasks.change")).toHaveLength(1);
  await backTo(page);
};

test("整篇重写认过了、正等着读，同一部稿件停下的任务接着做了：不交，说的是接着做，不说成那几次交过", async ({
  page,
}) => {
  await rewriting(page);
  await continueElsewhere(page);
  await page.evaluate(() => window.fake.release("documents.one"));
  await expect(talk(page)).toContainText("这部稿件停下的任务在别处接着做了");
  await expect(talk(page)).not.toContainText("刚才在别处交过");
  expect(await calls(page, "tasks.start")).toEqual([]);
});

test("整篇重写没有要认的，正等着读时同一部稿件停下的任务接着做了：不拦，照旧交", async ({
  page,
}) => {
  await rewriting(page, false);
  await continueElsewhere(page);
  await page.evaluate(() => window.fake.release("documents.one"));
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
});

for (const what of ["线路", "别的"] as const) {
  test(`整篇重写没有要认的，正等着读时${what}变了：${what === "线路" ? "不照新的开始，说用的模型变了，看过再点才交" : "不拦，照旧交"}`, async ({
    page,
  }) => {
    await rewriting(page, false);
    await page.evaluate((what) => {
      const { fake } = window;
      const now = fake.reply("tasks.preview", "review_again");
      fake.on("tasks.preview", () => ({
        ...now,
        review: null,
        ...(what === "线路"
          ? {
              routes: now.routes.map((one) => ({
                ...one,
                route: one.route && {
                  ...one.route,
                  account: "sample-second" as never,
                  track: "official_client" as const,
                },
              })),
            }
          : { restored: 3 }),
      }));
      fake.release("documents.one");
    }, what);
    if (what === "别的") {
      await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
      return;
    }
    await expect(talk(page)).toContainText("用的模型变了，和你看过的不一样了");
    expect(await calls(page, "tasks.start")).toEqual([]);
    await button(page, "整篇重写").click();
    await begin(page).click();
    await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  });
}

for (const asks of [true, false]) {
  test(`整篇重写${asks ? "认过了" : "没有要认的"}，交以前再问的预览没读成：不开始，说清楚，再来一次能交`, async ({
    page,
  }) => {
    await rewriting(page, asks);
    await page.evaluate(() => {
      const { fake } = window;
      fake.on("tasks.preview", () => {
        throw window.failure({
          code: "TIMED_OUT",
          reason: { kind: "nothing_written", limit_ms: 30000 },
        });
      });
      fake.release("documents.one");
    });
    await expect(talk(page)).toContainText(
      "没有读到“新闻稿（二）”这次用哪个模型",
    );
    await expect(talk(page)).toContainText("AI 没有开始改");
    expect(await calls(page, "tasks.start")).toEqual([]);
    if (asks) await asksBoth(page);
    else {
      await page.evaluate(() => {
        const { fake } = window;
        const now = fake.reply("tasks.preview", "review_again");
        fake.on("tasks.preview", () => ({ ...now, review: null }));
      });
    }
    await button(page, "整篇重写").click();
    if (asks) await tickBoth(page);
    await begin(page).click();
    await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  });
}

for (const what of ["变了", "没读成"] as const) {
  test(`整篇重写认过了，手改先存成一版，照新的那一版再问的预览${what}：不开始，说清楚手改存在哪；再来一次照新的那一版，不再存一版`, async ({
    page,
  }) => {
    await open(page);
    await asksBoth(page);
    await openDoc(page, "新闻稿（二）");
    await type(page, "手改");
    await expect(saved(page)).toHaveText("手改已自动保存，还没存成版本");
    await button(page, "整篇重写").click();
    await tickBoth(page);
    await page.evaluate((what) => {
      const { fake } = window;
      const now = fake.reply("tasks.preview", "sent_before_and_unknown");
      fake.on("tasks.preview", ({ request }) => {
        const fresh = request.kind === "revise" && request.base.version === 2;
        if (fresh && what === "没读成") {
          throw window.failure({
            code: "TIMED_OUT",
            reason: { kind: "nothing_written", limit_ms: 30000 },
          });
        }
        return { ...now, review: null, restored: fresh ? 7 : 1 };
      });
    }, what);
    await begin(page).click();
    await expect(talk(page)).toContainText("你的手改先存成了第 2 版");
    await expect(talk(page)).toContainText(
      what === "变了"
        ? "和你认过的不一样了"
        : "没有读到“新闻稿（二）”这次用哪个模型",
    );
    expect(await calls(page, "tasks.start")).toEqual([]);
    expect(await calls(page, "documents.save_version")).toHaveLength(1);
    await asksBoth(page);
    await button(page, "整篇重写").click();
    await tickBoth(page);
    await begin(page).click();
    await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
    const [only] = await calls(page, "tasks.start");
    expect(only!.params.request).toMatchObject({
      base: { version: 2, edits: 0 },
    });
    expect(await calls(page, "documents.save_version")).toHaveLength(1);
  });
}

for (const how of ["没读成", "服务断了又接上", "换过书库"] as const) {
  test(`整篇重写，手改先存成了一版，再读这一篇${how}：不开始，说清楚手改存在哪，不说什么都没有改动`, async ({
    page,
  }) => {
    await open(page);
    await asksBoth(page);
    await openDoc(page, "新闻稿（二）");
    await type(page, "手改");
    await expect(saved(page)).toHaveText("手改已自动保存，还没存成版本");
    await button(page, "整篇重写").click();
    await tickBoth(page);
    await page.evaluate(() => window.fake.hold("documents.save_version"));
    await begin(page).click();
    await expect
      .poll(() => calls(page, "documents.save_version"))
      .toHaveLength(1);
    const before = (await calls(page, "documents.one")).length;
    await page.evaluate(() => {
      window.fake.hold("documents.one");
      window.fake.release("documents.save_version");
    });
    await expect
      .poll(async () => (await calls(page, "documents.one")).length)
      .toBeGreaterThan(before);
    if (how === "换过书库") {
      await swapping(page, false);
      await swapping(page, true);
    }
    await page.evaluate((how) => {
      const { fake } = window;
      if (how === "换过书库") return fake.release("documents.one");
      if (how === "服务断了又接上") return fake.disconnect();
      fake.on("documents.one", () => {
        throw window.failure({
          code: "TIMED_OUT",
          reason: { kind: "nothing_written", limit_ms: 30000 },
        });
      });
      fake.release("documents.one");
    }, how);
    await expect(talk(page)).toContainText(
      how === "换过书库"
        ? "你的手改先存成了第 2 版。中间恢复或者合并过备份"
        : "你的手改先存成了第 2 版。没有读到“新闻稿（二）”现在的样子",
    );
    await expect(talk(page)).toContainText("AI 没有开始改");
    await expect(talk(page)).not.toContainText("什么都没有改动");
    expect(await calls(page, "tasks.start")).toEqual([]);
  });
}

for (const why of ["没有写下", "没有配模型"] as const) {
  test(`整篇重写，手改先存成了一版，最后交任务被退回（${why}）：说清楚手改存在哪，不说修改还没有存`, async ({
    page,
  }) => {
    await open(page);
    await openDoc(page, "新闻稿（二）");
    await type(page, "手改");
    await expect(saved(page)).toHaveText("手改已自动保存，还没存成版本");
    await button(page, "整篇重写").click();
    await expect(begin(page)).toBeEnabled();
    await page.evaluate((why) => {
      const { fake } = window;
      fake.on("tasks.start", () => {
        if (why === "没有配模型")
          throw fake.refusal("TASK_REFUSED", "no_model");
        throw window.failure({
          code: "STORAGE_FAILED",
          reason: { kind: "nothing_written" },
        });
      });
    }, why);
    await begin(page).click();
    for (const place of [talk(page), notice(page)]) {
      await expect(place).toContainText(
        "你的手改先存成了第 2 版。AI 没有开始改：",
      );
      await expect(place).not.toContainText("还在窗口里");
      await expect(place).not.toContainText("已保存的内容没有变");
    }
    expect(await calls(page, "documents.save_version")).toHaveLength(1);
    // 要去配模型的，右栏里照样给得出去的地方。
    await expect(
      talk(page).getByRole("button", { name: "去设置里配模型" }),
    ).toHaveCount(why === "没有配模型" ? 1 : 0);
  });
}
