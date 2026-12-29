// 导出页：正式的整个界面，服务是假的。导出做得对不对由服务那边管，这里只管界面照协议说话。

import { expect, type Page, test } from "@playwright/test";
import type { ExportFailed } from "../../src/generated/ExportFailed";

declare global {
  interface Window {
    saves: string[];
    asked: unknown[];
    /** 之后几次导出照这样失败，用完了就成。 */
    fails: unknown[];
    number: number;
  }
}

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const calls = (page: Page, name: string) =>
  page.evaluate(
    (name) =>
      window.fake.calls.flatMap((call) =>
        call.op.name === name && "params" in call.op
          ? [call.op.params as Record<string, never>]
          : [],
      ),
    name,
  );
const look = (page: Page) => button(page, "看看会带出去什么").click();
const confirm = (page: Page) => button(page, "看过了，选存的地方").click();

/** 打开以前吩咐好假服务。每次重新装入都照做。 */
async function setUp(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.beforeOpen = (fake) => {
      window.saves = [];
      window.fails = [];
      window.number = 1;
      let tokens = 0;
      fake.pickSave = async (...args: unknown[]) => {
        window.saves.push(args[1] as string);
        tokens += 1;
        return { token: `token-${tokens}` as never, path: `D:/稿/${tokens}` };
      };
      fake.on("versions.list", () => ({
        items: [
          {
            id: "old-version" as never,
            kind: "milestone" as const,
            name: "送作者前",
            note: null,
            round: null,
            is_final: false,
            characters: 10,
            paragraphs: 1,
            created_at: 1_700_000_000,
          },
        ],
        unreadable: [],
        next: null,
      }));
      fake.on("export.preview", () => ({
        number: `n${window.number}`,
        suggestions: 3,
        comments: 2,
        notes: 0,
        edits: 5,
        unplaced: 1,
        items: [{ what: "tables" as const, how: "kept" as const, count: 2 }],
        left_out: [
          {
            mark: "m1" as never,
            paragraph: "first-p1" as never,
            kind: "suggestion" as const,
            quote: "带不出的原文",
            why: "no_place" as const,
          },
          {
            mark: "m2" as never,
            paragraph: "first-p2" as never,
            kind: "comment" as const,
            quote: "撞上的原文",
            why: "as_comment" as const,
          },
        ],
        lost: [{ author: "王老师", body: "这里再想想" }],
      }));
      fake.on("export.word", (params) => {
        const why = window.fails.shift();
        if (why) {
          throw window.failure({
            code: "EXPORT_FAILED",
            reason: why as never,
          });
        }
        return {
          export: params.export,
          number: params.seen,
          suggestions: 3,
          comments: 2,
          edits: 5,
        };
      });
    };
  });
}

async function open(page: Page): Promise<void> {
  await page.goto("/tests/support/app.html");
  await expect(page.getByRole("status")).toHaveText("已保存");
  await button(page, "交付").click();
}

const fail = (page: Page, ...why: ExportFailed[]) =>
  page.evaluate((why) => void window.fails.push(...why), why);

const alert = (page: Page) => page.locator(".ai7-delivery [role=alert]");

test.beforeEach(async ({ page }) => {
  await setUp(page);
  await open(page);
});

test("先看预览，逐项列出带不出去的，确认了才选地方", async ({ page }) => {
  await look(page);
  const left = page.getByRole("list", { name: "没有照原样带出去的" });
  await expect(left.getByRole("listitem")).toHaveText([
    /修改建议“带不出的原文”.*不带/,
    /批注“撞上的原文”.*改成批注/,
  ]);
  await expect(
    page.getByRole("list", { name: "跟着没有了的批注" }),
  ).toContainText("王老师：这里再想想");
  await expect(page.getByText("表格（2 处）：原样带出去。")).toBeVisible();
  expect(await page.evaluate(() => window.saves)).toEqual([]);
  expect(await calls(page, "export.preview")).toEqual([
    {
      manuscript: "first-manuscript",
      version: null,
      options: {
        suggestions: true,
        comments: true,
        notes: false,
        show_edits: true,
      },
    },
  ]);

  await confirm(page);
  await expect(page.getByRole("region", { name: "导出好了" })).toContainText(
    "D:/稿/1",
  );
  expect(await page.evaluate(() => window.saves)).toEqual(["桂花巷.docx"]);
  const [sent] = await calls(page, "export.word");
  expect(sent).toMatchObject({ to: "token-1", seen: "n1", version: null });
  expect(sent!["utc_offset"]).toEqual(expect.any(Number));
  expect(
    await page.evaluate(() => sessionStorage.getItem("ai7.export")),
  ).toBeNull();
});

test("选旧版、带备注；改了选择，预览要重看", async ({ page }) => {
  await look(page);
  await page.getByLabel("导哪一版").selectOption("old-version");
  await expect(button(page, "看过了，选存的地方")).toHaveCount(0);
  await page.getByLabel("备注").check();
  await page.getByLabel("批注", { exact: true }).uncheck();
  await page.getByLabel("编辑已改的地方显示为修订").uncheck();
  await look(page);
  await confirm(page);
  await expect(page.getByRole("region", { name: "导出好了" })).toBeVisible();
  expect((await calls(page, "export.word"))[0]).toMatchObject({
    version: "old-version",
    options: {
      suggestions: true,
      comments: false,
      notes: true,
      show_edits: false,
    },
  });
  expect(await page.evaluate(() => window.saves)).toEqual([
    "桂花巷（送作者前）.docx",
  ]);
});

test("看过以后又变了：重新看一遍，再导沿用原来的号", async ({ page }) => {
  await look(page);
  await expect(button(page, "看过了，选存的地方")).toBeVisible();
  await fail(page, { kind: "changed" });
  await page.evaluate(() => (window.number = 2));
  await confirm(page);
  await expect(alert(page)).toContainText("重新看的");
  await confirm(page);
  await expect(page.getByRole("region", { name: "导出好了" })).toBeVisible();
  const [first, second] = await calls(page, "export.word");
  expect(second!["export"]).toBe(first!["export"]);
  expect([first!["seen"], second!["seen"]]).toEqual(["n1", "n2"]);
});

test("看过以后正文改了，不弹对话框，先重新看", async ({ page }) => {
  await look(page);
  await expect(button(page, "看过了，选存的地方")).toBeVisible();
  await button(page, "稿件").click();
  await page.locator(".ai7-editor:visible p").first().click();
  await page.keyboard.type("改");
  await expect(page.getByRole("status")).toHaveText("已保存");
  await button(page, "交付").click();
  await confirm(page);
  await expect(alert(page)).toContainText("重新看的");
  expect(await page.evaluate(() => window.saves)).toEqual([]);
  expect(await calls(page, "export.preview")).toHaveLength(2);
});

test("手头的字还没存好：不看也不导，说一声", async ({ page }) => {
  await look(page);
  await expect(button(page, "看过了，选存的地方")).toBeVisible();
  await button(page, "稿件").click();
  await page.evaluate(() => window.fake.hold("manuscript.commit_edit"));
  await page.locator(".ai7-editor:visible p").first().click();
  await page.keyboard.type("新打的字");
  await button(page, "交付").click();
  await confirm(page);
  // 页面先等手头的字存好，等不到才说。
  const late = { timeout: 10_000 };
  await expect(alert(page)).toContainText("还有字没有存好", late);
  expect(await calls(page, "export.word")).toEqual([]);
  expect(await page.evaluate(() => window.saves)).toEqual([]);

  await look(page);
  await expect(alert(page)).toContainText("还有字没有存好", late);
  await expect(button(page, "看过了，选存的地方")).toHaveCount(0);
  expect(await calls(page, "export.preview")).toHaveLength(1);
});

test("重试用同一个号；原地再试用原来的令牌，换地方另选", async ({ page }) => {
  await look(page);
  await fail(page, { kind: "file_in_use" }, { kind: "cannot_write" });
  await confirm(page);
  await expect(alert(page)).toContainText("先关掉那个文件");
  await button(page, "再试一次").click();
  await expect(alert(page)).toContainText("换个地方存");
  await button(page, "换个地方存").click();
  await expect(page.getByRole("region", { name: "导出好了" })).toBeVisible();
  const sent = await calls(page, "export.word");
  expect(sent.map((one) => one["to"])).toEqual([
    "token-1",
    "token-1",
    "token-2",
  ]);
  expect(new Set(sent.map((one) => one["export"])).size).toBe(1);
});

test("令牌用不了了：请重选同一处，号不变", async ({ page }) => {
  await look(page);
  await page.evaluate(() => {
    let once = true;
    window.fake.on("export.word", (params) => {
      if (once) {
        once = false;
        throw window.failure({ code: "NOT_FOUND", reason: { kind: "file" } });
      }
      return {
        export: params.export,
        number: params.seen,
        suggestions: 0,
        comments: 0,
        edits: 0,
      };
    });
  });
  await confirm(page);
  await expect(alert(page)).toContainText("重新选一次同一处");
  await button(page, "重新选存的位置").click();
  await expect(page.getByRole("region", { name: "导出好了" })).toBeVisible();
  const [first, second] = await calls(page, "export.word");
  expect(second!["export"]).toBe(first!["export"]);
  expect(second!["to"]).toBe("token-2");
});

test("导到一半断开：说不准写成没有，刷新也认得同一个号", async ({ page }) => {
  await look(page);
  await page.evaluate(() => window.fake.hold("export.word"));
  await confirm(page);
  await expect(page.getByText("正在导出…")).toBeVisible();
  await page.evaluate(() => window.fake.disconnect());
  await expect(alert(page)).toContainText("还不知道这次写成没有");
  const kept = await page.evaluate(() => sessionStorage.getItem("ai7.export"));
  expect(kept).toContain((await calls(page, "export.word"))[0]!["export"]);
});

test("预览途中断开，只说没有看完", async ({ page }) => {
  await page.evaluate(() => window.fake.hold("export.preview"));
  await look(page);
  await expect.poll(() => calls(page, "export.preview")).toHaveLength(1);
  await page.evaluate(() => window.fake.disconnect());
  await expect(alert(page)).toHaveText("这次没有看完，再看一次。");
});

test("空间不够：现在剩多少不知道的，不说 0 也不说 null", async ({ page }) => {
  await look(page);
  await fail(
    page,
    { kind: "disk_full", free_mb: null, needed_mb: 40 },
    { kind: "disk_full", free_mb: 7, needed_mb: 40 },
  );
  await confirm(page);
  await expect(alert(page)).toContainText("大约需要 40 MB。");
  await expect(alert(page)).not.toContainText(/null|剩/);
  await button(page, "再试一次").click();
  await expect(alert(page)).toContainText("现在只剩 7 MB");
});

test("旧读法读进来的原件：说明白和下一步，不给重试", async ({ page }) => {
  await page.evaluate(() =>
    window.fake.on("export.preview", () => {
      throw window.failure({
        code: "EXPORT_FAILED",
        reason: { kind: "old_reading" },
      });
    }),
  );
  await look(page);
  await expect(alert(page)).toContainText("以前的版本导进来的");
  await expect(alert(page)).toContainText("复制");
  // 还有一条路，和它的代价。
  await expect(alert(page)).toContainText("把作者的原文件重新导进来，再导出");
  await expect(alert(page)).toContainText("改过的字和批注不会跟着过去");
  await expect(button(page, "再试一次")).toHaveCount(0);
});

// 第 201 段开头的那几句。
const WORDS = "“明天还来吗？”她站在门口问。";

test("有一处写不回：说出是哪一段，点一下过去", async ({ page }) => {
  // 上次停在交付页，稿件页这次还没有摆出来过。
  await page.reload();
  await expect(button(page, "看看会带出去什么")).toBeVisible();
  await look(page);
  await fail(page, {
    kind: "table",
    paragraph: "first-p200" as never,
    mark: null,
  });
  await confirm(page);
  await expect(page.getByText(`是这一段：“${WORDS}`)).toBeVisible();
  await button(page, "去这一段").click();
  const line = page.locator(".ai7-editor:visible p").nth(200);
  await expect(line).toBeInViewport();
  expect((await line.boundingBox())!.y).toBeLessThan(200);
});

test("段落号空着的，按标记号翻到它在哪一段", async ({ page }) => {
  await page.evaluate(() =>
    window.fake.on("marks.page", ({ which, after }) => ({
      items:
        which.by !== "matching"
          ? []
          : [
              {
                id: after ? "wanted" : "other",
                position: { paragraph: after ? "first-p150" : "first-p1" },
              } as never,
            ],
      unreadable: [],
      next: which.by !== "matching" || after ? null : ("2" as never),
    })),
  );
  await look(page);
  await fail(page, {
    kind: "mark_character",
    paragraph: null,
    mark: "wanted" as never,
  });
  await confirm(page);
  await button(page, "去这一段").click();
  await expect(page.locator(".ai7-editor:visible p").nth(150)).toBeInViewport();
  const asked = (await calls(page, "marks.page")).map((one) => one["which"]);
  expect(asked).toContainEqual({
    by: "matching",
    filter: { states: [], kinds: [], origins: [] },
  });
});

/** 让假服务像真的一样，把导出记成一个长操作。 */
const operation = (page: Page, state: "running" | "ended") =>
  page.evaluate((state) => {
    const [sent] = window.fake.calls.flatMap((call) =>
      call.op.name === "export.word" ? [call.op.params] : [],
    );
    window.fake.operation(
      "export-1",
      {
        kind: { name: "export.word" },
        status:
          state === "running"
            ? { state }
            : { state, end: { result: "succeeded" } },
      },
      state === "running"
        ? null
        : {
            name: "export.word",
            value: {
              export: sent!.export,
              number: "n1",
              suggestions: 3,
              comments: 2,
              edits: 5,
            },
          },
    );
  }, state);

test("离开这一页照做，角上说；回来接得上", async ({ page }) => {
  await look(page);
  await page.evaluate(() => window.fake.hold("export.word"));
  await confirm(page);
  await expect.poll(() => calls(page, "export.word")).toHaveLength(1);
  await operation(page, "running");
  await button(page, "书库").click();
  await expect(page.getByRole("region", { name: "正在导出" })).toBeVisible();
  await operation(page, "ended");
  await page.evaluate(() => window.fake.release("export.word"));
  await expect(page.getByRole("region", { name: "刚才的结果" })).toContainText(
    "导出的文件已经写好。",
  );
  await button(page, "桂花巷").click();
  await expect(page.getByRole("region", { name: "导出好了" })).toBeVisible();
});

test("以前导过的，这一次在别处做完，角上只说一遍", async ({ page }) => {
  for (const [nth, away] of [false, true].entries()) {
    await look(page);
    await page.evaluate(() => window.fake.hold("export.word"));
    await confirm(page);
    await expect.poll(() => calls(page, "export.word")).toHaveLength(nth + 1);
    const id = `export-${nth}`;
    await page.evaluate(
      (id) =>
        window.fake.operation(id, {
          kind: { name: "export.word" },
          status: { state: "ended", end: { result: "succeeded" } },
        }),
      id,
    );
    if (away) await button(page, "书库").click();
    await page.evaluate(() => window.fake.release("export.word"));
    if (!away) {
      await expect(
        page.getByRole("region", { name: "导出好了" }),
      ).toBeVisible();
    }
  }
  await expect(page.getByRole("region", { name: "刚才的结果" })).toHaveCount(1);
});

test("人不在这一页时没成，弹出来说，点了回来看", async ({ page }) => {
  await look(page);
  await fail(page, { kind: "cannot_write" });
  await page.evaluate(() => window.fake.hold("export.word"));
  await confirm(page);
  await button(page, "设置").click();
  await page.evaluate(() => window.fake.release("export.word"));
  await expect(page.locator(".ai7-notice")).toContainText("没有导出成功");
  await button(page, "去看看").click();
  await expect(alert(page)).toContainText("这个地方存不了文件");
});

const notice = (page: Page) => page.locator(".ai7-notice");

test("离开以后答“又变了”：没有导出，弹出来说", async ({ page }) => {
  await look(page);
  await fail(page, { kind: "changed" });
  await page.evaluate(() => window.fake.hold("export.word"));
  await confirm(page);
  await button(page, "书库").click();
  await page.evaluate(() => window.fake.release("export.word"));
  await expect(notice(page)).toContainText("又变了，没有导出");
  await button(page, "去看看").click();
  await expect(alert(page)).toContainText("重新看的");
  await expect(notice(page)).toBeHidden();
});

test("离开以后这本书的页面收掉了，又变了照样说，点了打得开", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const first = window.beforeOpen!;
    window.beforeOpen = (fake) => {
      first(fake);
      for (const [nth, title] of ["山那边", "河这边"].entries()) {
        const { summary, paragraphs } = fake.books[1]!;
        fake.books.push({
          paragraphs,
          summary: {
            ...summary,
            id: `more-${nth}` as never,
            info: { ...summary.info, title },
          },
        });
      }
    };
  });
  await page.reload();
  await look(page);
  await fail(page, { kind: "changed" });
  await page.evaluate(() => window.fake.hold("export.word"));
  await confirm(page);
  await expect.poll(() => calls(page, "export.word")).toHaveLength(1);
  for (const title of ["渡口", "山那边", "河这边"]) {
    await button(page, "书库").click();
    await button(page, title).click();
  }
  await page.evaluate(() => window.fake.release("export.word"));
  await expect(notice(page)).toContainText("《桂花巷》看过以后又变了");
  await button(page, "去看看").click();
  await expect(
    button(page, "看看会带出去什么").locator("visible=true"),
  ).toBeEnabled();
});

/** 断开以后又接上了：新的服务进程已经问过状态。 */
async function reconnected(page: Page): Promise<void> {
  const asked = () =>
    page.evaluate(
      () =>
        window.fake.calls.filter(({ op }) => op.name === "system.status")
          .length,
    );
  const before = await asked();
  await page.evaluate(() => window.fake.disconnect());
  await expect.poll(asked).toBeGreaterThan(before);
}

test("离开以后断开：接上了还说着写成没有说不准", async ({ page }) => {
  await look(page);
  await page.evaluate(() => window.fake.hold("export.word"));
  await confirm(page);
  await expect.poll(() => calls(page, "export.word")).toHaveLength(1);
  await button(page, "书库").click();
  await reconnected(page);
  await expect(notice(page)).toContainText("写成没有，现在还不知道");
  await expect(notice(page)).not.toContainText("没有导出成功");
  // 又断一次，这句话还在。
  await reconnected(page);
  await expect(notice(page)).toContainText("写成没有，现在还不知道");
  await button(page, "去看看").click();
  await expect(alert(page)).toContainText("还不知道这次写成没有");
  await expect(notice(page)).toBeHidden();
});

test("说过“知道了”的，重新接上不再摆出来", async ({ page }) => {
  await look(page);
  await page.evaluate(() => window.fake.hold("export.word"));
  await confirm(page);
  await expect.poll(() => calls(page, "export.word")).toHaveLength(1);
  await button(page, "书库").click();
  await reconnected(page);
  await button(page, "知道了").click();
  await reconnected(page);
  await expect(notice(page)).toBeHidden();
});

test("刷新以后接着认，离开时断开：一样说一声", async ({ page }) => {
  await page.addInitScript(() => {
    const first = window.beforeOpen!;
    window.beforeOpen = (fake) => {
      first(fake);
      if (!sessionStorage.getItem("ai7.export")) return;
      fake.operation("export-1", {
        kind: { name: "export.word" },
        status: { state: "running" },
      });
    };
  });
  await look(page);
  await page.evaluate(() => window.fake.hold("export.word"));
  await confirm(page);
  await expect(page.getByText("正在导出…")).toBeVisible();
  await page.reload();
  await expect(page.getByText("正在导出…可以")).toBeVisible();
  await button(page, "书库").click();
  await reconnected(page);
  await expect(notice(page)).toContainText("写成没有，现在还不知道");
});

test("同时只做一个导出", async ({ page }) => {
  await look(page);
  await page.evaluate(() => window.fake.hold("export.word"));
  await confirm(page);
  await button(page, "书库").click();
  await button(page, "渡口").click();
  await button(page, "交付").click();
  await expect(page.getByText("《桂花巷》正在导出")).toBeVisible();
  await button(page, "看看会带出去什么").locator("visible=true").click();
  await expect(
    button(page, "看过了，选存的地方").locator("visible=true"),
  ).toBeDisabled();
  await page.evaluate(() => window.fake.release("export.word"));
  await expect(
    button(page, "看过了，选存的地方").locator("visible=true"),
  ).toBeEnabled();
});

for (const after of ["running", "succeeded", "gone"] as const) {
  test(`刷新以后认得出那一次导出：${after}`, async ({ page }) => {
    await look(page);
    await page.evaluate(() => window.fake.hold("export.word"));
    await confirm(page);
    await expect(page.getByText("正在导出…")).toBeVisible();
    const id = (await calls(page, "export.word"))[0]![
      "export"
    ] as unknown as string;
    // 刷新以后，新的假服务照吩咐在状态里摆出那一次。
    await page.addInitScript(
      ({ id, after }) => {
        const first = window.beforeOpen!;
        window.beforeOpen = (fake) => {
          first(fake);
          if (after === "gone") return;
          fake.operation(
            "export-1",
            {
              kind: { name: "export.word" },
              status:
                after === "running"
                  ? { state: "running" }
                  : { state: "ended", end: { result: "succeeded" } },
            },
            after === "running"
              ? null
              : {
                  name: "export.word",
                  value: {
                    export: id as never,
                    number: "n1",
                    suggestions: 3,
                    comments: 2,
                    edits: 5,
                  },
                },
          );
        };
      },
      { id, after },
    );
    await page.reload();
    const done = page.getByRole("region", { name: "导出好了" });
    if (after === "succeeded") {
      await expect(done).toBeVisible();
      return;
    }
    if (after === "running") {
      await expect(page.getByText("正在导出…可以")).toBeVisible();
      await expect(button(page, "看看会带出去什么")).toBeDisabled();
      await page.evaluate((id) => {
        window.fake.operation(
          "export-1",
          { status: { state: "ended", end: { result: "succeeded" } } },
          {
            name: "export.word",
            value: {
              export: id as never,
              number: "n1",
              suggestions: 3,
              comments: 2,
              edits: 5,
            },
          },
        );
      }, id);
      await expect(done).toBeVisible();
      return;
    }
    await expect(alert(page)).toContainText("说不准");
    await look(page);
    await confirm(page);
    await expect(done).toBeVisible();
    expect((await calls(page, "export.word"))[0]!["export"]).toBe(id);
  });
}

test("连点两下只导一次", async ({ page }) => {
  await look(page);
  await page.evaluate(() => window.fake.hold("export.word"));
  await button(page, "看过了，选存的地方").dblclick();
  await expect(page.getByText("正在导出…")).toBeVisible();
  await page.evaluate(() => window.fake.release("export.word"));
  await expect(page.getByRole("region", { name: "导出好了" })).toBeVisible();
  expect(await calls(page, "export.word")).toHaveLength(1);
});

test("离开以后因为字没存好没导：弹出来说", async ({ page }) => {
  await look(page);
  await button(page, "稿件").click();
  await page.evaluate(() => window.fake.hold("manuscript.commit_edit"));
  await page.locator(".ai7-editor:visible p").first().click();
  await page.keyboard.type("新打的字");
  await button(page, "交付").click();
  await confirm(page);
  await button(page, "书库").click();
  await expect(notice(page)).toContainText("还有字没有存好，没有导出", {
    timeout: 10_000,
  });
  expect(await calls(page, "export.word")).toEqual([]);
});

/** 多摆两本书，一本一本打开过去，头一本的页面就收掉了。 */
async function openOthers(page: Page): Promise<void> {
  for (const title of ["渡口", "山那边", "河这边"]) {
    await button(page, "书库").click();
    await button(page, title).click();
  }
}

const moreBooks = async (page: Page) => {
  await page.addInitScript(() => {
    const first = window.beforeOpen!;
    window.beforeOpen = (fake) => {
      first(fake);
      for (const [nth, title] of ["山那边", "河这边"].entries()) {
        const { summary, paragraphs } = fake.books[1]!;
        fake.books.push({
          paragraphs,
          summary: {
            ...summary,
            id: `more-${nth}` as never,
            info: { ...summary.info, title },
          },
        });
      }
    };
  });
  await page.reload();
};

test("导到一半稿件页收掉了：照样说得出哪一段，点得过去", async ({ page }) => {
  await moreBooks(page);
  await look(page);
  await fail(page, {
    kind: "table",
    paragraph: "first-p200" as never,
    mark: null,
  });
  await page.evaluate(() => window.fake.hold("export.word"));
  await confirm(page);
  await expect.poll(() => calls(page, "export.word")).toHaveLength(1);
  await openOthers(page);
  expect(
    await page.evaluate(() => !!window.app.session("first" as never)),
  ).toBe(false);
  await page.evaluate(() => window.fake.release("export.word"));
  await button(page, "去看看").click();
  await expect(page.getByText(`是这一段：“${WORDS}`)).toBeVisible();
  // 稿件还没装好就点。
  await page.evaluate(() => window.fake.hold("manuscript.paragraphs"));
  await button(page, "去这一段").click();
  await page.waitForTimeout(200);
  await page.evaluate(() => window.fake.release("manuscript.paragraphs"));
  await expect(page.locator(".ai7-editor:visible p").nth(200)).toBeInViewport();
});

test("那一段的字没读到：不说认不出，还能过去", async ({ page }) => {
  await moreBooks(page);
  await look(page);
  await fail(page, {
    kind: "table",
    paragraph: "first-p200" as never,
    mark: null,
  });
  await page.evaluate(() => window.fake.hold("export.word"));
  await confirm(page);
  await expect.poll(() => calls(page, "export.word")).toHaveLength(1);
  await openOthers(page);
  await page.evaluate(() => {
    window.fake.on("manuscript.paragraphs", () => {
      throw window.failure({
        code: "TIMED_OUT",
        reason: { kind: "nothing_written" } as never,
      });
    });
    window.fake.release("export.word");
  });
  await button(page, "去看看").click();
  await expect(page.getByText("这次没能读出那一段开头的字")).toBeVisible();
  await expect(page.getByText("认不出是哪一段")).toHaveCount(0);
  await expect(button(page, "去这一段")).toBeVisible();
});

test("弹出来的话和别的话拼在一起，两个按钮照样收得掉", async ({ page }) => {
  await look(page);
  await fail(page, { kind: "cannot_write" });
  await page.evaluate(() => window.fake.hold("export.word"));
  await confirm(page);
  await button(page, "设置").click();
  await page.evaluate(() => window.fake.release("export.word"));
  await expect(notice(page)).toContainText("没有导出成功");
  const join = () =>
    page.evaluate(() => {
      const now = window.app.notice.value!;
      window.app.notice.set({ ...now, text: `前面一句。${now.text}` });
    });
  await join();
  await button(page, "知道了").click();
  await expect(notice(page)).toBeHidden();

  await button(page, "书库").click();
  await button(page, "桂花巷").click();
  await button(page, "交付").click();
  await fail(page, { kind: "cannot_write" });
  await page.evaluate(() => window.fake.hold("export.word"));
  await button(page, "换个地方存").click();
  await button(page, "设置").click();
  await page.evaluate(() => window.fake.release("export.word"));
  await expect(notice(page)).toContainText("没有导出成功");
  await join();
  await button(page, "去看看").click();
  await expect(notice(page)).toBeHidden();
});

test("重新接上以后版本号还没有，不误说又变了", async ({ page }) => {
  await look(page);
  await expect(button(page, "看过了，选存的地方")).toBeVisible();
  await page.evaluate(() => {
    // 稿件这一页重装中：手里还没有版本号。
    const session = window.app.session("first" as never)!;
    Object.defineProperty(session, "version", { get: () => undefined });
  });
  await confirm(page);
  await expect(page.getByRole("region", { name: "导出好了" })).toBeVisible();
  await expect(alert(page)).toHaveCount(0);
  expect(await calls(page, "export.preview")).toHaveLength(1);
});

/** 预览里的 `lost` 换成这几样。 */
const losing = (page: Page, lost: { author: string; body: string }[]) =>
  page.evaluate((lost) => {
    const preview = window.fake.on.bind(window.fake, "export.preview");
    preview(
      () =>
        ({
          number: "n1",
          suggestions: 3,
          comments: 2,
          notes: 0,
          edits: 5,
          unplaced: 0,
          items: [],
          left_out: [],
          lost,
        }) as never,
    );
  }, lost);
const WARNINGS = [
  { author: "", body: "接受修订以后，原来藏着的“甲”会露出来。" },
  { author: "", body: "换上的“乙”写成了隐藏的字。" },
  { author: "", body: "没有字的脚注没有了。" },
];

test("导出以前的提醒另起一栏，不当成作者的批注；两样各数各的", async ({
  page,
}) => {
  const comments = page.getByRole("list", { name: "跟着没有了的批注" });
  const warnings = page.getByRole("list", { name: "请看一眼" });
  await losing(page, [
    WARNINGS[0]!,
    { author: "王老师", body: "这里再想想" },
    ...WARNINGS.slice(1),
  ]);
  await look(page);
  await expect(
    page.getByRole("heading", { name: "作者原来的批注，跟着没有了（1 条）" }),
  ).toBeVisible();
  await expect(comments.getByRole("listitem")).toHaveText([
    "王老师：这里再想想",
  ]);
  await expect(
    page.getByRole("heading", { name: "还有几处请看一眼（3 处）" }),
  ).toBeVisible();
  await expect(warnings.getByRole("listitem")).toHaveText(
    WARNINGS.map(({ body }) => body),
  );
});

test("只有提醒，没有批注：不摆批注那一栏", async ({ page }) => {
  await losing(page, WARNINGS.slice(0, 1));
  await look(page);
  await expect(page.getByText("还有几处请看一眼（1 处）")).toBeVisible();
  await expect(page.getByText("作者原来的批注，跟着没有了")).toHaveCount(0);
});
