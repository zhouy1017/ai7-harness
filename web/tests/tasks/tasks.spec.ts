// 任务页：正式的整个界面，服务是假的。任务走得对不对由服务那边管，这里管界面照协议说话、不替编辑做主。

import { expect, type Page, test } from "@playwright/test";
import type { Call } from "../../src/generated/Call";
import type { TaskSummary } from "../../src/generated/TaskSummary";

declare global {
  interface Window {
    /** 假服务手里的任务，新动过的在前。 */
    tasks: TaskSummary[];
    developer: boolean;
    refuse: unknown;
  }
}

const card = (page: Page, title: string) =>
  page.getByRole("article", { name: new RegExp(`^${title}`) });
const group = (page: Page, name: string) =>
  page.getByRole("region", { name: new RegExp(`^${name}`) });
const titles = (page: Page, name: string) =>
  group(page, name).getByRole("heading", { level: 4 });
const dialog = (page: Page) => page.getByRole("dialog");

const calls = <Name extends Call["op"]["name"]>(page: Page, name: Name) =>
  page.evaluate(
    (name) =>
      window.fake.calls.flatMap((call) =>
        call.op.name === name
          ? [
              {
                params: (call.op as { params?: any }).params,
                write: (call as { write_id?: string }).write_id,
              },
            ]
          : [],
      ),
    name,
  );

/** 打开以前吩咐好假服务。任务照样例应答拼，名字改成认得出的。 */
async function setUp(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.beforeOpen = (fake) => {
      const base = fake.reply("tasks.page", "needs_editor").items[0]!;
      const make = (
        id: string,
        title: string,
        more: Partial<TaskSummary>,
      ): TaskSummary => ({
        ...base,
        task: id as never,
        book: "first" as never,
        manuscript: "first-manuscript" as never,
        book_title: "桂花巷",
        title,
        why: null,
        gaps: 0,
        actions: [],
        changed_at: 1_766_620_860,
        ...more,
      });
      const plan = {
        plan: "plan-1" as never,
        state: "scheduled" as const,
        why: null,
        window: "session" as const,
        resets_at: 4_000_000_000,
        continue_at: 4_000_000_060,
        rescheduled: 0,
      };
      window.tasks = [
        make("gaps", "审到一半的审阅", {
          state: "done_with_gaps",
          why: { kind: "bad_answer" },
          gaps: 2,
          actions: ["fill_gaps", "see_result"],
        }),
        make("quota", "等额度的审阅", {
          why: { kind: "refused", refusal: "window_exhausted" },
          plan,
          actions: ["continue_now", "cancel_plan", "switch_route", "cancel"],
        }),
        make("unknown", "不知道结果的审阅", {
          why: { kind: "result_unknown" },
          unknown: 2,
          actions: ["resend", "cancel"],
        }),
        make("running", "在做的审阅", {
          state: "running",
          group: "running",
          actions: ["cancel"],
          now: { work: "close_check", chapter: null, number: 4 },
        }),
        make("done", "做完的报告", {
          kind: "report",
          state: "done",
          group: "finished",
          steps: { done: 40, total: 40 },
          actions: ["see_result"],
        }),
      ];
      fake.on("tasks.page", ({ group, after }) => ({
        items: after ? [] : window.tasks.filter((one) => one.group === group),
        unreadable: [],
        next: null,
      }));
      fake.on("tasks.counts", () => ({
        running: 1,
        needs_editor: 3,
        waiting_for_quota: 1,
        finished: 1,
      }));
      fake.on("tasks.one", ({ task }) => ({
        ...fake.reply("tasks.one", "running"),
        summary: window.tasks.find((one) => one.task === task)!,
        said: ["年份请逐个核一下"],
      }));
      fake.on("tasks.usage", () =>
        fake.reply("tasks.usage", "some_not_reported"),
      );
      fake.on("tasks.sends", () => {
        const all = fake.reply("tasks.preview", "sent_before_and_unknown");
        const first = all.unknown[0]!;
        return {
          items: [first, { ...first, attempt: "second-send" as never }],
          unreadable: [],
          next: null,
        };
      });
      fake.on("tasks.preview", () => ({
        ...fake.reply("tasks.preview", "first_review"),
        review: {
          first: false,
          updated: 0,
          reread: 0,
          kept: 0,
          gaps: 2,
          major: false,
          standard: null,
        },
      }));
      fake.on("tasks.start", () => {
        if (window.refuse) throw window.refuse;
      });
      fake.on("tasks.change", ({ task, change }) => {
        const one = window.tasks.find((each) => each.task === task)!;
        let { plan, actions } = one;
        if (change.kind === "cancel_plan") {
          plan = { ...plan!, state: "cancelled" };
          actions = ["continue_now", "restore_plan", "switch_route", "cancel"];
        }
        if (change.kind === "restore_plan") {
          plan = { ...plan!, state: "scheduled" };
          actions = ["continue_now", "cancel_plan", "switch_route", "cancel"];
        }
        // 新动过的排到最前。
        window.tasks = [
          { ...one, plan, actions, changed_at: one.changed_at + 1 },
          ...window.tasks.filter((each) => each !== one),
        ];
      });
      fake.touches("tasks.change", () => [["tasks", null]]);
      fake.on("settings.read", () =>
        fake.reply("settings.read", "three_tiers"),
      );
      fake.on("settings.providers", () =>
        fake.reply("settings.providers", "every_kind"),
      );
      // 只有头一个账号配好了。
      fake.on("credential.status", ({ account }) =>
        account.endsWith("008")
          ? { state: "configured" as const }
          : { state: "not_configured" as const },
      );
      fake.on("library.books", () => ({
        items: fake.books.map(({ summary }) => summary),
        unreadable: [],
        next: null,
      }));
      fake.on("library.book", ({ book }) => ({
        summary: fake.books.find(({ summary }) => summary.id === book)!.summary,
        people: [],
        credits: null,
        created_at: 0,
      }));
    };
  });
}

async function open(page: Page): Promise<void> {
  await page.goto("/tests/support/app.html");
  await expect(page.locator(".ai7-bar [role=status]")).toHaveText("已保存");
  await page.evaluate(() => window.app.go({ page: "tasks" }));
  await expect(card(page, "等额度的审阅")).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await setUp(page);
  await open(page);
});

test("三组和顶上的数；等额度的写着时刻，能马上接着做、能取消", async ({
  page,
}) => {
  await expect(page.getByText("1 个任务在等额度重置")).toBeVisible();
  await expect(titles(page, "需要我处理")).toHaveCount(3);
  await expect(titles(page, "进行中")).toHaveText([/在做的审阅/]);
  await expect(titles(page, "已完成")).toHaveText([/做完的报告/]);
  const quota = card(page, "等额度的审阅");
  await expect(quota).toContainText(/\d+:\d\d.*自动继续/);
  await expect(quota.getByRole("button")).toContainText([
    "现在就继续",
    "不自动继续",
    "改用别的模型",
    "取消任务",
  ]);
  await expect(card(page, "在做的审阅")).toContainText("细读检查 · 第 4 章");
  await expect(card(page, "审到一半的审阅")).toContainText("有 2 处没查到");
  // 普通模式里不出现协议里的词。
  await expect(page.locator(".ai7-tasks")).not.toContainText(
    /window_exhausted|close_check|attempt|token|plan-1|sample-medium-id/,
  );
});

test("取消自动继续以后，原来的位置能恢复", async ({ page }) => {
  const before = await titles(page, "需要我处理").allInnerTexts();
  const quota = card(page, "等额度的审阅");
  await quota.getByRole("button", { name: "不自动继续" }).click();
  await expect(quota).toContainText("不会自动继续");
  expect(await titles(page, "需要我处理").allInnerTexts()).toEqual(before);
  await quota.getByRole("button", { name: "恢复自动继续" }).click();
  await expect(quota).toContainText("自动继续。");
  expect(await titles(page, "需要我处理").allInnerTexts()).toEqual(before);
  expect(
    (await calls(page, "tasks.change")).map(({ params }) => params),
  ).toEqual(
    ["cancel_plan", "restore_plan"].map((kind) => ({
      manuscript: "first-manuscript",
      task: "quota",
      change: { kind, plan: "plan-1" },
    })),
  );
});

test("现在就继续：回话没收到，不说办成了也不自己再发；查结果用同一个号", async ({
  page,
}) => {
  await page.evaluate(() => window.fake.hold("tasks.change"));
  const quota = card(page, "等额度的审阅");
  await quota.getByRole("button", { name: "现在就继续" }).click();
  await expect(
    quota.getByRole("button", { name: "现在就继续" }),
  ).toBeDisabled();
  await page.evaluate(() => {
    window.fake.disconnect();
    window.fake.release("tasks.change");
  });
  const notice = page.getByRole("alert");
  await expect(notice).toContainText("还不知道");
  await page.waitForTimeout(300);
  expect(await calls(page, "tasks.change")).toHaveLength(1);
  await notice.getByRole("button", { name: "查一下结果" }).click();
  await expect.poll(() => calls(page, "tasks.change")).toHaveLength(2);
  const [first, second] = await calls(page, "tasks.change");
  expect(second).toEqual(first);
});

test("说不准的那一步之后又点了别的，旧的“查一下结果”就收走", async ({
  page,
}) => {
  await page.evaluate(() => window.fake.hold("tasks.change"));
  const quota = card(page, "等额度的审阅");
  await quota.getByRole("button", { name: "不自动继续" }).click();
  await page.evaluate(() => {
    window.fake.disconnect();
    window.fake.release("tasks.change");
  });
  const check = page
    .getByRole("alert")
    .getByRole("button", { name: "查一下结果" });
  await expect(check).toBeVisible();
  await quota.getByRole("button", { name: "现在就继续" }).click();
  await expect.poll(() => calls(page, "tasks.change")).toHaveLength(2);
  await expect(check).toHaveCount(0);
});

test("结果不明的，看过说明才重发，只发说明里列出的", async ({ page }) => {
  await card(page, "不知道结果的审阅")
    .getByRole("button", { name: "看说明，再决定重发" })
    .click();
  await expect(dialog(page)).toContainText("可能会多算一次钱");
  await expect(dialog(page).getByRole("listitem")).toHaveCount(2);
  expect(await calls(page, "tasks.change")).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  expect(await calls(page, "tasks.change")).toEqual([]);
  await card(page, "不知道结果的审阅")
    .getByRole("button", { name: "看说明，再决定重发" })
    .click();
  await dialog(page)
    .getByRole("button", { name: "看过了，重发这 2 次" })
    .click();
  await expect.poll(() => calls(page, "tasks.change")).toHaveLength(1);
  const [sent] = await calls(page, "tasks.change");
  expect(sent!.params.change).toEqual({
    kind: "resend",
    attempts: ["00000000-0000-4000-8000-000000006028", "second-send"],
  });
});

test("取消任务先说后果", async ({ page }) => {
  const cancel = card(page, "在做的审阅").getByRole("button", {
    name: "取消任务",
  });
  await cancel.click();
  await expect(dialog(page)).toContainText("可能照样计费");
  await dialog(page).getByRole("button", { name: "先不取消" }).click();
  expect(await calls(page, "tasks.change")).toEqual([]);
  await cancel.click();
  await dialog(page).getByRole("button", { name: "取消任务" }).click();
  await expect.poll(() => calls(page, "tasks.change")).toHaveLength(1);
});

test("改用别的模型：只列配好的；每一档都换成选的那个", async ({ page }) => {
  await card(page, "等额度的审阅")
    .getByRole("button", { name: "改用别的模型" })
    .click();
  const box = dialog(page);
  await expect(box).toContainText("等额度的审阅");
  await expect(box).toContainText("《桂花巷》");
  const choices = box.getByRole("radio");
  await expect(choices.first()).toBeVisible();
  // 没配好的账号不列，收起来的旧模型也不列。
  await expect(box).not.toContainText("自己的订阅");
  await expect(box).not.toContainText("社里的中转");
  await expect(box).not.toContainText("sample-old");
  await expect(box.getByRole("button", { name: "改用它" })).toBeDisabled();
  await box.getByRole("radio", { name: /sample-other/ }).check();
  await box.getByRole("button", { name: "改用它" }).click();
  await expect.poll(() => calls(page, "tasks.change")).toHaveLength(1);
  const [sent] = await calls(page, "tasks.change");
  const { routes } = sent!.params.change;
  expect(routes.map((one: any) => [one.tier, one.route.model])).toEqual([
    ["low", "sample-other"],
    ["medium", "sample-other"],
    ["high", "sample-other"],
  ]);
});

test("补查：确认框只有任务、范围、模型，两下开始", async ({ page }) => {
  await card(page, "审到一半的审阅")
    .getByRole("button", { name: "补查没查到的" })
    .click();
  const box = dialog(page);
  await expect(box).toContainText("《桂花巷》");
  await expect(box).toContainText("没查到的 2 处");
  await expect(box.getByRole("combobox")).toHaveCount(1);
  await expect(box).not.toContainText(/上限|预计|用量/);
  await box.getByRole("button", { name: "开始补查" }).click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  const [{ params }] = (await calls(page, "tasks.start")) as [any];
  expect(params).toMatchObject({
    manuscript: "first-manuscript",
    request: {
      kind: "review",
      range: { kind: "gaps", chapters: [], states: [] },
      scheme: null,
      reread: "reuse",
    },
    routes: [],
    resend: [],
  });
});

test("开工时改选的模型只跟这一单走；服务不接受，说清楚", async ({ page }) => {
  await page.evaluate(() => {
    window.refuse = window.fake.refusal("TASK_REFUSED", "nothing_to_do");
  });
  await card(page, "审到一半的审阅")
    .getByRole("button", { name: "补查没查到的" })
    .click();
  await dialog(page).getByRole("combobox").selectOption({ index: 1 });
  await dialog(page).getByRole("button", { name: "开始补查" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  const [{ params }] = (await calls(page, "tasks.start")) as [any];
  expect(params.routes).toHaveLength(3);
  expect(params.routes[0].route.model).toBe("sample-other");
  expect(await calls(page, "settings.change")).toEqual([]);
});

test("断开时照旧显示读到过的，注明可能过时，按钮不能点", async ({ page }) => {
  await page.evaluate(() => {
    window.fake.connect = async () => {};
    window.fake.disconnect();
  });
  await expect(page.getByText("可能已经过时")).toBeVisible();
  await expect(card(page, "等额度的审阅")).toBeVisible();
  await expect(
    card(page, "等额度的审阅").getByRole("button", { name: "现在就继续" }),
  ).toBeDisabled();
});

test("推来的进度当场跟上，不为它重读清单", async ({ page }) => {
  const reads = (await calls(page, "tasks.page")).length;
  await page.evaluate(() => {
    const one = window.tasks.find((each) => each.task === "running")!;
    window.fake.task({ ...one, steps: { done: 33, total: 40 } });
  });
  await expect(card(page, "在做的审阅")).toContainText("33 / 40 步");
  expect(await calls(page, "tasks.page")).toHaveLength(reads);
});

test("分页读取，读不出来的条数照实说，空的也说清", async ({ page }) => {
  await page.evaluate(() => {
    const many = window.fake.reply("tasks.page", "many");
    const rest = window.fake.reply("tasks.page", "many_rest");
    window.fake.on("tasks.page", ({ group, after }) =>
      group === "finished"
        ? after
          ? rest
          : { ...many, unreadable: ["x"] }
        : { items: [], unreadable: [], next: null },
    );
    window.fake.change("tasks", null);
  });
  await expect(group(page, "需要我处理")).toContainText("没有要你处理的事");
  await expect(group(page, "进行中")).toContainText("现在没有在做的任务");
  const finished = titles(page, "已完成");
  await expect(group(page, "已完成")).toContainText("1 条任务记录读不出来");
  const first = await finished.count();
  await group(page, "已完成").getByRole("button", { name: "显示更多" }).click();
  await expect.poll(() => finished.count()).toBeGreaterThan(first);
});

test("用量：没报的写未知，结果不明的另列；任务和整本书都看得到", async ({
  page,
}) => {
  const running = card(page, "在做的审阅");
  await running.getByRole("button", { name: "详情和用量" }).click();
  await expect(running).toContainText("年份请逐个核一下");
  await expect(running).toContainText("发出去 42 次");
  await expect(running).toContainText(/搜索次数\s*未知/);
  await expect(running).toContainText("另有 6 次没有报");
  await expect(running).toContainText(/可能已经计费.*1 次/);
  await expect(running).toContainText(/直接用了以前的结果.*11 次/);
  await expect(running).toContainText(/拦下的重复.*2 次/);
  const book = group(page, "用量");
  await book.getByRole("combobox").selectOption({ label: "《渡口》" });
  await expect
    .poll(async () => (await calls(page, "tasks.usage")).at(-1)!.params)
    .toEqual({ book: "second", task: null });
});

test("看结果、去设置、去这本书", async ({ page }) => {
  const route = () => page.evaluate(() => window.app.route.value);
  await card(page, "做完的报告")
    .getByRole("button", { name: "看结果" })
    .click();
  await expect.poll(route).toMatchObject({ page: "documents", book: "first" });
  await page.evaluate(() => window.app.go({ page: "tasks" }));
  await card(page, "在做的审阅")
    .getByRole("button", { name: "去这本书" })
    .click();
  await expect.poll(route).toMatchObject({ page: "review", book: "first" });
  await page.evaluate(() => {
    window.tasks = window.tasks.map((one) =>
      one.task === "quota"
        ? { ...one, actions: ["set_up_model"], changed_at: one.changed_at + 1 }
        : one,
    );
    window.app.go({ page: "tasks" });
    window.fake.change("tasks", null);
  });
  await card(page, "等额度的审阅")
    .getByRole("button", { name: "去设置里配模型" })
    .click();
  await expect.poll(route).toMatchObject({ page: "settings" });
});

test("从别处点名过来，翻到那一个", async ({ page }) => {
  await page.evaluate(() => {
    window.app.go({ page: "settings" });
    window.app.go({ page: "tasks", task: "done" as never });
  });
  await expect(card(page, "做完的报告")).toBeFocused();
});

test("页面收起来时不读", async ({ page }) => {
  await page.evaluate(() => window.app.go({ page: "settings" }));
  const before = (await calls(page, "tasks.page")).length;
  await page.evaluate(() => window.fake.change("tasks", null));
  await page.waitForTimeout(200);
  expect(await calls(page, "tasks.page")).toHaveLength(before);
});

for (const size of [
  { width: 1024, height: 720 },
  { width: 1920, height: 1080 },
]) {
  test(`${size.width} 宽：按钮点得着，键盘走得通`, async ({ page }) => {
    await page.setViewportSize(size);
    const wide = await page.evaluate(
      () => document.documentElement.scrollWidth,
    );
    expect(wide).toBeLessThanOrEqual(size.width);
    const cancel = card(page, "等额度的审阅").getByRole("button", {
      name: "取消任务",
    });
    await cancel.focus();
    await page.keyboard.press("Enter");
    await expect(dialog(page)).toBeInViewport();
    // 一打开停在不动任务的那个按钮上。
    await expect(
      dialog(page).getByRole("button", { name: "先不取消" }),
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(dialog(page)).toHaveCount(0);
    await expect(cancel).toBeFocused();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect.poll(() => calls(page, "tasks.change")).toHaveLength(1);
    await expect(card(page, "等额度的审阅")).toBeFocused();
  });
}
