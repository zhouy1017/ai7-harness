// 从备份恢复和合并：看清楚才动手，两边都改过的由编辑选。

import { expect, type Page, test } from "@playwright/test";
import { HELD, ONLY, button, openLibrary, sent } from "./open";

/** 一份打得开的备份包。`scope` 由各测试改。 */
function withPackage() {
  window.fake.picked = { token: "t" as never, path: "D:/备份/周五.zip" };
  const book = (id: string, title: string) => ({ id: id as never, title });
  window.fake.on("backup.open", ({ package: id }) => ({
    package: id,
    scope: { kind: "library" as const },
    created_at: 1_700_000_000,
    program: "0.9.0",
    books: [
      {
        book: book("first", "桂花巷"),
        here: "newer_here" as const,
        removed: false,
      },
      { book: book("second", "渡口"), here: "same" as const, removed: false },
    ],
    missing: [
      {
        what: "book" as const,
        book: book("x", "坏掉的书"),
        why: "corrupt" as const,
      },
    ],
    only_here: [book("y", "新来的书")],
    library_unreadable: false,
  }));
  window.fake.on("backup.close", () => {});
  window.fake.on("backup.restore", () => ({
    books: 2,
    replaced: "D:/数据/backups/换库前的备份.zip",
    restarting: true,
  }));
  window.fake.on("merge.open", ({ package: id }) => ({
    package: id,
    lines: [
      {
        what: "text" as const,
        added: 1,
        same: 2,
        updated: 0,
        kept: 0,
        conflicts: 2,
      },
    ],
    conflicts: 2,
    left_out: ["settings" as const],
  }));
  window.fake.on("merge.books", () => ({
    items: [
      {
        book: book("first", "桂花巷"),
        result: { result: "conflicts" as const, count: 2 },
      },
      {
        book: book("z", "同名书"),
        result: { result: "same_title" as const, here: "y" as never },
      },
    ],
    unreadable: [],
    next: null,
  }));
  window.fake.on("merge.conflicts", () => ({
    items: ["甲", "乙"].map((record) => ({
      record,
      what: "text" as const,
      book: book("first", "桂花巷"),
      ours: `现在的${record}`,
      theirs: record === "乙" ? null : `备份的${record}`,
    })),
    unreadable: [],
    next: null,
  }));
  window.fake.on("merge.apply", () => ({
    lines: [
      {
        what: "text" as const,
        added: 1,
        same: 2,
        updated: 0,
        kept: 0,
        conflicts: 2,
      },
    ],
    replaced: "D:/数据/backups/换库前的备份.zip",
    restarting: true,
  }));
}

async function openPackage(page: Parameters<typeof openLibrary>[0]) {
  await openLibrary(page, withPackage);
  await button(page, "从备份恢复或合并").click();
  await button(page, "选择备份包").click();
}

test("换整个书库以前说清会丢什么，点了确认才动", async ({ page }) => {
  await openPackage(page);
  await expect(page.getByText("《坏掉的书》整本没有带上")).toBeVisible();
  await expect(page.getByText("《新来的书》")).toBeVisible();
  await button(page, "用这份备份换掉整个书库").click();
  await expect(page.getByText("换完书库里就没有了")).toBeVisible();
  await expect(page.getByText("注意：《桂花巷》")).toBeVisible();
  expect(await sent(page, "backup.restore")).toHaveLength(0);
  await button(page, "确认恢复").click();
  await expect(page.getByText("恢复好了，2 本书。")).toBeVisible();
  await expect(page.getByText("换库前的备份.zip")).toBeVisible();
  await expect(page.getByText("新的改动可能又会合进来")).toBeHidden();
  const [asked] = await sent(page, "backup.restore");
  expect(asked).toMatchObject({ scope: { kind: "library" } });
});

test("单本书的备份包不给换整个书库", async ({ page }) => {
  await openLibrary(page, withPackage);
  await page.evaluate(() => {
    window.fake.on("backup.open", ({ package: id }) => ({
      package: id,
      scope: { kind: "book" as const, book: "first" as never },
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
  });
  await button(page, "从备份恢复或合并").click();
  await button(page, "选择备份包").click();
  await expect(page.getByText("不能拿来换掉整个书库")).toBeVisible();
  await expect(button(page, "用这份备份换掉整个书库")).toBeHidden();
  await button(page, "只恢复《桂花巷》").click();
  await expect(
    page.getByText("书名、作者、责编和书系还用现在的"),
  ).toBeVisible();
  // 另存的只有这一本，不能说成整个书库。
  await button(page, "确认恢复").click();
  await expect(
    page.getByText("换之前的这一本书另存成了一份备份包"),
  ).toBeVisible();
  await expect(page.getByText("新的改动可能又会合进来")).toBeVisible();
});

test("删掉的和读不出来的书不说成没有，恢复以前讲明白", async ({ page }) => {
  await openLibrary(page, withPackage);
  await page.evaluate(() => {
    const book = (id: string, title: string) => ({ id: id as never, title });
    window.fake.on("backup.open", ({ package: id }) => ({
      package: id,
      scope: { kind: "library" as const },
      created_at: 1_700_000_000,
      program: "0.9.0",
      books: [
        {
          book: book("first", "桂花巷"),
          here: "newer_here" as const,
          removed: true,
        },
        {
          book: book("second", "渡口"),
          here: "unreadable" as const,
          removed: false,
        },
      ],
      missing: [],
      only_here: [],
      library_unreadable: false,
    }));
  });
  await button(page, "从备份恢复或合并").click();
  await button(page, "选择备份包").click();
  await expect(
    page.getByText("现在的书库里更新，现在在“删掉的书”里"),
  ).toBeVisible();
  await expect(
    page.getByText("读不出来，或者有它的文件、书库里却没有列着，没法比"),
  ).toBeVisible();
  await button(page, "只恢复《桂花巷》").click();
  await expect(page.getByText("恢复以后会回到书库")).toBeVisible();
  await expect(page.getByText("注意：《桂花巷》")).toBeVisible();
  await button(page, "先不恢复").click();
  await button(page, "只恢复《渡口》").click();
  await expect(page.getByText("不知道备份以后有没有改过")).toBeVisible();
  // 只有文件、没有列在书库里的，服务不给换。说清为什么、怎么办。
  await page.evaluate(() => {
    window.fake.on("backup.restore", () => {
      throw window.failure(
        { code: "STORAGE_FAILED", reason: { kind: "unreadable" } },
        { next: "restart_app" },
      );
    });
  });
  await button(page, "确认恢复").click();
  await expect(page.getByText("《渡口》没有恢复，什么都没有动")).toBeVisible();
  await expect(page.getByText("先把那个文件挪到别处收好")).toBeVisible();
  await expect(page.getByText("本机保存的内容读不出来")).toBeHidden();
});

test("书库总目录坏了或者不见了：看得到包里有什么，只给换整个书库", async ({
  page,
}) => {
  await openLibrary(page, withPackage);
  await page.evaluate(() => {
    window.fake.on("backup.open", ({ package: id }) => ({
      package: id,
      scope: { kind: "library" as const },
      created_at: 1_700_000_000,
      program: "0.9.0",
      books: [
        {
          book: { id: "first" as never, title: "桂花巷" },
          here: "unreadable" as const,
          removed: false,
        },
      ],
      missing: [],
      only_here: [],
      library_unreadable: true,
    }));
    window.fake.on("backup.restore", () => ({
      books: 2,
      replaced: "D:/数据/backups/before-1-1",
      restarting: true,
    }));
  });
  await button(page, "从备份恢复或合并").click();
  await button(page, "选择备份包").click();
  await expect(page.getByText("总目录坏了或者不见了")).toBeVisible();
  await expect(page.getByText("《桂花巷》")).toBeVisible();
  await expect(button(page, "只恢复《桂花巷》")).toBeHidden();
  await expect(button(page, "合并进现在的书库")).toBeHidden();
  await button(page, "用这份备份换掉整个书库").click();
  await expect(page.getByText("说不出哪些书只有现在的书库里有")).toBeVisible();
  await button(page, "确认恢复").click();
  await expect(page.getByText("恢复好了，2 本书。")).toBeVisible();
  await expect(
    page.getByText("换下来的内容放在这个文件夹里：D:/数据/backups/before-1-1"),
  ).toBeVisible();
});

test("打不开的包照实说，现在的书稿不受影响", async ({ page }) => {
  await openLibrary(page, withPackage);
  await page.evaluate(() => {
    window.fake.on("backup.open", () => {
      throw window.failure(
        { code: "STORAGE_FAILED", reason: { kind: "package_damaged" } },
        { next: "choose_another_package" },
      );
    });
  });
  await button(page, "从备份恢复或合并").click();
  await button(page, "选择备份包").click();
  await expect(page.getByText("打不开，或者已经损坏")).toBeVisible();
  await expect(button(page, "换一份备份包")).toBeVisible();
  await expect(button(page, "选择备份包")).toBeVisible();
});

test("两边都改过的每一处选好了才能合并", async ({ page }) => {
  await openPackage(page);
  await button(page, "合并进现在的书库").click();
  await expect(page.getByText("《同名书》：书库里有一本同名")).toBeVisible();
  await expect(page.getByText("删掉了")).toBeVisible();
  await expect(button(page, "开始合并")).toBeDisabled();
  // 逐段选的也一样：没选上的那边整本存下来。
  await expect(page.getByText("会存成这本书的一个版本")).toBeVisible();
  await page.getByLabel("用备份里的：备份的甲").check();
  await expect(button(page, "开始合并")).toBeDisabled();
  await page.getByLabel("用现在的：现在的乙").check();
  await button(page, "开始合并").click();
  await expect(page.getByText("合并好了。")).toBeVisible();
  await expect(page.getByText("在这本书的版本里能找到")).toBeVisible();
  const [asked] = await sent(page, "merge.apply");
  expect(asked).toMatchObject({
    choices: [
      { record: "甲", take: "theirs" },
      { record: "乙", take: "ours" },
    ],
    others: null,
  });
});

test("合并以前说清哪本会收走、哪本不动，正文整本选一边是什么意思", async ({
  page,
}) => {
  await openLibrary(page, withPackage);
  await page.evaluate(() => {
    const book = (id: string, title: string) => ({ id: id as never, title });
    window.fake.on("merge.books", () => ({
      items: [
        { book: book("a", "收走的"), result: { result: "removed" as const } },
        { book: book("b", "没动的"), result: { result: "kept" as const } },
        { book: book("c", "坏的"), result: { result: "unreadable" as const } },
      ],
      unreadable: [],
      next: null,
    }));
    window.fake.on("merge.conflicts", () => ({
      items: ["稿件号", "书号/paragraphs/段号"].map((record) => ({
        record,
        what: "text" as const,
        book: book("first", "桂花巷"),
        ours: `现在的 ${record}`,
        theirs: `备份的 ${record}`,
      })),
      unreadable: [],
      next: null,
    }));
  });
  await button(page, "从备份恢复或合并").click();
  await button(page, "选择备份包").click();
  await button(page, "合并进现在的书库").click();
  await expect(page.getByText("《收走的》：")).toContainText(
    "合并以后会收进“删掉的书”",
  );
  await expect(page.getByText("《没动的》：")).toContainText("不动它");
  await expect(page.getByText("《坏的》：")).toContainText(
    "读不出来，或者有它的文件、书库里却没有列着：不合并，也不动它",
  );
  // 只有整本选一边的那一处说。
  await expect(page.getByText("所以整本选一边")).toHaveCount(1);
  await expect(page.getByText("会存成这本书的一个版本")).toHaveCount(1);
  await expect(page.getByText("不能再一步步撤销")).toBeVisible();
});

test("书库在比较以后又改过：不合并，重新比一遍", async ({ page }) => {
  await openPackage(page);
  await page.evaluate(() => {
    window.fake.on("merge.apply", () => {
      throw window.failure(
        {
          code: "EDIT_STALE",
          reason: {
            kind: "catalog_changed",
            base: 1 as never,
            current: 2 as never,
          },
        },
        { next: "refresh_compare" },
      );
    });
  });
  await button(page, "合并进现在的书库").click();
  await page.getByLabel("没有一处处选的，都").selectOption("ours");
  await button(page, "开始合并").click();
  await expect(page.getByText("书目刚刚在别处改过")).toBeVisible();
  await button(page, "看看现在的样子").click();
  await expect
    .poll(async () => (await sent(page, "merge.open")).length)
    .toBe(2);
  await expect(button(page, "开始合并")).toBeDisabled();
});

test("不用选也会把两边改的字合到一起：说明合并以前的正文存在哪里", async ({
  page,
}) => {
  await openLibrary(page, withPackage);
  const lines = (updated: number, kept: number) => [
    { what: "text" as const, added: 0, same: 2, updated, kept, conflicts: 0 },
  ];
  const mixes = async (updated: number, kept: number) => {
    await page.evaluate(
      (lines) => {
        window.fake.on("merge.open", ({ package: id }) => ({
          package: id,
          lines,
          conflicts: 0,
          left_out: [],
        }));
        window.fake.on("merge.apply", () => ({
          lines,
          replaced: "D:/数据/backups/换库前的备份.zip",
          restarting: true,
        }));
      },
      lines(updated, kept),
    );
    await button(page, "合并进现在的书库").click();
    await expect(button(page, "开始合并")).toBeEnabled();
  };
  const said = page.getByText("合并以前的整本正文也会存成那本书的一个版本");
  await button(page, "从备份恢复或合并").click();
  await button(page, "选择备份包").click();
  await mixes(1, 0);
  await expect(said).toBeHidden();
  await button(page, "先不合并").click();
  await mixes(1, 1);
  await expect(said).toBeVisible();
  await button(page, "开始合并").click();
  await expect(page.getByText("合并好了。")).toBeVisible();
  await expect(
    page.getByText("合并以前的整本正文在那本书的版本里能找到"),
  ).toBeVisible();
});

test("合并选到一半刷新页面：还停在选的那一步，选过的还勾着", async ({
  page,
}) => {
  await openPackage(page);
  await button(page, "合并进现在的书库").click();
  await page.getByLabel("用备份里的：备份的甲").check();
  await page.reload();
  await button(page, "书库").click();
  await expect(page.getByLabel("用备份里的：备份的甲")).toBeChecked();
  await expect(button(page, "开始合并")).toBeDisabled();
});

/** 走到可以点“开始合并”。要动的《桂花巷》排在书单的第二页。 */
async function readyToMerge(page: Page) {
  await page.evaluate(() => {
    const book = (id: string, title: string) => ({ id: id as never, title });
    window.fake.on("merge.books", ({ after }) => ({
      items: [
        after
          ? {
              book: book("first", "桂花巷"),
              result: { result: "conflicts" as const, count: 2 },
            }
          : { book: book("b", "没动的"), result: { result: "kept" as const } },
      ],
      unreadable: [],
      next: after ? null : ("2" as never),
    }));
  });
  await button(page, "从备份恢复或合并").click();
  await button(page, "选择备份包").click();
  await button(page, "合并进现在的书库").click();
  await page.getByLabel("没有一处处选的，都").selectOption("ours");
}

const openHere = (page: Page) =>
  page.evaluate(() => !!window.app.session("first" as never));

test("合并要动的书还有没存好的字：先说出来，不合并", async ({ page }) => {
  await openLibrary(page, withPackage);
  await page
    .getByRole("button", { name: /桂花巷/ })
    .first()
    .click();
  await expect(page.locator(".ai7-bar").getByRole("status")).toHaveText(
    "已保存",
  );
  await page.evaluate(() => window.fake.hold("manuscript.commit_edit"));
  await page.locator(".ai7-editor p").first().click();
  await page.keyboard.type("还没存上的字");
  await button(page, "书库").click();
  await readyToMerge(page);
  await button(page, "开始合并").click();
  await expect(page.getByRole("alert")).toContainText(
    "《桂花巷》还有没存好的文字、批注或还没做完的一步，现在什么都没有动",
  );
  await expect(button(page, "开始合并")).toBeEnabled();
  expect(await sent(page, "merge.apply")).toEqual([]);
  expect(await openHere(page)).toBe(true);
});

for (const [what, leave] of Object.entries(ONLY)) {
  test(`合并要动的书只有${what}：也先说出来，不合并`, async ({ page }) => {
    await openLibrary(page, withPackage);
    await page
      .getByRole("button", { name: /桂花巷/ })
      .first()
      .click();
    await expect(page.locator(".ai7-bar").getByRole("status")).toHaveText(
      "已保存",
    );
    await leave(page);
    await button(page, "书库").click();
    await readyToMerge(page);
    await button(page, "开始合并").click();
    await expect(page.getByRole("alert")).toContainText(
      `《桂花巷》${HELD}，现在什么都没有动`,
    );
    expect(await sent(page, "merge.apply")).toEqual([]);
    expect(await openHere(page)).toBe(true);
  });
}

test("合并要动的书：合并以前放掉；途中又打开的，做完回到书库、再放掉", async ({
  page,
}) => {
  await openLibrary(page, withPackage);
  expect(await openHere(page)).toBe(true);
  await readyToMerge(page);
  await page.evaluate(() => window.fake.hold("merge.apply"));
  await button(page, "开始合并").click();
  await expect
    .poll(async () => (await sent(page, "merge.apply")).length)
    .toBe(1);
  expect(await openHere(page)).toBe(false);
  await page.evaluate(() => window.app.open(window.fake.books[0]!.summary));
  await expect(page.locator(".ai7-editor")).toBeVisible();
  await page.evaluate(() => window.fake.release("merge.apply"));
  await expect(page.locator(".ai7-bar h1")).toHaveText("书库");
  await expect(page.locator(".ai7-editor")).toHaveCount(0);
  expect(await openHere(page)).toBe(false);
});

/** 把这件事收着不答，服务没了、又起一个新的，页面接上。 */
async function cutOff(
  page: Parameters<typeof openLibrary>[0],
  name: "backup.open" | "merge.open",
  start: () => Promise<void>,
): Promise<void> {
  await page.evaluate((name) => window.fake.hold(name), name);
  const asked = (await sent(page, name)).length;
  await start();
  await expect
    .poll(async () => (await sent(page, name)).length)
    .toBe(asked + 1);
  const before = (await sent(page, "system.status")).length;
  await page.evaluate(() => window.fake.disconnect());
  await expect
    .poll(async () => (await sent(page, "system.status")).length)
    .toBeGreaterThan(before);
  await page.evaluate((name) => window.fake.release(name), name);
}

test("打开备份包时断开：说没读完，重选打开了就收走", async ({ page }) => {
  await openLibrary(page, withPackage);
  await button(page, "从备份恢复或合并").click();
  await cutOff(page, "backup.open", () => button(page, "选择备份包").click());
  await expect(page.getByRole("alert")).toContainText("这次没有读完");
  await expect(page.getByText("还不知道刚才那件事")).toHaveCount(0);
  await button(page, "选择备份包").click();
  await expect(button(page, "合并进现在的书库")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("比较两边时断开：说没比完，再比成了就收走", async ({ page }) => {
  await openPackage(page);
  await cutOff(page, "merge.open", () =>
    button(page, "合并进现在的书库").click(),
  );
  await expect(page.getByRole("alert")).toContainText("这次没有比完");
  await expect(page.getByText("还不知道刚才那件事")).toHaveCount(0);
  // 打开的回话一到，那句话就收走；收着回话，看点下去的这一会儿。
  await page.evaluate(() => window.fake.hold("backup.open"));
  await button(page, "选择备份包").click();
  await expect(page.getByRole("alert")).toContainText("这次没有比完");
  await page.evaluate(() => window.fake.release("backup.open"));
  await button(page, "合并进现在的书库").click();
  await expect(button(page, "开始合并")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});
