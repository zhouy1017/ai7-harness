// 导入页：对着假服务走选文件、看预览、改章节、确认，和几种中断。

import { expect, type Page, test } from "@playwright/test";
import { HELD, ONLY } from "../library/open";

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const chapters = (page: Page) => page.getByRole("textbox", { name: /项章名/ });
const calls = (page: Page, name: string) =>
  page.evaluate(
    (name) =>
      window.fake.calls
        .filter((call) => call.op.name === name)
        .map((call) => ("params" in call.op ? call.op.params : null)),
    name,
  );

/** 假服务里的一份导入：六段，三章，按改动算章节。 */
function serve(): void {
  window.beforeOpen = (fake) => {
    const texts = [
      "第一章 出海",
      "天还没亮，船就出了港。",
      "第二章 起风",
      "风从东南来。",
      "第二章 收帆",
      "帆收得很慢。",
    ];
    const opens = new Map([
      [0, texts[0]!],
      [2, texts[2]!],
      [4, texts[4]!],
    ]);
    const preview = (id: never) => ({
      import: id,
      file_name: "样稿.docx",
      title: "样稿",
      converted: false,
      chapters: opens.size,
      paragraphs: texts.length,
      characters: 40,
      revisions: 2,
      comments: 1,
      own_comments: 0,
      issues: 1,
      items: [{ what: "ruby" as const, how: "changed" as const, count: 1 }],
    });
    let current: ReturnType<typeof preview>;
    fake.picked = { token: "t-1" as never, path: "C:/样稿.docx" };
    fake.on("import.open", ({ import: id }) => {
      current = preview(id as never);
      return current;
    });
    // 章节一次给两章，页面要接着取。
    fake.on("import.chapters", ({ after }) => {
      const all = [...opens]
        .sort(([a], [b]) => a - b)
        .map(([paragraph, title]) => ({
          paragraph,
          title,
          paragraphs: 2,
          characters: 10,
          styled: true,
        }));
      return after === null && all.length > 2
        ? { items: all.slice(0, 2), unreadable: [], next: "2" as never }
        : { items: all.slice(after ? 2 : 0), unreadable: [], next: null };
    });
    fake.on("import.issues", () => ({
      items: opens.has(4)
        ? [
            {
              paragraph: 4,
              kind: "repeated_chapter" as const,
              first: 2,
              excerpt: "第二章 收帆",
            },
          ]
        : [],
      unreadable: [],
      next: null,
    }));
    fake.on("import.text", () => ({
      total: texts.length,
      paragraphs: texts.map((text, index) => ({
        text,
        level: 0,
        opens: opens.has(index),
      })),
    }));
    fake.on("import.adjust", ({ import: id, changes }) => {
      for (const change of changes) {
        if (change.kind === "join") opens.delete(change.paragraph);
        if (change.kind === "open") {
          opens.set(change.paragraph, texts[change.paragraph]!);
        }
        if (change.kind === "rename") {
          opens.set(change.paragraph, change.title);
        }
      }
      current = preview(id as never);
      return current;
    });
    fake.on("import.close", () => {});
    fake.on("import.confirm", ({ into }) => {
      const id = into.kind === "new_book" ? into.book : ("x" as never);
      const title = into.kind === "new_book" ? into.title : "";
      fake.books.push({
        summary: {
          ...fake.books[1]!.summary,
          id,
          manuscript: into.manuscript,
          info: { ...fake.books[1]!.summary.info, title },
        },
        paragraphs: fake.books[1]!.paragraphs,
      });
      return {
        book: id,
        manuscript: into.manuscript,
        round: "r-1" as never,
        chapters: opens.size,
        paragraphs: 6,
        characters: 40,
        suggestions: 2,
        comments: 1,
        items: [],
      };
    });
    fake.on("library.book", ({ book }) => ({
      summary: fake.books.find((one) => one.summary.id === book)!.summary,
      people: [],
      credits: null,
      created_at: 0,
    }));
  };
}

async function toImport(page: Page): Promise<void> {
  await button(page, "书库").click();
  await button(page, "导入新书").click();
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(serve);
  await page.goto("/tests/support/app.html");
  await expect(page.getByRole("status")).toHaveText("已保存");
  await toImport(page);
});

test("看预览、合拆改章节、确认、打开新书", async ({ page }) => {
  await button(page, "选择文件").click();
  await expect(chapters(page)).toHaveCount(3);
  await expect(page.getByText("章号和第 3 段的重复")).toBeVisible();
  await expect(page.getByText("注音（1 处）")).toBeVisible();
  expect(await calls(page, "import.confirm")).toEqual([]);

  await button(page, "并到上一章").last().click();
  await expect(chapters(page)).toHaveCount(2);
  await expect(page.getByText("章号和第 3 段的重复")).toHaveCount(0);
  await button(page, "从这里分章").nth(1).click();
  await expect(chapters(page)).toHaveCount(3);
  await chapters(page).first().fill("启程");
  await page.getByRole("textbox", { name: "书名" }).fill("出海记");
  await page.getByLabel("修改直接并进正文，批注不带").check();
  await button(page, "确认导入").click();

  await expect(page.getByText("导进来了")).toBeVisible();
  expect(await calls(page, "import.adjust")).toMatchObject([
    { changes: [{ kind: "join", paragraph: 4 }] },
    { changes: [{ kind: "open", paragraph: 3 }] },
    { changes: [{ kind: "rename", paragraph: 0, title: "启程" }] },
  ]);
  expect(await calls(page, "import.confirm")).toMatchObject([
    { into: { kind: "new_book", title: "出海记" }, revisions: "into_text" },
  ]);
  await button(page, "打开这本书").click();
  await expect(page.locator(".ai7-bar h1")).toHaveText("出海记");
});

test("以前的导出记录读不出来的，预览里一条一条列，说得出哪一条；导进来以后不带着", async ({
  page,
}) => {
  await page.evaluate(() => {
    const book = "b-9" as never;
    const at = new Date(2025, 2, 4, 9, 5, 7).getTime() / 1000;
    const unread_sources = {
      total: 5,
      first: [
        {
          book,
          title: "秋夜",
          exported_at: at,
          number: "3f9a",
          entry: 3,
          why: "entry" as const,
        },
        {
          book,
          title: "秋夜",
          exported_at: at,
          number: "3f9a",
          entry: 4,
          why: "mark" as const,
        },
        {
          book,
          title: "春晨",
          exported_at: null,
          number: null,
          entry: null,
          why: "entry" as const,
        },
      ],
    };
    window.fake.on("import.open", ({ import: id }) => ({
      import: id,
      file_name: "样稿.docx",
      title: "样稿",
      converted: false,
      chapters: 3,
      paragraphs: 6,
      characters: 40,
      revisions: 0,
      comments: 3,
      own_comments: 1,
      issues: 0,
      items: [],
      unread_sources,
    }));
    window.fake.on("import.confirm", ({ into }) => ({
      book: window.fake.books[1]!.summary.id,
      manuscript: into.manuscript,
      round: "r-1" as never,
      chapters: 3,
      paragraphs: 6,
      characters: 40,
      suggestions: 0,
      comments: 3,
      items: [],
    }));
  });
  await button(page, "选择文件").click();
  const listed = page.getByRole("region", { name: "读不出来的导出记录" });
  await expect(listed.getByRole("heading")).toHaveText(
    "有 5 条以前的导出记录读不出来",
  );
  await expect(listed.getByRole("listitem")).toHaveText([
    /^《秋夜》2025.*09:05:07 导出（导出号 3f9a）的第 3 条：记录本身坏了/,
    /^《秋夜》2025.*09:05:07 导出（导出号 3f9a）的第 4 条：记录还在/,
    /^《春晨》有一次导出的一条：记录本身坏了/,
    "另外还有 2 条没有列出来。书库可能坏了不少，请先存一个备份。",
  ]);
  await button(page, "确认导入").click();
  await expect(page.getByText("导进来了", { exact: true })).toBeVisible();
  await expect(listed).toHaveCount(0);
});

test("正在改章名时别的改动刷新了预览，打的字还在，也交上去", async ({
  page,
}) => {
  await button(page, "选择文件").click();
  await expect(chapters(page)).toHaveCount(3);
  await page.evaluate(() => window.fake.hold("import.chapters"));
  await button(page, "并到上一章").last().click();
  await expect
    // 头一次读三章要取两页，第三次才是改完以后重新取的。
    .poll(async () => (await calls(page, "import.chapters")).length)
    .toBe(3);
  await chapters(page).first().fill("启程");
  await page.evaluate(() => window.fake.release("import.chapters"));
  await expect(chapters(page)).toHaveCount(2);
  await expect(chapters(page).first()).toHaveValue("启程");
  await button(page, "确认导入").click();

  await expect(page.getByText("导进来了")).toBeVisible();
  expect(await calls(page, "import.adjust")).toMatchObject([
    { changes: [{ kind: "join", paragraph: 4 }] },
    { changes: [{ kind: "rename", paragraph: 0, title: "启程" }] },
  ]);
});

test("改章名时服务断开，框里退回原来的", async ({ page }) => {
  await button(page, "选择文件").click();
  await expect(chapters(page)).toHaveCount(3);
  await page.evaluate(() => window.fake.hold("import.adjust"));
  await chapters(page).first().fill("启程");
  await chapters(page).first().blur();
  await expect
    .poll(async () => (await calls(page, "import.adjust")).length)
    .toBe(1);
  await expect(chapters(page).first()).toHaveValue("启程");
  await page.evaluate(() => window.fake.disconnect());
  await expect(chapters(page).first()).toHaveValue("第一章 出海");
});

test("确认时服务断开，再点一次，书号稿号不变", async ({ page }) => {
  await button(page, "选择文件").click();
  await expect(chapters(page)).toHaveCount(3);
  await page.evaluate(() => window.fake.hold("import.confirm"));
  await button(page, "确认导入").click();
  await expect(button(page, "正在导进来…")).toBeDisabled();
  await expect
    .poll(async () => (await calls(page, "import.confirm")).length)
    .toBe(1);
  // 说不准导成了没有：不能说成没有导，也不能换一个号再导一本。
  await page.evaluate(() => window.fake.disconnect());
  await expect(button(page, "确认导入")).toBeEnabled();
  await expect(page.getByText("导进来了")).toHaveCount(0);
  await page.evaluate(() => window.fake.release("import.confirm"));
  await button(page, "确认导入").click();
  await expect(page.getByText("导进来了")).toBeVisible();
  const sent = await calls(page, "import.confirm");
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
});

test("服务重启过，读好的那一份没有了，说清楚，回去重新选", async ({ page }) => {
  await button(page, "选择文件").click();
  await expect(chapters(page)).toHaveCount(3);
  await page.evaluate(() =>
    window.fake.on("import.confirm", () => {
      throw window.failure(
        { code: "NOT_FOUND", reason: { kind: "import" } },
        { next: "choose_another_file" },
      );
    }),
  );
  await button(page, "确认导入").click();
  await expect(page.getByRole("alert")).toContainText("预览已经关掉了");
  await expect(button(page, "选择文件")).toBeVisible();
  await expect(chapters(page)).toHaveCount(0);
});

test("取消就放弃这一份，什么都不确认", async ({ page }) => {
  await button(page, "选择文件").click();
  await expect(chapters(page)).toHaveCount(3);
  await button(page, "取消").click();
  await expect(button(page, "选择文件")).toBeVisible();
  expect(await calls(page, "import.close")).toHaveLength(1);
  expect(await calls(page, "import.confirm")).toEqual([]);
});

test("读到一半不导了，晚到的结果不冒出来", async ({ page }) => {
  await page.evaluate(() => window.fake.hold("import.open"));
  await button(page, "选择文件").click();
  await expect(page.getByText("正在读稿件文件…").first()).toBeVisible();
  await button(page, "不导了").click();
  await page.evaluate(() => window.fake.release("import.open"));
  await page.waitForTimeout(200);
  await expect(button(page, "选择文件")).toBeVisible();
  await expect(chapters(page)).toHaveCount(0);
});

test("不导了以后服务答“已经取消”，不再冒出一条提示", async ({ page }) => {
  await page.evaluate(() => {
    window.fake.hold("import.open");
    window.fake.on("import.open", () => {
      throw window.failure({
        code: "CANCELLED",
        reason: { kind: "nothing_written" },
      });
    });
  });
  await button(page, "选择文件").click();
  await button(page, "不导了").click();
  await page.evaluate(() => window.fake.release("import.open"));
  await page.waitForTimeout(200);
  await expect(button(page, "选择文件")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("文件读不了，说原因，可以换一个", async ({ page }) => {
  await page.evaluate(() =>
    window.fake.on("import.open", () => {
      throw window.failure(
        { code: "IMPORT_REFUSED", reason: { kind: "encrypted" } },
        { next: "choose_another_file" },
      );
    }),
  );
  await button(page, "选择文件").click();
  await expect(page.getByRole("alert")).toContainText("没有导进来");
  await expect(button(page, "换一个文件")).toBeVisible();
  await expect(button(page, "选择文件")).toBeVisible();
});

test("页面刷新以后，读好的预览从长操作里取回来", async ({ page }) => {
  await page.addInitScript(() => {
    const before = window.beforeOpen!;
    window.beforeOpen = (fake) => {
      before(fake);
      fake.operation(
        "op-1",
        {
          kind: { name: "import.open" },
          status: { state: "ended", end: { result: "succeeded" } },
        },
        {
          name: "import.open",
          value: {
            import: "i-1" as never,
            file_name: "刷新前.docx",
            title: "刷新前",
            converted: false,
            chapters: 3,
            paragraphs: 6,
            characters: 40,
            revisions: 0,
            comments: 0,
            own_comments: 0,
            issues: 1,
            items: [],
          },
        },
      );
    };
  });
  await page.reload();
  await expect(page.getByRole("status")).toHaveText("已保存");
  await toImport(page);
  await expect(page.getByText("刷新前.docx")).toBeVisible();
  await expect(chapters(page)).toHaveCount(3);
});

const ENDED = { state: "ended", end: { result: "succeeded" } } as const;

/** 刷新以前要的那一件还在服务里做，刷新以后头一次读状态超时。 */
async function refreshedLate(
  page: Page,
  kind: "import.open" | "import.confirm",
) {
  await page.addInitScript((kind) => {
    const before = window.beforeOpen!;
    window.beforeOpen = (fake) => {
      before(fake);
      fake.operation("op-1", { kind: { name: kind } });
      fake.timeouts.set("system.status", 1);
    };
  }, kind);
  await page.reload();
  await expect(page.getByRole("status")).toHaveText("已保存");
}
const endOpened = (page: Page) =>
  page.evaluate((status) => {
    window.fake.operation(
      "op-1",
      { status },
      {
        name: "import.open",
        value: {
          import: "i-1" as never,
          file_name: "刷新前.docx",
          title: "刷新前",
          converted: false,
          chapters: 3,
          paragraphs: 6,
          characters: 40,
          revisions: 0,
          comments: 0,
          own_comments: 0,
          issues: 1,
          items: [],
        },
      },
    );
  }, ENDED);
/** 状态读成过了：刷新以前的那一件，这边知道了。 */
const known = (page: Page) =>
  expect
    .poll(() =>
      page.evaluate(() =>
        window.app.operations.all.value.map(({ late }) => late),
      ),
    )
    .toEqual([true]);

for (const already of [true, false]) {
  test(`刷新以后头一次读状态超时，再读时${already ? "已经读好" : "还在读、后来才读好"}：预览照样取回来`, async ({
    page,
  }) => {
    await refreshedLate(page, "import.open");
    if (already) await endOpened(page);
    await known(page);
    await toImport(page);
    if (!already) {
      await expect(page.getByText("刷新前.docx")).toHaveCount(0);
      await endOpened(page);
    }
    await expect(page.getByText("刷新前.docx")).toBeVisible();
    await expect(chapters(page)).toHaveCount(3);
    expect(await calls(page, "import.open")).toHaveLength(0);
  });
}

const endConfirmed = (page: Page) =>
  page.evaluate((status) => {
    const { id, manuscript } = window.fake.books[1]!.summary;
    window.fake.operation(
      "op-1",
      { status },
      {
        name: "import.confirm",
        value: {
          book: id,
          manuscript,
          round: "i-1" as never,
          chapters: 3,
          paragraphs: 6,
          characters: 40,
          suggestions: 0,
          comments: 0,
          items: [],
        },
      },
    );
  }, ENDED);

test("刷新以后头一次读状态超时，刷新前确认的那次导入：回执照样取回来，不再导一次", async ({
  page,
}) => {
  await refreshedLate(page, "import.confirm");
  await endConfirmed(page);
  await known(page);
  await toImport(page);
  await expect(page.getByText("导进来了", { exact: true })).toHaveCount(1);
  expect(await calls(page, "import.confirm")).toHaveLength(0);
});

for (const kind of ["import.open", "import.confirm"] as const) {
  const end = kind === "import.open" ? endOpened : endConfirmed;
  const shown = (page: Page) =>
    kind === "import.open"
      ? page.getByText("刷新前.docx")
      : page.getByText("导进来了", { exact: true });

  test(`刷新前的 ${kind} 在状态答复还在路上时结束：结果照样取得到`, async ({
    page,
  }) => {
    await refreshedLate(page, kind);
    await page.evaluate(() =>
      window.fake.hold("system.status", { answered: true }),
    );
    // 头一次超时以后再读的这一份，取的是还没结束时的样子。
    await expect
      .poll(async () => (await calls(page, "system.status")).length)
      .toBeGreaterThan(1);
    await end(page);
    await expect
      .poll(() =>
        page.evaluate(
          () => window.app.operations.all.value[0]?.operation.status.state,
        ),
      )
      .toBe("ended");
    await page.evaluate(() => window.fake.release("system.status"));
    await toImport(page);
    await expect(shown(page)).toHaveCount(1);
    expect(await calls(page, kind)).toHaveLength(0);
  });

  test(`刷新前的 ${kind} 结束以后，取结果的那次超时：自己再取，取到就不再问`, async ({
    page,
  }) => {
    await refreshedLate(page, kind);
    await known(page);
    await page.evaluate(() => window.fake.timeouts.set("system.status", 1));
    await end(page);
    await toImport(page);
    await expect(shown(page)).toHaveCount(1);
    const asked = (await calls(page, "system.status")).length;
    await page.waitForTimeout(1500);
    expect(await calls(page, "system.status")).toHaveLength(asked);
    expect(await calls(page, kind)).toHaveLength(0);
  });
}

test("正看着另一份的预览，刷新前那次导入的回执才到：不换掉手里的，角上说一句", async ({
  page,
}) => {
  await refreshedLate(page, "import.confirm");
  await page.evaluate(() => window.fake.hold("system.status"));
  await endConfirmed(page);
  await toImport(page);
  await button(page, "选择文件").click();
  await expect(chapters(page)).toHaveCount(3);
  const title = page.getByRole("textbox", { name: "书名" });
  await title.fill("手里这一本");
  await page.evaluate(() => window.fake.release("system.status"));
  await expect(page.getByText("稿件已经导进来了，在书库里。")).toBeVisible();
  await expect(page.getByText("导进来了", { exact: true })).toHaveCount(0);
  await expect(title).toHaveValue("手里这一本");
  await expect(chapters(page)).toHaveCount(3);
  expect(await calls(page, "import.confirm")).toHaveLength(0);
});

test("状态还没读成时本页自己开的导入，不当成刷新以前要的", async ({ page }) => {
  await page.addInitScript(() => {
    const before = window.beforeOpen!;
    window.beforeOpen = (fake) => {
      before(fake);
      fake.timeouts.set("system.status", 1);
    };
  });
  await page.reload();
  await expect(page.getByRole("status")).toHaveText("已保存");
  await page.evaluate(() => {
    window.fake.hold("import.open");
    const params = { import: "i-9", token: "t-1" } as never;
    void window.app.client.act({ name: "import.open", params });
    window.fake.operation("op-9", {});
  });
  await expect
    .poll(() => page.evaluate(() => !!window.app.operations.system.value))
    .toBe(true);
  const late = await page.evaluate(() =>
    window.app.operations.all.value.map((one) => one.late),
  );
  expect(late).toEqual([false]);
});

test("调用方指定了空书，就导进那一本，不问书名", async ({ page }) => {
  await page.goto("/tests/import/target.html");
  await page.evaluate(() => {
    window.fake.on("import.confirm", ({ into }) => ({
      book: window.fake.books[1]!.summary.id,
      manuscript: into.manuscript,
      round: "r-1" as never,
      chapters: 3,
      paragraphs: 6,
      characters: 40,
      suggestions: 0,
      comments: 0,
      items: [],
    }));
  });
  await expect(page.getByText("导进《渡口》")).toBeVisible();
  await button(page, "选择文件").click();
  await expect(chapters(page)).toHaveCount(3);
  await expect(page.getByRole("textbox", { name: "书名" })).toHaveCount(0);
  await button(page, "确认导入").click();
  await expect(page.getByText("导进来了")).toBeVisible();
  await expect(button(page, "再导一本")).toHaveCount(0);
  const manuscript = await page.evaluate(
    () => window.fake.books[1]!.summary.manuscript,
  );
  expect(await calls(page, "import.confirm")).toMatchObject([
    { into: { kind: "empty_book", manuscript } },
  ]);
  await button(page, "打开这本书").click();
  await expect(page.locator(".ai7-bar h1")).toHaveText("渡口");
});

test("那本空书里有没存好的字，先问，什么都不导", async ({ page }) => {
  await page.goto("/tests/import/target.html");
  await button(page, "选择文件").click();
  await expect(chapters(page)).toHaveCount(3);
  // 另一处正开着这本书，打了字，还没有存进去。
  await page.evaluate(() => {
    window.fake.hold("manuscript.commit_edit");
    window.app.open(window.fake.books[1]!.summary, "manuscript");
    document.querySelector<HTMLElement>("#app")!.hidden = false;
  });
  const words = page.locator(".ai7-editor p", { hasText: "渡口的灯" });
  await words.click();
  await page.keyboard.type("没存的字");
  await expect(words).toContainText("没存的字");

  await button(page, "确认导入").click();
  const alert = page.getByRole("alert");
  await expect(alert).toContainText(`《渡口》${HELD}`);
  await expect(alert).toContainText("什么都没有导进去");
  expect(await calls(page, "import.confirm")).toEqual([]);
  await button(page, "去看那些字").click();
  await expect(words).toContainText("没存的字");

  // 存好了就导得进去。导完手里那一页放掉，不等点“打开”：从书库进去也不会还是空的。
  await page.evaluate(() => {
    const { fake, app } = window;
    const { id } = fake.books[1]!.summary;
    fake.release("manuscript.commit_edit");
    fake.on("import.confirm", ({ into }) => ({
      book: id,
      manuscript: into.manuscript,
      round: "r-1" as never,
      chapters: 3,
      paragraphs: 6,
      characters: 40,
      suggestions: 0,
      comments: 0,
      items: [],
    }));
    fake.hold("import.confirm");
    Object.assign(window, { before: app.session(id) });
  });
  const kept = () =>
    page.evaluate(() => {
      const { id } = window.fake.books[1]!.summary;
      const { before } = window as unknown as { before: unknown };
      return window.app.session(id) === before;
    });
  await expect(page.getByRole("status")).toHaveText("已保存");
  await button(page, "确认导入").click();
  await expect.poll(() => calls(page, "import.confirm")).toHaveLength(1);

  // 正在导的时候又打了字：那一页先留着，说出来。
  await page.evaluate(() => window.fake.hold("manuscript.commit_edit"));
  await words.click();
  await page.keyboard.type("又打的字");
  await page.evaluate(() => window.fake.release("import.confirm"));
  await expect(page.getByText("导进来了")).toBeVisible();
  await expect(alert).toContainText("稿件已经导进去了");
  expect(await kept()).toBe(true);
  await button(page, "知道了").click();
  await button(page, "打开这本书").click();
  await expect(alert).toContainText("稿件已经导进去了");
  expect(await kept()).toBe(true);

  await page.evaluate(() => window.fake.release("manuscript.commit_edit"));
  await expect(page.getByRole("status")).toHaveText("已保存");
  await button(page, "打开这本书").click();
  await expect.poll(kept).toBe(false);
});

for (const [what, leave] of Object.entries(ONLY)) {
  const ready = async (page: Page) => {
    await page.goto("/tests/import/target.html");
    await button(page, "选择文件").click();
    await expect(chapters(page)).toHaveCount(3);
    await page.evaluate(() => {
      window.app.open(window.fake.books[1]!.summary, "manuscript");
      document.querySelector<HTMLElement>("#app")!.hidden = false;
    });
    await expect(page.getByRole("status")).toHaveText("已保存");
  };

  test(`那本空书里只有${what}：也先问，什么都不导`, async ({ page }) => {
    await ready(page);
    await leave(page);
    await button(page, "确认导入").click();
    await expect(page.getByRole("alert")).toContainText(
      `《渡口》${HELD}，现在什么都没有导进去`,
    );
    expect(await calls(page, "import.confirm")).toEqual([]);
  });

  test(`导的途中那本书里才有了${what}：那一页不放，说出来`, async ({
    page,
  }) => {
    await ready(page);
    await page.evaluate(() => {
      const { id } = window.fake.books[1]!.summary;
      window.fake.on("import.confirm", ({ into }) => ({
        book: id,
        manuscript: into.manuscript,
        round: "r-1" as never,
        chapters: 3,
        paragraphs: 6,
        characters: 40,
        suggestions: 0,
        comments: 0,
        items: [],
      }));
      window.fake.hold("import.confirm");
    });
    await button(page, "确认导入").click();
    await expect.poll(() => calls(page, "import.confirm")).toHaveLength(1);
    await leave(page);
    await page.evaluate(() => window.fake.release("import.confirm"));
    await expect(page.getByText("导进来了")).toBeVisible();
    await expect(page.getByRole("alert")).toContainText(
      `《渡口》${HELD}，稿件已经导进去了`,
    );
    expect(await page.evaluate(() => window.app.current?.holds)).toBe(true);
  });
}

/** 刷新以后，服务里有一份读好的预览；`confirming` 是那一份正在导。 */
async function reloadWithPreview(page: Page, confirming: boolean) {
  await page.addInitScript((confirming) => {
    const before = window.beforeOpen!;
    window.beforeOpen = (fake) => {
      before(fake);
      // 改过章节以后只剩两章，长操作里记着的还是打开时的三章。
      fake.on("import.chapters", () => ({
        items: [0, 2].map((paragraph) => ({
          paragraph,
          title: `第${paragraph}章`,
          paragraphs: 2,
          characters: 10,
          styled: true,
        })),
        unreadable: [],
        next: null,
      }));
      fake.operation(
        "op-1",
        {
          kind: { name: "import.open" },
          status: { state: "ended", end: { result: "succeeded" } },
        },
        {
          name: "import.open",
          value: {
            import: "i-1" as never,
            file_name: "刷新前.docx",
            title: "刷新前",
            converted: false,
            chapters: 3,
            paragraphs: 6,
            characters: 40,
            revisions: 0,
            comments: 0,
            own_comments: 0,
            issues: 0,
            items: [],
          },
        },
      );
      if (confirming) {
        fake.operation("op-2", { kind: { name: "import.confirm" } });
      }
    };
  }, confirming);
  await page.reload();
  await expect(page.getByRole("status")).toHaveText("已保存");
  await toImport(page);
  await expect(chapters(page)).toHaveCount(2);
}

test("刷新取回的预览，章数照现在的章节说", async ({ page }) => {
  await reloadWithPreview(page, false);
  await expect(page.getByText("刷新前.docx：2 章")).toBeVisible();
});

test("正在导的时候刷新：不能再点一次确认", async ({ page }) => {
  await reloadWithPreview(page, true);
  await expect(button(page, "正在导进来…")).toBeDisabled();
  await expect(button(page, "取消")).toBeDisabled();
  await page.evaluate(() =>
    window.fake.operation("op-2", {
      status: { state: "ended", end: { result: "cancelled" } },
    }),
  );
  await expect(button(page, "确认导入")).toBeEnabled();
});

/** 刷新以前确认的那一次办完了，回执是 `round` 那一份的。 */
const confirmedAs = (page: Page, op: string, round: string) =>
  page.evaluate(
    ([op, round]) => {
      const { id, manuscript } = window.fake.books[1]!.summary;
      window.fake.operation(
        op!,
        {
          kind: { name: "import.confirm" },
          status: { state: "ended", end: { result: "succeeded" } },
        },
        {
          name: "import.confirm",
          value: {
            book: id,
            manuscript,
            round: round as never,
            chapters: 2,
            paragraphs: 6,
            characters: 40,
            suggestions: 0,
            comments: 0,
            items: [],
          },
        },
      );
    },
    [op, round],
  );

for (const late of [false, true]) {
  test(`正在导的时候刷新，后来导成了${late ? "、取回执那次超时" : ""}：接回这一份的回执，中间不能改、不能再确认`, async ({
    page,
  }) => {
    await reloadWithPreview(page, true);
    const title = page.getByRole("textbox", { name: "书名" });
    await expect(chapters(page)).toHaveCount(2);
    await expect(title).toBeDisabled();
    await page.evaluate((late) => {
      if (late) window.fake.timeouts.set("system.status", 1);
      window.fake.hold("system.status");
    }, late);
    await confirmedAs(page, "op-2", "i-1");
    await page.waitForTimeout(300);
    // 回执没取到以前，角上不说，也就没有“知道了”能把它收走。
    await expect(button(page, "知道了")).toHaveCount(0);
    await expectLocked(page);
    await page.evaluate(() => window.fake.release("system.status"));
    await expect(page.getByText("导进来了", { exact: true })).toBeVisible();
    expect(await calls(page, "import.confirm")).toHaveLength(0);
    // 这一份已经用完了，再导一本时不翻出来。
    await button(page, "再导一本").click();
    await expect(button(page, "选择文件")).toBeVisible();
    await expect(page.getByText("刷新前.docx")).toHaveCount(0);
  });
}

const MAYBE = "说不定已经导进来了。先到书库里看看";

/**
 * 正在导的时候刷新，后来导成了，可服务已经把那一条挤掉，取不到回执；头一次去问手里这份还在不在超时，
 * 再问的那次扣着。`same` 是导成的就是手里这一份，服务里已经没有它了。
 */
async function loseReceipt(page: Page, same: boolean): Promise<void> {
  await reloadWithPreview(page, true);
  await expect(chapters(page)).toHaveCount(2);
  const asked = async () => (await calls(page, "import.chapters")).length;
  const before = await asked();
  await page.evaluate((same) => {
    const { fake } = window;
    const there = {
      items: [0, 2].map((paragraph) => ({
        paragraph,
        title: `第${paragraph}章`,
        paragraphs: 2,
        characters: 10,
        styled: true,
      })),
      unreadable: [],
      next: null,
    };
    fake.on("import.chapters", ({ import: id }) => {
      if (same && id === "i-1") {
        throw window.failure({
          code: "NOT_FOUND",
          reason: { kind: "import" },
        });
      }
      return there;
    });
    fake.timeouts.set("import.chapters", 1);
    fake.operation("op-2", {
      status: { state: "ended", end: { result: "succeeded" } },
    });
    fake.evict("op-2");
  }, same);
  await expect.poll(asked).toBe(before + 1);
  await page.evaluate(() => window.fake.hold("import.chapters"));
  await expect.poll(asked).toBe(before + 2);
}

/** 没问准以前：不能改，也不能确认。 */
async function expectLocked(page: Page): Promise<void> {
  await expect(
    page.getByRole("button", { name: /^(正在核对导进去没有|正在导进来)…$/ }),
  ).toBeDisabled();
  await expect(page.getByRole("textbox", { name: "书名" })).toBeDisabled();
}

for (const same of [true, false]) {
  for (const heard of [true, false]) {
    test(`正在导的时候刷新，回执被挤掉${heard ? "、没问准就点了“知道了”" : ""}，导成的${same ? "就是这一份：回去选文件，说清先看书库，能另导一本" : "是另一份：这一份照样能确认"}`, async ({
      page,
    }) => {
      await loseReceipt(page, same);
      const done = page.getByText("稿件已经导进来了，在书库里。");
      await expect(done).toBeVisible();
      await expectLocked(page);
      if (heard) {
        await button(page, "知道了").click();
        await expect(done).toHaveCount(0);
        await page.waitForTimeout(200);
        await expectLocked(page);
      }
      await page.evaluate(() => window.fake.release("import.chapters"));
      if (same) {
        await expect(page.getByText(MAYBE)).toBeVisible();
        await expect(page.getByText("刷新前.docx")).toHaveCount(0);
        await button(page, "选择文件").click();
      } else {
        await expect(page.getByText("刷新前.docx")).toBeVisible();
      }
      await expect(button(page, "确认导入")).toBeEnabled();
      await expect(button(page, "取消")).toBeEnabled();
      await expect(page.getByText(MAYBE)).toHaveCount(same ? 1 : 0);
      expect(await calls(page, "import.confirm")).toHaveLength(0);
    });
  }
}

test("正在导的时候刷新，回执被挤掉，没问准就又断开：接上以后照样先问，问准以前不放开", async ({
  page,
}) => {
  await loseReceipt(page, true);
  await page.evaluate(() => window.fake.hold("system.status"));
  await restartService(page);
  await page.waitForTimeout(300);
  await expectLocked(page);
  await page.evaluate(() => {
    window.fake.release("import.chapters");
    window.fake.release("system.status");
  });
  await expect(page.getByText(MAYBE)).toBeVisible();
  await expect(button(page, "选择文件")).toBeVisible();
  expect(await calls(page, "import.confirm")).toHaveLength(0);
});

test("刷新以前点过确认，没等问准就取消：说清可能已经导进去，旧的那份不再翻出来", async ({
  page,
}) => {
  await loseReceipt(page, true);
  await button(page, "知道了").click();
  await button(page, "取消").click();
  await expect(page.getByText(MAYBE)).toBeVisible();
  await expect(button(page, "选择文件")).toBeVisible();
  await page.evaluate(() => window.fake.release("import.chapters"));
  await page.waitForTimeout(200);
  await expect(page.getByText("刷新前.docx")).toHaveCount(0);
  expect(await calls(page, "import.confirm")).toHaveLength(0);
});

test("正在导的时候刷新，导成的是另一份：这一份照样能改、能确认", async ({
  page,
}) => {
  await reloadWithPreview(page, true);
  await expect(chapters(page)).toHaveCount(2);
  await confirmedAs(page, "op-2", "i-0");
  await expect(button(page, "确认导入")).toBeEnabled();
  await expect(page.getByRole("textbox", { name: "书名" })).toBeEnabled();
  await expect(page.getByText("稿件已经导进来了，在书库里。")).toBeVisible();
  await expect(page.getByText("导进来了", { exact: true })).toHaveCount(0);
});

test("这本书已经有稿了：提示旁能重新选一本", async ({ page }) => {
  await page.evaluate(() => {
    const none = () => ({ items: [], unreadable: [], next: null });
    window.fake.on("library.series", none);
    window.fake.on("library.credits", none);
    const empty = window.fake.books[1]!;
    empty.summary = { ...empty.summary, paragraphs: 0 };
    window.fake.change("catalog", null);
    window.fake.on("import.confirm", () => {
      throw window.failure(
        { code: "IMPORT_REFUSED", reason: { kind: "book_not_empty" } },
        { next: "choose_another_book" },
      );
    });
  });
  await button(page, "书库").click();
  await button(page, "导入稿件").click();
  await button(page, "选择文件").click();
  await expect(chapters(page)).toHaveCount(3);
  await button(page, "确认导入").click();
  await button(page, "重新选一本书").click();
  await expect(button(page, "新建一本书")).toBeVisible();
  await expect.poll(() => calls(page, "import.close")).toHaveLength(1);
});

test("点进去发现那本书已经有稿了：也能重新选一本", async ({ page }) => {
  await page.evaluate(() => {
    const none = () => ({ items: [], unreadable: [], next: null });
    window.fake.on("library.series", none);
    window.fake.on("library.credits", none);
    // 列表还写着空的，点进去读到的已经有稿了。
    const real = window.fake.books[1]!.summary;
    window.fake.books[1]!.summary = { ...real, paragraphs: 0 };
    window.fake.change("catalog", null);
    window.fake.on("library.book", () => ({
      summary: real,
      people: [],
      credits: null,
      created_at: 0,
    }));
  });
  await button(page, "书库").click();
  await button(page, "导入稿件").click();
  await expect(page.getByText("《渡口》已经有稿件了")).toBeVisible();
  await button(page, "重新选一本").click();
  await expect(button(page, "新建一本书")).toBeVisible();
});

/** 服务没了、又起了一个新的，页面接上了。 */
async function restartService(page: Page): Promise<void> {
  const before = (await calls(page, "system.status")).length;
  await page.evaluate(() => window.fake.disconnect());
  await expect
    .poll(async () => (await calls(page, "system.status")).length)
    .toBeGreaterThan(before);
}

const unsure = (page: Page) => page.getByText("还不知道刚才那件事办成了没有");

test("读文件时断开：说没读完，不说可能办了；重选读成就收走", async ({
  page,
}) => {
  await page.evaluate(() => window.fake.hold("import.open"));
  await button(page, "选择文件").click();
  await expect
    .poll(async () => (await calls(page, "import.open")).length)
    .toBe(1);
  await restartService(page);
  await expect(page.getByRole("alert")).toContainText("这次没有读完");
  await expect(unsure(page)).toHaveCount(0);
  await page.evaluate(() => window.fake.release("import.open"));
  await button(page, "选择文件").click();
  await expect(chapters(page)).toHaveCount(3);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("确认时断开，再确认导成了，那句“还不知道”收走", async ({ page }) => {
  await button(page, "选择文件").click();
  await expect(chapters(page)).toHaveCount(3);
  await page.evaluate(() => window.fake.hold("import.confirm"));
  await button(page, "确认导入").click();
  await expect
    .poll(async () => (await calls(page, "import.confirm")).length)
    .toBe(1);
  await restartService(page);
  await expect(unsure(page)).toBeVisible();
  await page.evaluate(() => window.fake.release("import.confirm"));
  await button(page, "确认导入").click();
  await expect(page.getByText("导进来了")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("确认时断开又取消、另选一份：旧提示收走，新的预览不受影响", async ({
  page,
}) => {
  await button(page, "选择文件").click();
  await expect(chapters(page)).toHaveCount(3);
  await page.evaluate(() => window.fake.hold("import.confirm"));
  await button(page, "确认导入").click();
  await expect
    .poll(async () => (await calls(page, "import.confirm")).length)
    .toBe(1);
  await restartService(page);
  await expect(unsure(page)).toBeVisible();
  await button(page, "取消").click();
  await expect(unsure(page)).toHaveCount(0);
  await button(page, "选择文件").click();
  await expect(chapters(page)).toHaveCount(3);
  await expect(button(page, "查一下现在的情况")).toHaveCount(0);
});

test("放弃预览时断开：预览跟着旧服务没了，不用再说什么", async ({ page }) => {
  await button(page, "选择文件").click();
  await expect(chapters(page)).toHaveCount(3);
  await page.evaluate(() => window.fake.hold("import.close"));
  await button(page, "取消").click();
  await expect
    .poll(async () => (await calls(page, "import.close")).length)
    .toBe(1);
  await restartService(page);
  await expect(button(page, "选择文件")).toBeVisible();
  await page.waitForTimeout(200);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("改章节时断开：说这处没改成，不说可能办了", async ({ page }) => {
  await button(page, "选择文件").click();
  await expect(chapters(page)).toHaveCount(3);
  await page.evaluate(() => window.fake.hold("import.adjust"));
  await button(page, "并到上一章").last().click();
  await expect
    .poll(async () => (await calls(page, "import.adjust")).length)
    .toBe(1);
  await restartService(page);
  await expect(page.getByRole("alert")).toContainText("这处章节没有改成");
  await expect(unsure(page)).toHaveCount(0);
});

test("拖进来的稿件读到一半断开：同样照实说，重选读成就收走", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const before = window.beforeOpen!;
    window.beforeOpen = (fake) => {
      before(fake);
      const connect = fake.connect.bind(fake);
      fake.connect = (onFrame, onCloseAsked, ...rest: unknown[]) => {
        Object.assign(window, { dropIn: rest[0] });
        return connect(onFrame, onCloseAsked);
      };
      fake.hold("import.open");
    };
  });
  await page.reload();
  await expect(page.getByRole("status")).toHaveText("已保存");
  await page.evaluate(() =>
    (window as unknown as { dropIn: (dropped: unknown) => void }).dropIn({
      file: { token: "t-2", path: "C:/样稿.docx" },
    }),
  );
  await expect
    .poll(async () => (await calls(page, "import.open")).length)
    .toBe(1);
  await restartService(page);
  await expect(page.getByRole("alert")).toContainText("这次没有读完");
  await expect(unsure(page)).toHaveCount(0);
  await page.evaluate(() => window.fake.release("import.open"));
  await button(page, "选择文件").click();
  await expect(chapters(page)).toHaveCount(3);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

for (const ended of [false, true]) {
  test(`拖进来的那一份${ended ? "读完了、结果还在路上" : "还在读"}，刷新前那次导入的回执先到：不摆它的，读好了照样出预览`, async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const before = window.beforeOpen!;
      window.beforeOpen = (fake) => {
        before(fake);
        const connect = fake.connect.bind(fake);
        fake.connect = (onFrame, onCloseAsked, ...rest: unknown[]) => {
          Object.assign(window, { dropIn: rest[0] });
          return connect(onFrame, onCloseAsked);
        };
        fake.operation("op-1", { kind: { name: "import.confirm" } });
        fake.timeouts.set("system.status", 1);
      };
    });
    await page.reload();
    await expect(page.getByRole("status")).toHaveText("已保存");
    await page.evaluate(() => {
      const { fake } = window;
      fake.hold("import.open");
      fake.hold("system.status");
      (window as unknown as { dropIn: (dropped: unknown) => void }).dropIn({
        file: { token: "t-2", path: "C:/样稿.docx" },
      });
    });
    await expect
      .poll(async () => (await calls(page, "import.open")).length)
      .toBe(1);
    await page.evaluate(
      ([ended, status]) =>
        window.fake.operation("op-2", ended ? { status } : {}),
      [ended, ENDED] as const,
    );
    await confirmedAs(page, "op-1", "i-0");
    await page.evaluate(() => window.fake.release("system.status"));
    await expect(page.getByText("稿件已经导进来了，在书库里。")).toBeVisible();
    await expect(page.getByText("导进来了", { exact: true })).toHaveCount(0);
    await page.evaluate(() => window.fake.release("import.open"));
    await expect(page.getByText("样稿.docx：3 章")).toBeVisible();
    await expect(page.getByText("导进来了", { exact: true })).toHaveCount(0);
    expect(await calls(page, "import.open")).toHaveLength(1);
  });
}
