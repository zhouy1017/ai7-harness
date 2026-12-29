import { expect, type Locator, type Page, test } from "@playwright/test";
import type { Area } from "../../src/generated/Area";
import type { ReadOp } from "../../src/generated/ReadOp";
import type { VersionSide } from "../../src/generated/VersionSide";

// 服务变慢、断开、说依据过期、漏了通知的时候，页面怎么办。

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const status = (page: Page) => page.getByRole("status");
const alert = (page: Page) => page.getByRole("alert");
const first = (page: Page) => page.locator(".ai7-editor p").first();
/** 点进这一段，光标到最前面。刚聚焦的 200 毫秒里跳到全文开头，编辑器会当成浏览器的毛病改回去。 */
const toStart = async (page: Page, paragraph: Locator) => {
  await paragraph.click();
  await page.waitForTimeout(250);
  await page.keyboard.press("ControlOrMeta+ArrowUp");
  await expect
    .poll(() => page.evaluate(() => getSelection()?.anchorOffset))
    .toBe(0);
};
const reads = (page: Page, from = 0) =>
  page.evaluate(
    (from) =>
      window.fake.calls
        .slice(from)
        .filter(({ mode }) => mode === "read")
        .map(({ op }) => op.name),
    from,
  );
const asked = (page: Page) => page.evaluate(() => window.fake.calls.length);
/**
 * 打开一本书以后，眼前的标记比“已保存”晚一点才去读。等它发出去了，再取数请求的起点。
 */
const marksAsked = (page: Page, manuscript: string) =>
  expect
    .poll(() =>
      page.evaluate(
        (manuscript) =>
          window.fake.calls.some(
            ({ op }) =>
              op.name === "marks.page" && op.params.manuscript === manuscript,
          ),
        manuscript,
      ),
    )
    .toBe(true);

/** 别处把第一段改了。通知另外发。 */
const editElsewhere = (page: Page) =>
  page.evaluate(() => {
    window.fake.books[0]!.paragraphs[0]!.text = "别处改过的一段。";
    window.fake.change("text", "first", false);
  });

test.beforeEach(async ({ page }) => {
  await page.goto("/tests/support/app.html");
  await expect(status(page)).toHaveText("已保存");
  await marksAsked(page, "first-manuscript");
});

test("通知的序号断了，手里的全部重新核对", async ({ page }) => {
  await button(page, "书库").click();
  await expect(button(page, "渡口")).toBeVisible();
  await button(page, "桂花巷").click();
  // 先收到一条，才知道后面该是第几条。
  await page.evaluate(() => window.fake.change("marks", "first"));
  await editElsewhere(page);
  await page.waitForTimeout(200);
  await expect(first(page)).not.toHaveText("别处改过的一段。");
  // 说稿件变了的那条丢了，只来了后面不相干的一条。
  await page.evaluate(() =>
    window.fake.event(
      {
        kind: "data_changed",
        value: { book: "second" as never, area: "marks", version: 9 as never },
      },
      { lost: 1 },
    ),
  );
  await expect(first(page)).toHaveText("别处改过的一段。");
});

test("上一个服务进程的通知不作数", async ({ page }) => {
  await editElsewhere(page);
  const from = await asked(page);
  await page.evaluate(() => {
    const value = {
      book: "first" as never,
      area: "text" as const,
      version: 99 as never,
    };
    window.fake.event({ kind: "data_changed", value }, { epoch: "epoch-0" });
    const kind = { name: "store.check" as const, book: null };
    window.fake.event(
      {
        kind: "operation",
        value: {
          id: "old" as never,
          kind,
          progress: { done: 0, total: null },
          status: { state: "running" },
        },
      },
      { epoch: "epoch-0" },
    );
  });
  await page.waitForTimeout(300);
  expect(await asked(page)).toBe(from);
  await expect(first(page)).not.toHaveText("别处改过的一段。");
  await expect(page.getByRole("progressbar")).toHaveCount(0);
});

test("同一份数据几处同时要，只问一次；没变就不重画", async ({ page }) => {
  const from = await asked(page);
  await page.evaluate(() => {
    const op = {
      name: "library.books" as const,
      params: {
        search: "桂",
        filter: { author: null, editor: null, series: null },
        order: "recent" as const,
        shelf: "in_use" as const,
        after: null,
      },
    };
    const drawn = [0, 0];
    Object.assign(window, { drawn });
    window.app.cache.watch(op, () => drawn[0]!++);
    window.app.cache.watch(op, () => drawn[1]!++);
  });
  const drawn = () =>
    page.evaluate(() => (window as unknown as { drawn: number[] }).drawn);
  // 空的一次，读到一次。
  await expect.poll(drawn).toEqual([2, 2]);
  expect(await reads(page, from)).toEqual(["library.books"]);

  // 通知来了，核对下来没变。
  await page.evaluate(() =>
    window.fake.event({
      kind: "data_changed",
      value: { book: null, area: "catalog", version: 1 as never },
    }),
  );
  await expect.poll(async () => (await reads(page, from)).length).toBe(2);
  await page.waitForTimeout(100);
  expect(await drawn()).toEqual([2, 2]);

  await page.evaluate(() => window.fake.change("catalog", null));
  await expect.poll(drawn).toEqual([3, 3]);
});

test("答得慢时接着打字，不丢不乱，存好才说已保存", async ({ page }) => {
  await page.evaluate(() => window.fake.hold("manuscript.commit_edit"));
  await toStart(page, first(page));
  await page.keyboard.type("慢");
  await expect(status(page)).toHaveText("正在保存…");
  await page.keyboard.type("也要打");
  await page.waitForTimeout(600);
  await expect(status(page)).toHaveText("正在保存…");
  await page.evaluate(() => window.fake.release("manuscript.commit_edit"));
  await expect(status(page)).toHaveText("已保存");
  const saved = await page.evaluate(
    () => window.fake.books[0]!.paragraphs[0]!.text,
  );
  expect(saved).toContain("慢也要打");
  await expect(first(page)).toHaveText(saved);
});

test("交的途中服务断了，接上以后用原来的标识再交", async ({ page }) => {
  await page.evaluate(() => window.fake.hold("manuscript.commit_edit"));
  await first(page).click();
  await page.keyboard.type("断");
  await expect(status(page)).toHaveText("正在保存…");
  await page.evaluate(() => {
    window.fake.release("system.status");
    window.fake.disconnect();
  });
  await page.evaluate(() => window.fake.release("manuscript.commit_edit"));
  await expect(status(page)).toHaveText("已保存");
  const ids = await page.evaluate(() =>
    window.fake.calls.flatMap((call) =>
      call.mode === "write" ? [call.write_id] : [],
    ),
  );
  expect(ids.length).toBeGreaterThan(1);
  expect(new Set(ids).size).toBe(1);
  expect(
    await page.evaluate(
      () => window.fake.books[0]!.paragraphs[0]!.text.match(/断/g)!.length,
    ),
  ).toBe(1);
});

test("别处先改了，草稿留着，两边都看得到", async ({ page }) => {
  await editElsewhere(page);
  await first(page).click();
  await page.keyboard.type("我的");
  await expect(status(page)).toHaveText("没有存进去，草稿还在");
  await button(page, "比较两边").click();
  await expect(alert(page).locator("dd").first()).toHaveText(
    "别处改过的一段。",
  );
  await expect(alert(page).locator("dd").nth(1)).toContainText("我的");
});

/** 看得见的那本书的第一段。收起来的书也还在页面里。 */
const top = (page: Page) => page.locator(".ai7-editor:visible p").first();
/** 打开“渡口”，只有两段，一次就读完。在开头打字。 */
const openShort = async (page: Page) => {
  await button(page, "书库").click();
  await button(page, "渡口").click();
  await expect(top(page)).toHaveText("渡口的灯还亮着。");
  await marksAsked(page, "second-manuscript");
};
const typeAtStart = async (page: Page, words: string) => {
  await toStart(page, top(page));
  await page.keyboard.type(words);
};
const versions = (page: Page) =>
  page.evaluate(() => [
    window.app.session("second" as never)!.version,
    window.fake.version("text", "second"),
  ]);
/** 通知漏了一条：说不清是哪一样变了。 */
const loseNotice = (page: Page) =>
  page.evaluate(() =>
    window.fake.event(
      {
        kind: "data_changed",
        value: { book: null, area: "rules", version: 9 as never },
      },
      { lost: 1 },
    ),
  );

test("整份重读比存字答得晚，不盖掉刚存好的字", async ({ page }) => {
  await openShort(page);
  await page.evaluate(() => {
    const { fake } = window;
    const { paragraphs } = fake.books[1]!;
    // 别处改了另一段。这一次提交不和它相干，服务收下了。
    paragraphs[1]!.text = "船又来了。";
    fake.change("text", "second", false);
    fake.on("manuscript.commit_edit", ({ changes }) => {
      const [change] = changes;
      if (change?.kind !== "text") throw new Error("只该有改字");
      paragraphs[0]!.text = change.text + paragraphs[0]!.text;
      fake.change("text", "second", false);
    });
    fake.hold("manuscript.paragraphs", { answered: true });
    void window.app.session("second" as never)!.refresh();
  });
  await expect.poll(() => reads(page)).toContain("manuscript.paragraphs");
  await typeAtStart(page, "新写的");
  await expect(status(page)).toHaveText("已保存");
  await expect.poll(() => versions(page)).toEqual([3, 3]);
  await page.evaluate(() => window.fake.release("manuscript.paragraphs"));
  await page.waitForTimeout(200);
  await expect(top(page)).toHaveText("新写的渡口的灯还亮着。");
  expect(await versions(page)).toEqual([3, 3]);
});

test("正读着的时候漏了通知，读完再核对一次", async ({ page }) => {
  await openShort(page);
  await page.evaluate(() => {
    window.fake.change("marks", "second");
    window.fake.hold("manuscript.paragraphs", { answered: true });
    void window.app.session("second" as never)!.refresh();
  });
  // 问的时候还没变，答的是“没变”；等它答的途中变了。
  await page.waitForTimeout(50);
  await page.evaluate(() => {
    window.fake.books[1]!.paragraphs[0]!.text = "灯灭了。";
    window.fake.change("text", "second", false);
  });
  await loseNotice(page);
  await page.waitForTimeout(50);
  await page.evaluate(() => window.fake.release("manuscript.paragraphs"));
  await expect(top(page)).toHaveText("灯灭了。");
});

test("有草稿时别处又改了，草稿存好以后跟上", async ({ page }) => {
  await openShort(page);
  await page.evaluate(() =>
    window.fake.hold("manuscript.commit_edit", { answered: true }),
  );
  await typeAtStart(page, "我的");
  await expect(status(page)).toHaveText("正在保存…");
  await expect.poll(() => versions(page)).toEqual([1, 2]);
  // 服务已经写下了，回执还在路上，别处接着又改了一段。
  const from = await asked(page);
  await page.evaluate(() => {
    window.fake.books[1]!.paragraphs[1]!.text = "船又走了。";
    window.fake.change("text", "second");
  });
  await page.waitForTimeout(100);
  expect(await reads(page, from)).toEqual([]);
  await page.evaluate(() => window.fake.release("manuscript.commit_edit"));
  const editor = page.locator(".ai7-editor:visible p");
  await expect(editor).toHaveText(["我的渡口的灯还亮着。", "船又走了。"]);
  expect(await versions(page)).toEqual([3, 3]);
});

test("自己存出来的那一版，不再去读一遍", async ({ page }) => {
  await openShort(page);
  await page.evaluate(() =>
    window.fake.hold("manuscript.commit_edit", { answered: true }),
  );
  await typeAtStart(page, "我的");
  await expect.poll(() => versions(page)).toEqual([1, 2]);
  const from = await asked(page);
  // 通知比回执先到。
  await page.evaluate(() =>
    window.fake.event({
      kind: "data_changed",
      value: { book: "second" as never, area: "text", version: 2 as never },
    }),
  );
  await page.evaluate(() => window.fake.release("manuscript.commit_edit"));
  await expect(status(page)).toHaveText("已保存");
  await page.waitForTimeout(100);
  expect(await reads(page, from)).toEqual([]);
});

/** 看着一份数据，数它问过几次。 */
const follow = (page: Page, op: ReadOp) =>
  page.evaluate((op) => {
    window.fake.on(op.name, () => ({ items: [], undo: null }) as never);
    window.app.cache.watch(op as never, () => {});
  }, op);
const compare = (other: VersionSide): ReadOp => ({
  name: "versions.compare",
  params: {
    manuscript: "first-manuscript" as never,
    old: { at: "version", version: "one" as never },
    new: other,
    after: null,
  },
});

for (const [what, op, areas] of [
  ["和现在的稿件比", compare({ at: "now" }), ["text"]],
  ["两个存下的版本比", compare({ at: "version", version: "two" as never }), []],
  [
    "撤销历史",
    {
      name: "manuscript.history",
      params: { manuscript: "first-manuscript" as never },
    },
    ["text", "marks"],
  ],
] satisfies [string, ReadOp, Area[]][]) {
  test(`${what}：${areas.length ? "变了才重读" : "什么变了都不重读"}`, async ({
    page,
  }) => {
    await follow(page, op);
    const times = async () =>
      (await reads(page)).filter((name) => name === op.name).length;
    await expect.poll(times).toBe(1);
    let expected = 1;
    for (const area of ["text", "marks", "versions"] as const) {
      await page.evaluate((area) => window.fake.change(area, "first"), area);
      // 该重读的等到它重读；不该重读的给它一点时间，看它确实没读。
      if ((areas as Area[]).includes(area)) {
        expected += 1;
        await expect.poll(times, area).toBe(expected);
      } else await page.waitForTimeout(100);
      expect(await times(), area).toBe(expected);
    }
  });
}

test("版本号从来不变的，再用到时也要拿到新的", async ({ page }) => {
  const seen = await page.evaluate(async () => {
    const op = { name: "legacy.find", params: {} } as never;
    const seen: unknown[] = [];
    for (const unfinished of [null, "D:\\样例"]) {
      window.fake.on("legacy.find", () => ({ found: null, unfinished }));
      const stop = window.app.cache.watch<"legacy.find">(op, () => {});
      await new Promise((resolve) => setTimeout(resolve, 100));
      stop();
      window.app.cache.watch<"legacy.find">(op, ({ value }) =>
        seen.push(value?.unfinished),
      )();
    }
    return seen;
  });
  expect(seen).toEqual([null, "D:\\样例"]);
});

test("原件里的图不看了就不留，别的读过的还留着", async ({ page }) => {
  const manuscript = "first-manuscript" as never;
  const image: ReadOp = {
    name: "manuscript.image",
    params: { manuscript, original: "a" as never, part: "body", source: "1" },
  };
  const outline: ReadOp = {
    name: "manuscript.outline",
    params: { manuscript, after: null },
  };
  for (const [op, times] of [
    [image, 2],
    [outline, 1],
  ] satisfies [ReadOp, number][]) {
    await page.evaluate(async (op) => {
      window.fake.on(op.name, () => ({ items: [] }) as never);
      for (let nth = 0; nth < 2; nth += 1) {
        await new Promise<void>((resolve) => {
          const stop = window.app.cache.watch(op as never, ({ value }) => {
            if (value) setTimeout(() => (stop(), resolve()));
          });
        });
      }
    }, op);
    const asked = (await reads(page)).filter((name) => name === op.name);
    expect(asked.length, op.name).toBe(times);
  }
});

test("书库没读成，说清楚，点了再试", async ({ page }) => {
  await page.evaluate(() => {
    window.fake.on("library.books", () => {
      throw window.failure({
        code: "TIMED_OUT",
        reason: { kind: "nothing_written" } as never,
      });
    });
  });
  await button(page, "书库").click();
  await expect(button(page, "再试一次")).toBeVisible();
  await page.evaluate(() =>
    window.fake.on("library.books", () => ({
      items: [window.fake.books[1]!.summary],
      unreadable: [],
      next: null,
    })),
  );
  await button(page, "再试一次").click();
  await expect(button(page, "渡口")).toBeVisible();
  await expect(button(page, "再试一次")).toHaveCount(0);
});

test("出错的提示带着做得到的那一步", async ({ page }) => {
  await page.evaluate(() => {
    window.fake.picked = { token: "token" as never, path: "稿件.docx" };
    window.fake.on("import.open", () => {
      throw window.failure(
        { code: "NOT_FOUND", reason: { kind: "file" } },
        { next: "choose_another_file" },
      );
    });
  });
  await button(page, "书库").click();
  await button(page, "导入新书").click();
  await button(page, "选择文件").click();
  await expect(alert(page)).toBeVisible();
  await button(page, "换一个文件").click();
  await expect
    .poll(() =>
      page.evaluate(
        () => window.fake.calls.filter(({ mode }) => mode === "act").length,
      ),
    )
    .toBe(2);
});

test("还有字没存上就要关窗口，先问", async ({ page }) => {
  await page.evaluate(() => window.fake.hold("manuscript.commit_edit"));
  await first(page).click();
  await page.keyboard.type("还没存");
  await button(page, "设置").click();
  await page.evaluate(() => window.fake.askToClose());
  await expect(alert(page)).toContainText("窗口先没有关", { timeout: 10_000 });
  // 问的是哪本书，就回到哪本书。
  await expect(page.locator(".ai7-bar h1")).toHaveText("桂花巷");
  expect(await page.evaluate(() => window.fake.closeAnswers)).toEqual([false]);
});

test("断开以后、接上以前交的，假服务和真的壳一样当场退回，不记也不答", async ({
  page,
}) => {
  const before = await asked(page);
  const got = await page.evaluate(async () => {
    const { fake } = window;
    const before = fake.calls.length;
    const ask = async () => {
      const body = new TextEncoder().encode(
        JSON.stringify({
          type: "request",
          id: "00000000-0000-4000-8000-000000000001",
          timeout_ms: 1000,
          call: { mode: "read", known: null, op: { name: "system.status" } },
        }),
      );
      const frame = new Uint8Array(4 + body.length);
      new DataView(frame.buffer).setUint32(0, body.length);
      frame.set(body, 4);
      try {
        await fake.send(frame);
        return "收下了";
      } catch (caught) {
        const { error } = caught as {
          error: { code: string; reason: unknown; next: string };
        };
        return { code: error.code, reason: error.reason, next: error.next };
      }
    };
    fake.disconnect();
    const down = await ask();
    return { down, kept: fake.calls.length - before };
  });
  expect(got).toEqual({
    down: {
      code: "SERVICE_INTERRUPTED",
      reason: { kind: "nothing_written" },
      next: "reconnect",
    },
    kept: 0,
  });
  // 接上了就照常收。
  await expect.poll(() => asked(page)).toBeGreaterThan(before);
  await expect(status(page)).toHaveText("已保存");
});

test("接上以后那次状态没读成，隔一会儿自己再读，不用等下一次断开", async ({
  page,
}) => {
  const got = () =>
    page.evaluate(() => ({
      judged: window.app.operations.judged.value,
      link: window.app.link.value.state,
      asked: window.fake.calls.filter(({ op }) => op.name === "system.status")
        .length,
    }));
  const before = (await got()).asked;
  await page.evaluate(() => {
    const { fake } = window;
    let left = 2;
    fake.on("system.status", () => {
      if (left-- <= 0) {
        return {
          service_version: "0.0.0",
          library_format: 1,
          ...fake.data,
          operations: [],
        };
      }
      throw window.failure({
        code: "TIMED_OUT",
        reason: { kind: "nothing_written", limit_ms: 30000 },
      });
    });
    fake.disconnect();
  });
  await expect
    .poll(got)
    .toEqual({ judged: true, link: "ready", asked: before + 3 });
  // 说准了就不再问。
  await page.waitForTimeout(1500);
  expect((await got()).asked).toBe(before + 3);
});
