// 换库前后：切页和刷新接得上，重启不说成出错；总库坏了只给恢复。

import { expect, type Page, test } from "@playwright/test";
import { disk, slowClear } from "../keepalive/support";
import {
  button,
  HELD,
  lookFirst,
  ONLY,
  openLibrary,
  sent,
  shelfOf,
} from "./open";

/** 一份整个书库的备份包，恢复做得成。 */
function withPackage() {
  window.fake.picked = { token: "t" as never, path: "D:/备份/周五.zip" };
  window.fake.on("backup.open", ({ package: id }) => ({
    package: id,
    scope: { kind: "library" as const },
    created_at: 1_700_000_000,
    program: "0.9.0",
    books: [
      {
        book: { id: "first" as never, title: "桂花巷" },
        here: "same" as const,
        removed: false,
      },
    ],
    missing: [],
    only_here: [],
    library_unreadable: false,
  }));
  window.fake.on("backup.close", () => {});
  window.fake.on("backup.restore", () => ({
    books: 1,
    replaced: "D:/数据/换库前",
    restarting: true,
  }));
  const lines = [
    {
      what: "text" as const,
      added: 0,
      same: 1,
      updated: 1,
      kept: 0,
      conflicts: 0,
    },
  ];
  window.fake.on("merge.open", ({ package: id }) => ({
    package: id,
    lines,
    conflicts: 0,
    left_out: [],
  }));
  window.fake.on("merge.books", () => ({
    items: [
      {
        book: { id: "first" as never, title: "桂花巷" },
        result: { result: "updated" as const },
      },
    ],
    unreadable: [],
    next: null,
  }));
  window.fake.on("merge.apply", () => ({
    lines,
    replaced: "D:/数据/换库前",
    restarting: true,
  }));
}

const bar = (page: Page) => page.locator(".ai7-bar").getByRole("status");
const alert = (page: Page) => page.getByRole("alert");
const corner = (page: Page) => page.locator(".ai7-corner");

async function confirmRestore(page: Page) {
  await button(page, "从备份恢复或合并").click();
  await button(page, "选择备份包").click();
  await button(page, "用这份备份换掉整个书库").click();
  await button(page, "确认恢复").click();
}

test("恢复途中切到别的页：角上说做完了，回来结果还在，重启也不清掉", async ({
  page,
}) => {
  await openLibrary(page, withPackage);
  await page.evaluate(() => window.fake.hold("backup.restore"));
  await confirmRestore(page);
  await expect(shelfOf(page)).toContainText("正在从备份恢复");
  await button(page, "设置").click();
  await page.evaluate(() => {
    window.fake.operation("r", { kind: { name: "backup.restore" } });
    window.fake.operation("r", {
      status: { state: "ended", end: { result: "succeeded" } },
    });
    window.fake.delay = 2500;
    window.fake.release("backup.restore");
    window.fake.disconnect();
  });
  // 换库重启，说正在重新打开，不说服务出错。
  await expect(bar(page)).toHaveText("正在重新打开…");
  await page.waitForTimeout(1800);
  // 当场读一次：会等待的断言能等到重新接上、提示收走，说成出错了也照样过。
  expect(
    await page
      .locator(".ai7-notice")
      .evaluate((one) => (one as HTMLElement).hidden),
  ).toBe(true);
  await expect(bar(page)).not.toHaveText("正在重新打开…");
  await expect(corner(page)).toContainText("已经从备份恢复");
  await button(page, "书库").click();
  await expect(shelfOf(page)).toContainText("恢复好了，1 本书。");
  // 在结果那一页看过了，角上不再说。
  await expect(corner(page)).not.toContainText("已经从备份恢复");
  expect(await sent(page, "backup.restore")).toHaveLength(1);
});

test("恢复没成、库却关了：话留得住，说正在重新打开", async ({ page }) => {
  await openLibrary(page, withPackage);
  await page.evaluate(() => {
    window.fake.hold("backup.restore");
    window.fake.on("backup.restore", () => {
      throw window.failure({
        code: "STORAGE_FAILED",
        reason: { kind: "nothing_written" },
      });
    });
  });
  await confirmRestore(page);
  await page.evaluate(() => {
    window.fake.delay = 2000;
    window.fake.release("backup.restore");
    window.fake.disconnect();
  });
  await expect(bar(page)).toHaveText("正在重新打开…");
  await expect(bar(page)).not.toHaveText("正在重新打开…");
  await expect(alert(page)).toContainText("没有存进去");
  // 打开着的备份包跟着服务没了，从头选。
  await expect(button(page, "选择备份包")).toBeVisible();
});

test("恢复途中服务断了，说不知道做完没有", async ({ page }) => {
  await openLibrary(page, withPackage);
  await page.evaluate(() => window.fake.hold("backup.restore"));
  await confirmRestore(page);
  await expect
    .poll(async () => (await sent(page, "backup.restore")).length)
    .toBe(1);
  await page.evaluate(() => window.fake.disconnect());
  await expect(shelfOf(page)).toContainText("还不知道恢复做完没有");
});

async function startMerge(page: Page) {
  await button(page, "从备份恢复或合并").click();
  await button(page, "选择备份包").click();
  await button(page, "合并进现在的书库").click();
  await button(page, "开始合并").click();
}

/** 点了确认、还没有回话就刷新页面。新页面接上时，服务里那件事还在跑。 */
async function reloadWhile(page: Page, work: "backup.restore" | "merge.apply") {
  await openLibrary(page, withPackage);
  await page.evaluate((work) => window.fake.hold(work), work);
  if (work === "merge.apply") await startMerge(page);
  else await confirmRestore(page);
  await expect.poll(async () => (await sent(page, work)).length).toBe(1);
  await page.addInitScript((name) => {
    const prepare = window.beforeOpen!;
    window.beforeOpen = (fake) => {
      prepare(fake);
      // 做完以后再刷新的，服务里就没有这件事了。
      if (!sessionStorage.getItem("over")) {
        fake.operation("r", { kind: { name } });
      }
    };
  }, work);
  await page.reload();
}

const reloadWhileRestoring = (page: Page) =>
  reloadWhile(page, "backup.restore");

test("恢复途中刷新页面，从长操作里接上，做完说得出结果", async ({ page }) => {
  await reloadWhileRestoring(page);
  // 打开就回到书库接着看，不用编辑自己找过去。
  await expect(shelfOf(page)).toContainText("正在从备份恢复");
  // 途中又打开了要换的书：做完要放掉。
  await page.evaluate(() => window.app.open(window.fake.books[0]!.summary));
  await expect(page.locator(".ai7-editor")).toBeVisible();
  await page.evaluate(() => {
    sessionStorage.setItem("over", "1");
    window.fake.operation(
      "r",
      { status: { state: "ended", end: { result: "succeeded" } } },
      {
        name: "backup.restore",
        value: { books: 3, replaced: "D:/换下来的", restarting: true },
      },
    );
  });
  await expect(shelfOf(page)).toContainText("恢复好了，3 本书。");
  expect(await openHere(page)).toBe(false);
  await expect(page.locator(".ai7-editor")).toHaveCount(0);
  expect(await sent(page, "backup.restore")).toEqual([]);
  // 结果也记着，再刷新一次还在。
  await page.reload();
  await button(page, "书库").click();
  await expect(shelfOf(page)).toContainText("恢复好了，3 本书。");
});

test("刷新接上以后服务又换了一个：说不知道做完没有，能返回", async ({
  page,
}) => {
  await reloadWhileRestoring(page);
  await expect(shelfOf(page)).toContainText("正在从备份恢复");
  await page.evaluate(() => window.fake.disconnect());
  await expect(shelfOf(page)).toContainText("还不知道恢复做完没有");
  await expect(button(page, "返回书库")).toBeEnabled();
});

test("合并途中刷新页面，从长操作里接上，做完放掉途中打开的书", async ({
  page,
}) => {
  await reloadWhile(page, "merge.apply");
  await expect(shelfOf(page)).toContainText("正在合并");
  await page.evaluate(() => window.app.open(window.fake.books[0]!.summary));
  await expect(page.locator(".ai7-editor")).toBeVisible();
  await page.evaluate(() => {
    window.fake.operation("r", {
      status: { state: "ended", end: { result: "succeeded" } },
    });
  });
  await expect(shelfOf(page)).toContainText("合并好了。");
  expect(await openHere(page)).toBe(false);
  await expect(page.locator(".ai7-editor")).toHaveCount(0);
  expect(await sent(page, "merge.apply")).toEqual([]);
});

test("刷新回来时服务里已经没有这件事：说不知道做完没有，能返回", async ({
  page,
}) => {
  await openLibrary(page, withPackage);
  await page.evaluate(() => window.fake.hold("backup.restore"));
  await confirmRestore(page);
  await expect
    .poll(async () => (await sent(page, "backup.restore")).length)
    .toBe(1);
  await page.reload();
  await button(page, "书库").click();
  await expect(shelfOf(page)).toContainText("还不知道恢复做完没有");
  await button(page, "返回书库").click();
  await expect(button(page, "从备份恢复或合并")).toBeVisible();
});

test("合并做完时编辑不在书库：角上说一句", async ({ page }) => {
  await openLibrary(page, withPackage);
  await page.evaluate(() => window.fake.hold("merge.apply"));
  await startMerge(page);
  await expect
    .poll(async () => (await sent(page, "merge.apply")).length)
    .toBe(1);
  await button(page, "设置").click();
  await page.evaluate(() => {
    window.fake.operation("m", { kind: { name: "merge.apply" } });
    window.fake.operation("m", {
      status: { state: "ended", end: { result: "succeeded" } },
    });
    window.fake.release("merge.apply");
  });
  await expect(corner(page)).toContainText("已经合并好。");
});

test("合并途中服务断了，说不知道做完没有", async ({ page }) => {
  await openLibrary(page, withPackage);
  await page.evaluate(() => window.fake.hold("merge.apply"));
  await startMerge(page);
  await expect
    .poll(async () => (await sent(page, "merge.apply")).length)
    .toBe(1);
  await page.evaluate(() => window.fake.disconnect());
  await expect(shelfOf(page)).toContainText("还不知道合并做完没有");
});

test("说了要重启、过了很久才断开：还是说正在重新打开", async ({ page }) => {
  await openLibrary(page, withPackage);
  await confirmRestore(page);
  await expect(shelfOf(page)).toContainText("恢复好了，1 本书。");
  await page.evaluate(() => {
    // 把钟往后拨，不用真等。
    const now = performance.now.bind(performance);
    performance.now = () => now() + 60_000;
    window.fake.delay = 2500;
    window.fake.disconnect();
  });
  await expect(bar(page)).toHaveText("正在重新打开…");
});

/** 打开整个界面，书库有备份包可选；`broken` 是一打开总库就是坏的，`slow` 是书目先收着不答。 */
async function openWithPackage(
  page: Page,
  { broken = false, slow = false } = {},
) {
  await page.addInitScript(`window.prepare = ${withPackage.toString()};`);
  const how = { broken, slow };
  await page.addInitScript(({ broken, slow }) => {
    window.beforeOpen = (fake) => {
      if (slow) fake.hold("library.books");
      (window as unknown as { prepare(): void }).prepare();
      const none = () => ({ items: [], unreadable: [], next: null });
      fake.on("legacy.find", () => ({ found: null, unfinished: null }));
      fake.on("library.series", none);
      fake.on("library.credits", none);
      if (broken || sessionStorage.getItem("broken")) {
        fake.data = { data: "restore_only", unlisted: null };
      }
      fake.on("library.books", () => {
        if (fake.data.data === "ready") {
          return {
            items: fake.books.map(({ summary }) => summary),
            unreadable: [],
            next: null,
          };
        }
        throw window.failure({
          code: "STORAGE_FAILED",
          reason: { kind: "unreadable" },
        });
      });
    };
  }, how);
  await page.goto("/tests/support/app.html");
}

/** 服务重启，起来以后总库是这个样子。 */
const restart = (page: Page, data: "ready" | "restore_only") =>
  page.evaluate((data) => {
    window.fake.data = { data, unlisted: null };
    window.fake.disconnect();
  }, data);

/**
 * 服务重启，总库还是坏的。照真服务的先后：起来时先答“正在打开”，
 * 书目等打开完了才答，之后状态才说总库坏了。
 */
async function restartStillBroken(page: Page) {
  await page.evaluate(() => {
    window.fake.data = { data: "preparing", unlisted: null };
    window.fake.hold("library.books");
    window.fake.disconnect();
  });
  await expect
    .poll(() => page.evaluate(() => window.app.operations.system.value?.data))
    .toBe("preparing");
  await page.evaluate(() => {
    window.fake.data = { data: "restore_only", unlisted: null };
    window.fake.release("library.books");
  });
}

/** 在只能恢复的画面里，选好包走到确认。 */
async function confirmInRestoreOnly(page: Page) {
  await button(page, "从备份恢复").click();
  await button(page, "用这份备份换掉整个书库").click();
  await button(page, "确认恢复").click();
}

test("书目填到一半总库坏了：恢复完先看结果，再回去，填的还在，照恢复回来的对一遍", async ({
  page,
}) => {
  await openWithPackage(page);
  await page.evaluate(() =>
    window.fake.on("library.book", ({ book }) => ({
      summary: window.fake.books.find(({ summary }) => summary.id === book)!
        .summary,
      people: [],
      credits: null,
      created_at: 0,
    })),
  );
  await button(page, "书库").click();
  await button(page, "《渡口》的书目").click();
  await page.getByLabel("书名").fill("渡口故人");
  await restart(page, "restore_only");
  await confirmInRestoreOnly(page);
  await expect(shelfOf(page)).toContainText("恢复好了，1 本书。");
  await page.evaluate(() => {
    const { summary } = window.fake.books[1]!;
    summary.info = { ...summary.info, number: "恢复回来的书号" };
  });
  await restart(page, "ready");
  await expect(shelfOf(page)).toContainText("恢复好了，1 本书。");
  await button(page, "返回书库").click();
  await expect(page.getByLabel("书名")).toHaveValue("渡口故人");
  await button(page, "存好修改").click();
  await expect(page.getByText("这几栏在别处变过：本社书号")).toBeVisible();
  expect(await sent(page, "library.change_book")).toEqual([]);
});

test("总库坏了：只给从备份恢复，恢复完回到书库看得到结果", async ({ page }) => {
  await openWithPackage(page, { broken: true });
  const why = page.getByText("总目录坏了或者不见了");
  await expect(why).toBeVisible();
  // 没有左边的导航，内容就占整个窗口，不是挤在导航那么宽的一条里。
  expect((await why.boundingBox())!.width).toBeGreaterThan(400);
  await expect(page.getByRole("navigation", { name: "全局" })).toHaveCount(0);
  await expect(button(page, "返回书库")).toHaveCount(0);
  await expect(button(page, "再试一次")).toHaveCount(0);
  await confirmInRestoreOnly(page);
  await expect(shelfOf(page)).toContainText("恢复好了，1 本书。");
  // 还没重启的这一会儿，不能上面说打不开、下面说好了。
  await expect(shelfOf(page)).not.toContainText("打不开书稿");
  await expect(button(page, "从备份恢复")).toBeVisible();
  await restart(page, "ready");
  await expect(page.getByRole("navigation", { name: "全局" })).toBeVisible();
  await expect(shelfOf(page)).toContainText("恢复好了，1 本书。");
});

/** 服务没了，这一回壳不再起新的。 */
const stopForGood = (page: Page) =>
  page.evaluate(() => {
    window.fake.connect = async () => {
      throw window.failure({
        code: "SERVICE_STOPPED",
        reason: { kind: "keeps_failing" },
      });
    };
    window.fake.disconnect();
  });

test("总库坏了、服务又停下了：不说正在重新打开", async ({ page }) => {
  await openWithPackage(page, { broken: true });
  await expect(button(page, "从备份恢复")).toBeVisible();
  await stopForGood(page);
  await expect(alert(page)).toContainText("不再自动重新打开");
  await expect(shelfOf(page)).not.toContainText("正在重新打开");
});

test("坏库里恢复完、服务停下了：叫人重开软件，不说正在重新打开", async ({
  page,
}) => {
  await openWithPackage(page, { broken: true });
  await confirmInRestoreOnly(page);
  await expect(shelfOf(page)).toContainText("恢复好了，1 本书。");
  await stopForGood(page);
  await expect(alert(page)).toContainText("不再自动重新打开");
  await expect(shelfOf(page)).toContainText("关掉软件，重新打开");
  await expect(shelfOf(page)).not.toContainText("正在重新打开");
});

test("总库坏了：不知道做完没有，还能再恢复一次，刷新也一样", async ({
  page,
}) => {
  await openWithPackage(page, { broken: true });
  await page.evaluate(() => window.fake.hold("backup.restore"));
  await confirmInRestoreOnly(page);
  await expect
    .poll(async () => (await sent(page, "backup.restore")).length)
    .toBe(1);
  await restart(page, "restore_only");
  await expect(shelfOf(page)).toContainText("书库还是打不开，请再恢复一次");
  await expect(shelfOf(page)).not.toContainText("回到书库看看");
  await expect(button(page, "从备份恢复")).toBeVisible();
  await page.evaluate(() => sessionStorage.setItem("broken", "1"));
  await page.reload();
  await button(page, "从备份恢复").click();
  await expect(button(page, "用这份备份换掉整个书库")).toBeVisible();
});

test("先前恢复成过、后来总库坏了：不再说恢复好了，从头恢复", async ({
  page,
}) => {
  await openWithPackage(page);
  await button(page, "书库").click();
  await confirmRestore(page);
  await expect(shelfOf(page)).toContainText("恢复好了，1 本书。");
  await button(page, "设置").click();
  await restartStillBroken(page);
  await expect(page.getByText("总目录坏了或者不见了")).toBeVisible();
  await expect(button(page, "从备份恢复")).toBeVisible();
  await expect(shelfOf(page)).not.toContainText("恢复好了");
});

test("坏库里恢复完、还没重启又读到一次状态：仍说恢复好了", async ({ page }) => {
  await openWithPackage(page, { broken: true, slow: true });
  await expect(button(page, "从备份恢复")).toBeVisible();
  // 书目读不成以后会再问一次状态，这一次的回话等恢复完了才到。
  await page.evaluate(() => {
    window.fake.hold("system.status");
    window.fake.release("library.books");
  });
  await confirmInRestoreOnly(page);
  await expect(shelfOf(page)).toContainText("恢复好了，1 本书。");
  // 说的是还没换掉的那个服务，不是恢复没成。
  await page.evaluate(async () => {
    window.fake.release("system.status");
    await window.app.operations.sync();
  });
  await expect(shelfOf(page)).toContainText("恢复好了，1 本书。");
});

test("坏库里恢复完，重启后还是坏的：不再说恢复好了", async ({ page }) => {
  await openWithPackage(page, { broken: true });
  await confirmInRestoreOnly(page);
  await expect(shelfOf(page)).toContainText("恢复好了，1 本书。");
  await restartStillBroken(page);
  await expect(page.getByText("总目录坏了或者不见了")).toBeVisible();
  await expect(button(page, "从备份恢复")).toBeVisible();
  await expect(shelfOf(page)).not.toContainText("恢复好了");
});

/** 打了字还没存上，总库坏了，走到确认恢复。`prepare` 在打开界面以后、打字以前做。 */
async function restoreOverUnsaved(page: Page, prepare?: () => void) {
  await openWithPackage(page);
  if (prepare) await page.evaluate(prepare);
  await expect(bar(page)).toHaveText("已保存");
  await page.evaluate(() => window.fake.hold("manuscript.commit_edit"));
  await page.locator(".ai7-editor p").first().click();
  await page.keyboard.type("还没存上的字");
  await expect
    .poll(async () => (await sent(page, "manuscript.commit_edit")).length)
    .toBeGreaterThan(0);
  await restart(page, "restore_only");
  await confirmInRestoreOnly(page);
  await expect(alert(page)).toContainText("《桂花巷》有 1 段还没保存");
  expect(await sent(page, "backup.restore")).toEqual([]);
}

test("总库坏了、有没存的字：先不恢复，什么都不动", async ({ page }) => {
  await restoreOverUnsaved(page);
  await alert(page).getByRole("button", { name: "先不恢复" }).click();
  await expect(alert(page)).toBeHidden();
  expect(await sent(page, "backup.restore")).toEqual([]);
  expect(
    await page.evaluate(() => window.app.session("first" as never)?.unsaved),
  ).toBe(true);
});

test("总库坏了、正在改的书两边的书单上都没有：也先问", async ({ page }) => {
  // 总库读不出来时服务列不出“只有现在有”的书；备份以后才导入的书，预览里哪边都没有。
  await restoreOverUnsaved(page, () => {
    window.fake.on("backup.open", ({ package: id }) => ({
      package: id,
      scope: { kind: "library" as const },
      created_at: 1_700_000_000,
      program: "0.9.0",
      books: [
        {
          book: { id: "second" as never, title: "渡口" },
          here: "unreadable" as const,
          removed: false,
        },
      ],
      missing: [],
      only_here: [],
      library_unreadable: true,
    }));
  });
  await button(page, "不要这些字，直接恢复").click();
  await expect(shelfOf(page)).toContainText("恢复好了，1 本书。");
  expect(
    await page.evaluate(() => !!window.app.session("first" as never)),
  ).toBe(false);
});

test("总库坏了、有没存的字：另存成文件再恢复；没存成文件就停下", async ({
  page,
}) => {
  await restoreOverUnsaved(page);
  await page.evaluate(() => {
    const { saveCopy } = window.fake;
    window.fake.saveCopy = async () => {
      window.fake.saveCopy = saveCopy;
      return false;
    };
  });
  await button(page, "另存成文件，再恢复").click();
  await expect(button(page, "另存成文件，再恢复")).toBeVisible();
  expect(await sent(page, "backup.restore")).toEqual([]);
  await button(page, "另存成文件，再恢复").click();
  await expect(shelfOf(page)).toContainText("恢复好了，1 本书。");
  const copies = await page.evaluate(() => window.fake.copies);
  expect(copies).toHaveLength(1);
  expect(copies[0]).toContain("还没存上的字");
  expect(await sent(page, "backup.restore")).toHaveLength(1);
});

test("总库坏了、有没存的字：不要了就直接恢复，再打开不补交", async ({
  page,
}) => {
  await restoreOverUnsaved(page);
  await button(page, "不要这些字，直接恢复").click();
  await expect(shelfOf(page)).toContainText("恢复好了，1 本书。");
  expect(await page.evaluate(() => window.fake.copies)).toEqual([]);
  const before = (await sent(page, "manuscript.commit_edit")).length;
  // 先重启再放开：旧进程收着的那一次跟着没了，之后页面要是还补交，这里数得到。
  await restart(page, "ready");
  await page.evaluate(() => window.fake.release("manuscript.commit_edit"));
  await button(page, "返回书库").click();
  await page
    .getByRole("button", { name: /桂花巷/ })
    .first()
    .click();
  await expect(bar(page)).toHaveText("已保存");
  await expect(page.locator(".ai7-editor")).not.toContainText("还没存上的字");
  expect(await sent(page, "manuscript.commit_edit")).toHaveLength(before);
});

const asking = (page: Page) =>
  page.evaluate(() => window.app.session("first" as never)?.unsettled.steps);

/** 又点一次撤销，排在后面。 */
const undoAgain = (page: Page) =>
  page.evaluate(() => {
    const session = window.app.session("first" as never)!;
    // 只能恢复的画面里没有稿件，借它的手再点一步。
    session.shown = true;
    void session.history("undo");
    session.shown = false;
  });

/** 往这本书里又打几个字。 */
const typeMore = (page: Page, words: string) =>
  page.evaluate((words) => {
    const editor = window.app.session("first" as never)!.editor!;
    const { id } = editor.paragraphs()[3]!;
    editor.replace({ paragraph: id, start: 0, end: 0 }, words);
  }, words);

/**
 * 一段没存上，又点了“全部替换”排在它后面；总库坏了，走到确认恢复。`typed` 是不打字，只排着那一步。
 */
async function restoreOverQueued(page: Page, { typed = true } = {}) {
  await openWithPackage(page);
  await page.evaluate(() => {
    const { fake } = window;
    fake.on("manuscript.find", () => ({
      total: 1,
      page: {
        items: [
          {
            position: { paragraph: "first-p1" as never, start: 0, end: 1 },
            before: "",
            text: "他",
            after: "",
          },
        ],
        unreadable: [],
        next: null,
      },
    }));
    fake.on("manuscript.replace_all", () => {});
  });
  await expect(bar(page)).toHaveText("已保存");
  await button(page, "查找替换").click();
  await page.getByLabel("查找内容").fill("他");
  await page.getByLabel("替换成").fill("换进去的词");
  await expect(button(page, "全部替换")).toBeEnabled();
  await page.evaluate(() => {
    window.fake.hold("manuscript.commit_edit");
    window.fake.hold("manuscript.replace_all");
  });
  if (typed) {
    await page.locator(".ai7-editor p").first().click();
    await page.keyboard.type("还没存上的字");
    await expect
      .poll(async () => (await sent(page, "manuscript.commit_edit")).length)
      .toBeGreaterThan(0);
  }
  await button(page, "全部替换").click();
  await button(page, "换掉这 1 处").click();
  await expect.poll(async () => (await asking(page))?.length).toBe(1);
  await restart(page, "restore_only");
  await confirmInRestoreOnly(page);
}

/** 下一次另存停在系统对话框里，到 `copyNow` 才存下。 */
const slowCopy = (page: Page) =>
  page.evaluate(() => {
    const { saveCopy } = window.fake;
    window.fake.saveCopy = (name, text) =>
      new Promise((resolve) => {
        (window as unknown as { copyNow(): void }).copyNow = () => {
          window.fake.saveCopy = saveCopy;
          resolve(saveCopy.call(window.fake, name, text));
        };
      });
  });
const copyNow = (page: Page) =>
  page.evaluate(() => (window as unknown as { copyNow(): void }).copyNow());

const REPLACE = "刚才点的“全部替换”那一步还没有做完";

test("总库坏了、没存的字后面还排着“全部替换”：说清那一步没做、不在文件里，定了才恢复", async ({
  page,
}) => {
  await restoreOverQueued(page);
  await expect(alert(page)).toContainText("《桂花巷》有 1 段还没保存");
  await expect(alert(page)).toContainText(REPLACE);
  await expect(alert(page)).toContainText(
    "没做完的，另存的文件里没有，恢复以后也不会再做",
  );
  expect(await sent(page, "backup.restore")).toEqual([]);
  await button(page, "另存成文件，再恢复").click();
  await expect(shelfOf(page)).toContainText("恢复好了，1 本书。");
  const copies = await page.evaluate(() => window.fake.copies);
  expect(copies).toHaveLength(1);
  expect(copies[0]).toContain("还没存上的字");
  // 话里说了不在文件里的，文件里就真没有。
  expect(copies[0]).not.toContain("换进去的词");
  expect(await sent(page, "backup.restore")).toHaveLength(1);
  // 说过不要的，恢复以后不补做。
  await restart(page, "ready");
  await expect(bar(page)).not.toHaveText("正在重新打开…");
  expect(await sent(page, "manuscript.replace_all")).toEqual([]);
});

test("总库坏了、只排着“全部替换”：也要问；先不恢复，那一步还在", async ({
  page,
}) => {
  await restoreOverQueued(page, { typed: false });
  await expect(alert(page)).toContainText(`《桂花巷》${REPLACE}`);
  await expect(alert(page)).not.toContainText("段还没保存");
  await alert(page).getByRole("button", { name: "先不恢复" }).click();
  await expect(alert(page)).toBeHidden();
  expect(await sent(page, "backup.restore")).toEqual([]);
  expect(await asking(page)).toHaveLength(1);
  await button(page, "确认恢复").click();
  await button(page, "不做了，直接恢复").click();
  await expect(shelfOf(page)).toContainText("恢复好了，1 本书。");
  expect(await sent(page, "backup.restore")).toHaveLength(1);
});

for (const [how, act, words] of [
  ["又点了一步", undoAgain, "那 2 步还没有做完"],
  [
    "又打了字",
    (page: Page) => typeMore(page, "后打的字"),
    "《桂花巷》有 2 段还没保存",
  ],
] as const) {
  test(`总库坏了，选了另存、等着存的时候${how}：重新问，不恢复`, async ({
    page,
  }) => {
    await restoreOverQueued(page);
    await slowCopy(page);
    await button(page, "另存成文件，再恢复").click();
    await act(page);
    await copyNow(page);
    await expect(alert(page)).toContainText("刚才又有变化");
    await expect(alert(page)).toContainText(words);
    expect(await sent(page, "backup.restore")).toEqual([]);
    await lookFirst(page);
    await button(page, "另存成文件，再恢复").click();
    await expect(shelfOf(page)).toContainText("恢复好了，1 本书。");
    expect(await sent(page, "backup.restore")).toHaveLength(1);
  });

  test(`总库坏了，说了不要、正在清的时候${how}：重新问，字都还在`, async ({
    page,
  }) => {
    await restoreOverQueued(page);
    await slowClear(page, 1200);
    await button(page, "不要这些字，直接恢复").click();
    await act(page);
    await expect(alert(page)).toContainText("刚才又有变化");
    await expect(alert(page)).toContainText(words);
    expect(await sent(page, "backup.restore")).toEqual([]);
    expect(
      await page.evaluate(() =>
        window.app
          .session("first" as never)!
          .editor!.paragraphs()
          .map(({ text }) => text)
          .join(""),
      ),
    ).toContain("还没存上的字");
    await button(page, "不要这些字，直接恢复").click();
    await expect(shelfOf(page)).toContainText("恢复好了，1 本书。");
    expect(await sent(page, "backup.restore")).toHaveLength(1);
  });
}

test("总库坏了，选了另存、等着存的时候点了先不恢复：存归存，不恢复", async ({
  page,
}) => {
  await restoreOverQueued(page);
  await slowCopy(page);
  await button(page, "另存成文件，再恢复").click();
  await alert(page).getByRole("button", { name: "先不恢复" }).click();
  await copyNow(page);
  await expect(alert(page)).toBeHidden();
  expect(await page.evaluate(() => window.fake.copies)).toHaveLength(1);
  await page.waitForTimeout(300);
  expect(await sent(page, "backup.restore")).toEqual([]);
  expect(await asking(page)).toHaveLength(1);
});

test("总库坏了，问着的时候又点了一步：照旧话选的不算，重新问", async ({
  page,
}) => {
  await restoreOverQueued(page);
  await expect(alert(page)).toContainText(REPLACE);
  await undoAgain(page);
  await button(page, "不要这些字，直接恢复").click();
  await expect(alert(page)).toContainText("那 2 步还没有做完");
  expect(await sent(page, "backup.restore")).toEqual([]);
  expect(await asking(page)).toHaveLength(2);
});

/** 这一本现在在编辑器里的字。 */
const wordsOf = (page: Page, book: string) =>
  page.evaluate(
    (book) =>
      window.app
        .session(book as never)
        ?.editor?.paragraphs()
        .map(({ text }) => text)
        .join(""),
    book,
  );

test("总库坏了、两本都有没存的：有一本没清掉，两本都不放，字都还在", async ({
  page,
}) => {
  await openWithPackage(page);
  await expect(bar(page)).toHaveText("已保存");
  await page.evaluate(() => window.fake.hold("manuscript.commit_edit"));
  const type = async (nth: number) => {
    await page.locator(".ai7-editor:visible p").first().click();
    await page.keyboard.type("还没存上的字");
    await expect
      .poll(async () => (await sent(page, "manuscript.commit_edit")).length)
      .toBe(nth);
  };
  await type(1);
  await page.evaluate(() => window.app.open(window.fake.books[1]!.summary));
  await expect(page.locator(".ai7-editor:visible")).toContainText("渡口");
  await type(2);
  await restart(page, "restore_only");
  await confirmInRestoreOnly(page);
  await expect(alert(page)).toContainText("《桂花巷》有 1 段还没保存");
  await expect(alert(page)).toContainText("《渡口》有 1 段还没保存");
  // 只有后一本的那份清不掉。
  await page.evaluate(() => {
    const last = window.fake.calls.findLast(
      ({ op }) =>
        op.name === "manuscript.commit_edit" &&
        op.params.manuscript === "second-manuscript",
    ) as { write_id: string };
    const real = IDBObjectStore.prototype.delete;
    IDBObjectStore.prototype.delete = function (key) {
      const done = real.call(this, key);
      if (key === last.write_id) {
        IDBObjectStore.prototype.delete = real;
        this.transaction.abort();
      }
      return done;
    };
  });
  await button(page, "不要这些字，直接恢复").click();
  await expect(alert(page)).toContainText("没有清掉");
  expect(await sent(page, "backup.restore")).toEqual([]);
  expect(await wordsOf(page, "first")).toContain("还没存上的字");
  expect(await wordsOf(page, "second")).toContain("还没存上的字");
  await button(page, "确认恢复").click();
  await button(page, "不要这些字，直接恢复").click();
  await expect(shelfOf(page)).toContainText("恢复好了，1 本书。");
});

/** 写一条批注，本机记不下来；总库坏了，走到确认恢复。 */
async function restoreOverCard(page: Page, { typed = false } = {}) {
  await openWithPackage(page);
  await expect(bar(page)).toHaveText("已保存");
  await disk(page, { fail: "写到一半的批注" });
  await button(page, "批注").click();
  await page.locator(".ai7-editor p").nth(2).click();
  await button(page, "加批注").click();
  await page.getByRole("textbox", { name: "批注内容" }).fill("写到一半的批注");
  await expect
    .poll(() =>
      page.evaluate(
        () => window.app.session("first" as never)!.unsettled.cards,
      ),
    )
    .toBe("lost");
  if (typed) {
    await page.evaluate(() => window.fake.hold("manuscript.commit_edit"));
    await page.locator(".ai7-editor p").first().click();
    await page.keyboard.type("还没存上的字");
    await expect
      .poll(async () => (await sent(page, "manuscript.commit_edit")).length)
      .toBeGreaterThan(0);
  }
  await restart(page, "restore_only");
  await confirmInRestoreOnly(page);
  await expect(alert(page)).toContainText(
    "《桂花巷》的批注里有 1 处写到一半：“写到一半的批注”",
  );
  expect(await sent(page, "backup.restore")).toEqual([]);
}

test("总库坏了、只有批注没记下来：先问，不出错；不要了才恢复", async ({
  page,
}) => {
  const broken: Error[] = [];
  page.on("pageerror", (error) => broken.push(error));
  await restoreOverCard(page);
  // 另存的文件里没有批注，这时不拿它当办法。
  await expect(button(page, "另存成文件，再恢复")).toHaveCount(0);
  await expect(alert(page)).toContainText("批注恢复以后就没有了");
  await alert(page).getByRole("button", { name: "先不恢复" }).click();
  expect(await sent(page, "backup.restore")).toEqual([]);
  expect(await openHere(page)).toBe(true);
  await button(page, "确认恢复").click();
  await button(page, "不要这些字，直接恢复").click();
  await expect(shelfOf(page)).toContainText("恢复好了，1 本书。");
  expect(await sent(page, "backup.restore")).toHaveLength(1);
  expect(broken).toEqual([]);
});

test("总库坏了、没存的字和批注都有：问话里写明批注也不要了，恢复以后不再摆出来", async ({
  page,
}) => {
  await restoreOverCard(page, { typed: true });
  await expect(alert(page)).toContainText("《桂花巷》有 1 段还没保存");
  await expect(alert(page)).toContainText(
    "批注不在另存的文件里，恢复以后就没有了",
  );
  await button(page, "不要这些字，直接恢复").click();
  await expect(shelfOf(page)).toContainText("恢复好了，1 本书。");
  await disk(page, {});
  await restart(page, "ready");
  await button(page, "返回书库").click();
  await page
    .getByRole("button", { name: /桂花巷/ })
    .first()
    .click();
  await expect(bar(page)).toHaveText("已保存");
  await expect(page.getByRole("textbox", { name: "批注内容" })).toHaveCount(0);
  await expect(page.getByText("意外关了")).toHaveCount(0);
});

test("恢复途中又打开、又打了字的：不当成放掉了，字还在，和换上来的稿件核对过才交", async ({
  page,
}) => {
  await openLibrary(page, withPackage);
  await page.evaluate(() => {
    window.fake.hold("backup.restore");
    window.fake.on("backup.restore", () => {
      // 换上来的稿件同一段是别的字，版本号碰巧一样。
      window.fake.books[0]!.paragraphs[0]!.text = "备份里的第一段。";
      return { books: 1, replaced: "D:/数据/换库前", restarting: false };
    });
  });
  await button(page, "从备份恢复或合并").click();
  await button(page, "选择备份包").click();
  await button(page, "只恢复《桂花巷》").click();
  await button(page, "确认恢复").click();
  await expect
    .poll(async () => (await sent(page, "backup.restore")).length)
    .toBe(1);
  await page.evaluate(() => window.app.open(window.fake.books[0]!.summary));
  await expect(bar(page)).toHaveText("已保存");
  await page.evaluate(() => window.fake.hold("manuscript.commit_edit"));
  await page.locator(".ai7-editor p").first().click();
  await page.keyboard.type("途中打的字");
  await expect
    .poll(async () => (await sent(page, "manuscript.commit_edit")).length)
    .toBeGreaterThan(0);
  await page.evaluate(() => window.fake.release("backup.restore"));
  // 两边都改过的，摆出来让编辑选，不拿旧稿的位置往新稿里写。
  await expect(alert(page)).toContainText("合不到一起");
  await expect(alert(page)).toContainText("途中打的字");
  await expect(alert(page)).toContainText("备份里的第一段。");
});

test("总库被别的程序占着：请关掉再重开，不引到恢复", async ({ page }) => {
  await page.addInitScript(() => {
    window.beforeOpen = (fake) => {
      fake.data = { data: "unavailable", unlisted: null };
      fake.on("library.books", () => {
        throw window.failure(
          { code: "STORAGE_FAILED", reason: { kind: "in_use" } },
          { next: "restart_app" },
        );
      });
    };
  });
  await page.goto("/tests/support/app.html");
  await expect(alert(page)).toContainText("正被别的软件占着");
  await expect(bar(page)).toHaveText("书库打不开");
  await expect(alert(page)).toContainText("重新打开本软件");
  await expect(alert(page).getByRole("button")).toHaveCount(0);
  await expect(page.getByText("从备份恢复")).toHaveCount(0);
  await button(page, "书库").click();
  await expect(shelfOf(page)).toContainText("书库现在打不开");
  await expect(shelfOf(page)).toContainText("正被别的软件占着");
  await expect(shelfOf(page).getByRole("button")).toHaveCount(0);
  // 提示给别的话顶掉了，原因这一页上还有。
  await page.evaluate(() =>
    window.app.notice.set({ text: "别的话。", buttons: [] }),
  );
  await expect(alert(page)).toHaveText("别的话。");
  await expect(shelfOf(page)).toContainText("重新打开本软件");
  await expect(bar(page)).not.toContainText("正在打开");
});

test("有书没列出来：说几本、在哪里，角上说过就不再说", async ({ page }) => {
  await page.addInitScript(() => {
    window.beforeOpen = (fake) => {
      fake.data = {
        data: "ready",
        unlisted: { count: 2, folder: "D:/数据/books" },
      };
    };
  });
  await page.goto("/tests/support/app.html");
  await expect(corner(page)).toContainText("有 2 本书没有列在书库里");
  await expect(corner(page)).toContainText("D:/数据/books");
  await button(page, "知道了").click();
  await expect(corner(page)).not.toContainText("没有列在书库里");
  await button(page, "书库").click();
  await expect(shelfOf(page)).toContainText("有 2 本书没有列在书库里");
});

test("要换掉的书还有没存好的字：先说出来，不恢复", async ({ page }) => {
  await page.addInitScript(`window.prepare = ${withPackage.toString()};`);
  await page.addInitScript(() => {
    window.beforeOpen = (fake) => {
      (window as unknown as { prepare(): void }).prepare();
      const none = () => ({ items: [], unreadable: [], next: null });
      fake.on("library.series", none);
      fake.on("library.credits", none);
    };
  });
  await page.goto("/tests/support/app.html");
  await expect(bar(page)).toHaveText("已保存");
  await page.evaluate(() => window.fake.hold("manuscript.commit_edit"));
  await page.locator(".ai7-editor p").first().click();
  await page.keyboard.type("还没存上的字");
  await button(page, "书库").click();
  await confirmRestore(page);
  await expect(alert(page)).toContainText(
    "还有没存好的文字、批注或还没做完的一步，现在什么都没有动",
  );
  expect(await sent(page, "backup.restore")).toEqual([]);
});

for (const [what, leave] of Object.entries(ONLY)) {
  test(`要换掉的书只有${what}：也先说出来，不恢复`, async ({ page }) => {
    await openWithPackage(page);
    await expect(bar(page)).toHaveText("已保存");
    await leave(page);
    await button(page, "书库").click();
    await confirmRestore(page);
    await expect(alert(page)).toContainText(
      `《桂花巷》${HELD}，现在什么都没有动`,
    );
    expect(await sent(page, "backup.restore")).toEqual([]);
    expect(await openHere(page)).toBe(true);
  });
}

const openHere = (page: Page) =>
  page.evaluate(() => !!window.app.session("first" as never));

test("要换的书：恢复以前放掉；途中又打开的，做完回到书库、再放掉", async ({
  page,
}) => {
  await openLibrary(page, withPackage);
  expect(await openHere(page)).toBe(true);
  await page.evaluate(() => window.fake.hold("backup.restore"));
  await button(page, "从备份恢复或合并").click();
  await button(page, "选择备份包").click();
  await button(page, "只恢复《桂花巷》").click();
  await button(page, "确认恢复").click();
  await expect(shelfOf(page)).toContainText("正在从备份恢复");
  expect(await openHere(page)).toBe(false);
  await page.evaluate(() => window.app.open(window.fake.books[0]!.summary));
  await expect(page.locator(".ai7-editor")).toBeVisible();
  await page.evaluate(() => window.fake.release("backup.restore"));
  await expect(page.locator(".ai7-bar h1")).toHaveText("书库");
  await expect(page.locator(".ai7-editor")).toHaveCount(0);
  expect(await openHere(page)).toBe(false);
});

test("停在不受影响的书里，换库重启：书名旁写正在重新打开", async ({ page }) => {
  await openLibrary(page, withPackage);
  await page.evaluate(() => window.fake.hold("backup.restore"));
  await button(page, "从备份恢复或合并").click();
  await button(page, "选择备份包").click();
  await button(page, "只恢复《桂花巷》").click();
  await button(page, "确认恢复").click();
  await page.evaluate(() => window.app.open(window.fake.books[1]!.summary));
  await expect(bar(page)).toHaveText("已保存");
  await page.evaluate(() => {
    window.fake.delay = 2500;
    window.fake.release("backup.restore");
    window.fake.disconnect();
  });
  await expect(bar(page)).toHaveText("正在重新打开…");
  await expect(page.locator(".ai7-bar h1")).toHaveText("渡口");
});

/**
 * 服务重启，起来碰上书库被别的程序占着。照真服务的先后：先答“正在打开”，
 * 书目等打开完了才答，答的是被占着。
 */
async function restartHeld(
  page: Page,
  kind:
    | "in_use"
    | "upgrade_failed"
    | "upgrade_needs_space"
    | "disk_low"
    | "newer_format"
    | "damaged"
    | "unreadable" = "in_use",
) {
  await page.evaluate(() => {
    window.fake.data = { data: "preparing", unlisted: null };
    window.fake.hold("library.books");
    window.fake.disconnect();
  });
  await expect
    .poll(() => page.evaluate(() => window.app.operations.system.value?.data))
    .toBe("preparing");
  await page.evaluate((kind) => {
    window.fake.data = { data: "unavailable", unlisted: null };
    window.fake.on("library.books", () => {
      throw window.failure(
        { code: "STORAGE_FAILED", reason: { kind } as never },
        { next: "restart_app" },
      );
    });
    window.fake.release("library.books");
  }, kind);
}

/** 说得出原因和下一步，只叫关掉那个软件再重开。 */
async function expectHeld(page: Page) {
  await expect(alert(page)).toContainText("正被别的软件占着");
  await expect(alert(page)).toContainText("重新打开本软件");
  await expect(
    alert(page).getByRole("button", { name: "再试一次" }),
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: "从备份恢复" })).toHaveCount(0);
}

test("恢复完换库重启、碰上书库被占着：说原因和下一步", async ({ page }) => {
  await openLibrary(page, withPackage);
  await confirmRestore(page);
  await expect(shelfOf(page)).toContainText("恢复好了，1 本书。");
  await restartHeld(page);
  await expectHeld(page);
  await expect(shelfOf(page)).toContainText("书库现在打不开");
});

test("停在书库列表时服务重启、碰上书库被占着：说原因和下一步", async ({
  page,
}) => {
  await openLibrary(page, withPackage);
  await restartHeld(page);
  await expectHeld(page);
  // 再重启一次，提示还在。
  await restartHeld(page);
  await expectHeld(page);
});

test("停在稿件页时服务重启、碰上书库被占着：说原因和下一步", async ({
  page,
}) => {
  await openLibrary(page, withPackage);
  await page.evaluate(() => window.app.open(window.fake.books[0]!.summary));
  await expect(bar(page)).toHaveText("已保存");
  await restartHeld(page);
  await expectHeld(page);
  await button(page, "书库").click();
  await expectHeld(page);
});

test("书库被占着时还有没存好的字：原因和另存都在，服务停下了照样说", async ({
  page,
}) => {
  await openLibrary(page, withPackage);
  await page.evaluate(() => window.app.open(window.fake.books[0]!.summary));
  await expect(bar(page)).toHaveText("已保存");
  await restartHeld(page);
  await expectHeld(page);
  // 说完以后才打的字，也要能另存。
  await page.evaluate(() => window.fake.hold("manuscript.commit_edit"));
  await page.locator(".ai7-editor p").first().click();
  await page.keyboard.type("还没存上的字");
  await expectHeld(page);
  await expect(alert(page)).toContainText("《桂花巷》有 1 段还没保存");
  await expect(alert(page)).toContainText("这台电脑上记着");
  await expect(alert(page)).toContainText("重新打开本软件以后才能接着存");
  await expect(alert(page)).not.toContainText("接上以后自己存进去");
  await button(page, "把文字另存成文件").click();
  expect((await page.evaluate(() => window.fake.copies))[0]).toContain(
    "还没存上的字",
  );
  await stopForGood(page);
  await expect(alert(page)).toContainText("不再自动重新打开");
});

test("恢复没成、重启后书库又被占着：两件事都说", async ({ page }) => {
  await openLibrary(page, withPackage);
  await page.evaluate(() =>
    window.fake.on("backup.restore", () => {
      throw window.failure({
        code: "STORAGE_FAILED",
        reason: { kind: "nothing_written" },
      });
    }),
  );
  await confirmRestore(page);
  await expect(alert(page)).toContainText("没有存进去");
  await restartHeld(page);
  await expectHeld(page);
  await expect(alert(page)).toContainText("没有存进去");
});

for (const [kind, todo] of [
  ["upgrade_failed", "重新打开软件再试"],
  ["upgrade_needs_space", "清理一下磁盘，再重新打开软件"],
  ["disk_low", "清理一下磁盘，再重新打开软件"],
  ["newer_format", "把软件更新到最新版"],
  ["damaged", "关掉软件，重新打开"],
  ["unreadable", "关掉软件，重新打开"],
] as const) {
  test(`书库打不开（${kind}）：说清要做什么，不给没用的“再试一次”`, async ({
    page,
  }) => {
    await openLibrary(page, withPackage);
    await restartHeld(page, kind);
    await expect(alert(page)).toContainText(todo);
    await expect(shelfOf(page)).toContainText(todo);
    await expect(button(page, "再试一次")).toHaveCount(0);
    // 提示和书库页一个说法：这时恢复做不了。
    if (kind === "unreadable") {
      await expect(alert(page)).not.toContainText("从备份恢复");
    }
  });
}

test("恢复完、重新接上以后：不再写“稍等一下”", async ({ page }) => {
  await openLibrary(page, withPackage);
  await confirmRestore(page);
  await expect(shelfOf(page)).toContainText("稍等一下");
  await page.evaluate(() => window.fake.disconnect());
  await expect(shelfOf(page)).toContainText("已经重新接上，可以接着做了");
  await expect(shelfOf(page)).not.toContainText("稍等一下");
  await expect(shelfOf(page)).toContainText("恢复好了，1 本书。");
});

test("恢复完重启还是坏的：角上不说“已经从备份恢复”", async ({ page }) => {
  await openLibrary(page, withPackage);
  await page.evaluate(() => window.fake.hold("backup.restore"));
  await confirmRestore(page);
  await button(page, "设置").click();
  await page.evaluate(() => {
    window.fake.operation("r", { kind: { name: "backup.restore" } });
    window.fake.operation("r", {
      status: { state: "ended", end: { result: "succeeded" } },
    });
    window.fake.release("backup.restore");
  });
  await expect(corner(page)).toContainText("已经从备份恢复");
  await page.evaluate(() => {
    window.fake.data = { data: "preparing", unlisted: null };
    window.fake.hold("library.books");
    window.fake.disconnect();
  });
  // 还没有结果，先不说。
  await expect(corner(page)).not.toContainText("已经从备份恢复");
  await expect
    .poll(() => page.evaluate(() => window.app.operations.system.value?.data))
    .toBe("preparing");
  await page.evaluate(() => {
    window.fake.data = { data: "restore_only", unlisted: null };
    window.fake.release("library.books");
  });
  await expect(page.getByText("总目录坏了或者不见了")).toBeVisible();
  await expect(corner(page)).not.toContainText("已经从备份恢复");
});

test("只能恢复时断开：没有结果以前不说“请再恢复一次”", async ({ page }) => {
  await openWithPackage(page, { broken: true });
  await page.evaluate(() => window.fake.hold("backup.restore"));
  await confirmInRestoreOnly(page);
  await expect
    .poll(async () => (await sent(page, "backup.restore")).length)
    .toBe(1);
  await page.evaluate(() => {
    window.fake.hold("system.status");
    window.fake.disconnect();
  });
  await expect(shelfOf(page)).toContainText("还不知道恢复做完没有");
  await expect(shelfOf(page)).not.toContainText("请再恢复一次");
  await expect(button(page, "从备份恢复")).toHaveCount(0);
  await page.evaluate(() => window.fake.release("system.status"));
  await expect(shelfOf(page)).toContainText("请再恢复一次");
  await expect(button(page, "从备份恢复")).toBeVisible();
});
