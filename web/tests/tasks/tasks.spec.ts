// 任务页：正式的整个界面，服务是假的。任务走得对不对由服务那边管，这里管界面照协议说话、不替编辑做主。

import { expect, type Locator, type Page, test } from "@playwright/test";
import type { Call } from "../../src/generated/Call";
import type { TaskSummary } from "../../src/generated/TaskSummary";
import type { TierRoute } from "../../src/generated/TierRoute";
import { swapIs, swapping } from "./swaps";

declare global {
  interface Window {
    /** 假服务手里的任务，新动过的在前。 */
    tasks: TaskSummary[];
    developer: boolean;
    refuse: unknown;
    /** 补查的确认框里，结果不明的有几次。 */
    unknownSends: number;
    /** 任务现在走哪些线路。空着照样例的。 */
    routes?: TierRoute[];
    /** 这几次外发已经处理过了。 */
    handled?: string[];
    /** 现在读不成的是哪几份。 */
    brokenReads: string[];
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
    window.brokenReads = [];
    window.beforeOpen = (fake) => {
      const on = fake.on.bind(fake);
      fake.on = (name, answer) =>
        on(name, ((params: never) => {
          if (!window.brokenReads.includes(name)) return answer(params);
          throw window.failure({
            code: "TIMED_OUT",
            reason: { kind: "nothing_written", limit_ms: 30000 },
          });
        }) as typeof answer);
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
        ...(window.routes && { routes: window.routes }),
      }));
      fake.on("tasks.usage", () =>
        fake.reply("tasks.usage", "some_not_reported"),
      );
      fake.on("tasks.sends", () => {
        const all = fake.reply("tasks.preview", "sent_before_and_unknown");
        const first = all.unknown[0]!;
        return {
          items: [
            first,
            {
              ...first,
              attempt: "second-send" as never,
              why: "no_ending" as const,
            },
          ].filter(({ attempt }) => !window.handled?.includes(attempt)),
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
        if (window.refuse) throw window.refuse;
        const one = window.tasks.find((each) => each.task === task)!;
        let { plan, actions } = one;
        if (change.kind === "cancel_plan") {
          plan = { ...plan!, state: "cancelled" };
          actions = ["restore_plan", "continue", "switch_route", "cancel"];
        }
        if (change.kind === "restore_plan") {
          plan = { ...plan!, state: "scheduled" };
          actions = ["continue_now", "cancel_plan", "switch_route", "cancel"];
        }
        let { state, group } = one;
        if (change.kind === "continue") {
          state = "running";
          group = "running";
          actions = ["cancel"];
        }
        // 新动过的排到最前。
        window.tasks = [
          {
            ...one,
            plan,
            actions,
            state,
            group,
            changed_at: one.changed_at + 1,
          },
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
  await expect(card(page, "在做的审阅")).toContainText("分段细查 · 第 4 章");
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

test("现在就继续：回话没收到，不说办成了也不自己再发；查结果只看，照现在的样子说", async ({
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
  // 原来断言用同一个写入号再交一次。第 245 条定了“查一下结果”只读不写。
  await notice.getByRole("button", { name: "查一下结果" }).click();
  await expect(notice).toContainText(
    "《桂花巷》的“等额度的审阅”：它现在没有在做",
  );
  const all = await calls(page, "tasks.change");
  expect(all).toHaveLength(1);
  const [first] = all;
  expect(first!.params.change).toEqual({
    kind: "continue_now",
    plan: "plan-1",
  });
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

test("接着点了别的任务，这一个的“查一下结果”还在；办成了的，查一下就收走", async ({
  page,
}) => {
  await page.evaluate(() =>
    window.fake.hold("tasks.change", { answered: true }),
  );
  const quota = card(page, "等额度的审阅");
  await quota.getByRole("button", { name: "不自动继续" }).click();
  await expect.poll(() => calls(page, "tasks.change")).toHaveLength(1);
  await page.evaluate(() => {
    window.fake.disconnect();
    window.fake.release("tasks.change");
  });
  const notice = page.getByRole("alert");
  await expect(notice).toContainText("“等额度的审阅”：还不知道");
  await card(page, "在做的审阅").getByRole("button", { name: "取消" }).click();
  await dialog(page).getByRole("button", { name: "取消任务" }).click();
  await expect.poll(() => calls(page, "tasks.change")).toHaveLength(2);
  await expect(notice).toContainText("“等额度的审阅”：还不知道");
  await notice.getByRole("button", { name: "查一下结果" }).click();
  await expect(notice).toBeHidden();
  await expect(quota).toContainText("不会自动继续");
  expect(await calls(page, "tasks.change")).toHaveLength(2);
});

for (const landed of [true, false]) {
  test(`补查没有回话，${landed ? "开始了" : "没有开始"}：查一下只看，照实说，不再开一个`, async ({
    page,
  }) => {
    await page.evaluate((landed) => {
      window.fake.hold("tasks.start");
      const done = window.fake.reply("tasks.one", "running");
      window.fake.on("tasks.one", () => {
        if (landed) return done;
        throw window.failure({ code: "NOT_FOUND", reason: { kind: "task" } });
      });
    }, landed);
    await card(page, "审到一半的审阅")
      .getByRole("button", { name: "补查没查到的" })
      .click();
    await dialog(page).getByRole("button", { name: "开始补查" }).click();
    await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
    await page.evaluate(() => {
      window.fake.disconnect();
      window.fake.release("tasks.start");
    });
    const notice = page.getByRole("alert");
    await expect(notice).toContainText("还不知道");
    await notice.getByRole("button", { name: "查一下结果" }).click();
    await expect(notice).toContainText(landed ? "补查开始了" : "补查没有开始");
    expect(await calls(page, "tasks.start")).toHaveLength(1);
  });
}

test("结果不明的，看过说明才重发，只发说明里列出的", async ({ page }) => {
  await card(page, "不知道结果的审阅")
    .getByRole("button", { name: "看说明，再决定重发" })
    .click();
  await expect(dialog(page)).toContainText("可能会多算一次钱");
  await expect(dialog(page).getByRole("listitem")).toHaveText([
    /没有连上服务商/,
    /还没有答完，连接就断了/,
  ]);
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
  const [sent] = await calls(page, "tasks.change");
  expect(sent!.params).toMatchObject({
    task: "running",
    change: { kind: "cancel" },
  });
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

const changes = async (page: Page) =>
  (await calls(page, "tasks.change")).map(({ params }) => params.change.kind);

test("连点两下只算一下：停住自动继续的不会跟着开工", async ({ page }) => {
  const quota = card(page, "等额度的审阅");
  await quota
    .getByRole("button", { name: "不自动继续" })
    .dblclick({ delay: 60 });
  await expect(quota).toContainText("不会自动继续");
  await expect(
    quota.getByRole("button", { name: "恢复自动继续" }),
  ).toBeEnabled();
  expect(await changes(page)).toEqual(["cancel_plan"]);
  await quota
    .getByRole("button", { name: "恢复自动继续" })
    .dblclick({ delay: 60 });
  await expect(quota.getByRole("button", { name: "不自动继续" })).toBeEnabled();
  expect(await changes(page)).toEqual(["cancel_plan", "restore_plan"]);
});

test("隔四分之一秒的第二下，落在换上来的按钮上也不算", async ({ page }) => {
  const stop = card(page, "等额度的审阅").getByRole("button", {
    name: "不自动继续",
  });
  const box = (await stop.boundingBox())!;
  const at = [box.x + box.width / 2, box.y + box.height / 2] as const;
  await page.mouse.click(...at);
  await page.waitForTimeout(250);
  await page.mouse.click(...at);
  await expect(card(page, "等额度的审阅")).toContainText("不会自动继续");
  await page.waitForTimeout(300);
  expect(await changes(page)).toEqual(["cancel_plan"]);
});

test("接着做以后下面那一行挪上来，第二下不会点着它", async ({ page }) => {
  await page.evaluate(() => {
    const base = window.tasks.find((one) => one.task === "unknown")!;
    window.tasks = ["甲", "乙"].map((name) => ({
      ...base,
      task: name as never,
      title: `停下的审阅${name}`,
      actions: ["continue", "cancel"],
      changed_at: base.changed_at + 1,
    }));
    window.fake.change("tasks", null);
  });
  await card(page, "停下的审阅甲")
    .getByRole("button", { name: "接着做" })
    .dblclick({ delay: 60 });
  await expect(titles(page, "进行中")).toHaveText([/停下的审阅甲/]);
  await page.waitForTimeout(300);
  expect(
    (await calls(page, "tasks.change")).map(({ params }) => params),
  ).toEqual([
    {
      manuscript: "first-manuscript",
      task: "甲",
      change: { kind: "continue" },
    },
  ]);
});

test("那一步服务不接受，说清楚", async ({ page }) => {
  const quota = card(page, "等额度的审阅");
  await quota.getByRole("button", { name: "不自动继续" }).click();
  await expect(quota).toContainText("不会自动继续");
  await page.evaluate(() => {
    window.refuse = window.fake.refusal("TASK_REFUSED", "plan_moved");
  });
  await quota.getByRole("button", { name: "恢复自动继续" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
});

test("停下的原因、没能自动继续的原因都写在任务上", async ({ page }) => {
  await expect(card(page, "审到一半的审阅")).toContainText(
    "模型答得不合要求，重问过一次还是不行。补查这一部分",
  );
  await page.evaluate(() => {
    window.tasks = window.tasks.map((one) =>
      one.task === "quota"
        ? {
            ...one,
            plan: { ...one.plan!, state: "stopped", why: "grant_changed" },
            changed_at: one.changed_at + 1,
          }
        : one,
    );
    window.fake.change("tasks", null);
  });
  await expect(card(page, "等额度的审阅")).toContainText(
    "没有自动继续：你改过这个任务的范围",
  );
});

test("清单、汇总、下一页没读成都说，读到过的照旧摆着", async ({ page }) => {
  await page.evaluate(() => {
    const refuse = () => {
      throw window.fake.refusal("TASK_REFUSED", "nothing_to_do");
    };
    window.fake.on("tasks.page", refuse);
    window.fake.on("tasks.counts", refuse);
    window.fake.change("tasks", null);
  });
  await expect(page.locator(".ai7-tasks > .ai7-failed")).toBeVisible();
  for (const name of ["需要我处理", "进行中", "已完成"]) {
    await expect(
      group(page, name).getByRole("button", { name: "再试一次" }),
    ).toBeVisible();
  }
  await expect(card(page, "等额度的审阅")).toBeVisible();

  await page.evaluate(() => {
    const many = window.fake.reply("tasks.page", "many");
    window.fake.on("tasks.page", ({ group, after }) => {
      if (after) {
        throw window.fake.refusal("TASK_REFUSED", "nothing_to_do");
      }
      return group === "finished"
        ? many
        : { items: [], unreadable: [], next: null };
    });
    window.fake.change("tasks", null);
  });
  const finished = group(page, "已完成");
  await expect(finished.getByRole("button", { name: "再试一次" })).toHaveCount(
    0,
  );
  await finished.getByRole("button", { name: "显示更多" }).click();
  await expect(
    finished.getByRole("button", { name: "再试一次" }),
  ).toBeVisible();
  await expect(finished.getByRole("article").first()).toBeVisible();
});

async function openFill(page: Page) {
  await card(page, "审到一半的审阅")
    .getByRole("button", { name: "补查没查到的" })
    .click();
  return dialog(page);
}

/** 补查的确认框里有结果不明的。 */
const unknownBefore = (page: Page, sends: number) =>
  page.evaluate((sends) => {
    window.unknownSends = sends;
    window.fake.on("tasks.preview", () => {
      const all = window.fake.reply("tasks.preview", "sent_before_and_unknown");
      return { ...all, unknown: all.unknown.slice(0, window.unknownSends) };
    });
  }, sends);

test("补查碰上结果不明的：看过说明勾了才能开始，只带列出的那几次", async ({
  page,
}) => {
  await unknownBefore(page, 2);
  const box = await openFill(page);
  await expect(box.getByRole("listitem").filter({ hasText: "约" })).toHaveCount(
    2,
  );
  const start = box.getByRole("button", { name: "开始补查" });
  await expect(start).toBeDisabled();
  await box.getByRole("checkbox", { name: "同意重发这 2 次" }).check();
  await start.click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  const [{ params }] = (await calls(page, "tasks.start")) as [any];
  expect(params.resend).toEqual([
    "00000000-0000-4000-8000-000000006028",
    "00000000-0000-4000-8000-000000006029",
  ]);
});

test("勾了以后结果不明的又多出来，勾自己去掉，要重新看", async ({ page }) => {
  await unknownBefore(page, 1);
  const box = await openFill(page);
  await box.getByRole("checkbox").check();
  const start = box.getByRole("button", { name: "开始补查" });
  await expect(start).toBeEnabled();
  await page.evaluate(() => {
    window.unknownSends = 3;
    window.fake.disconnect();
  });
  await expect(
    box.getByRole("checkbox", { name: "同意重发这 3 次" }),
  ).not.toBeChecked();
  await expect(start).toBeDisabled();
  await box.getByRole("checkbox").check();
  await expect(start).toBeEnabled();
});

test("补查没配模型、改动很大没选怎么办，都开始不了", async ({ page }) => {
  await page.evaluate(() => {
    window.fake.on("tasks.preview", () =>
      window.fake.reply("tasks.preview", "no_model"),
    );
  });
  const box = await openFill(page);
  await expect(box).toContainText("还没有配模型");
  const start = box.getByRole("button", { name: "开始补查" });
  await expect(start).toBeDisabled();
  await box.getByRole("button", { name: "先不开始" }).click();
  await page.evaluate(() => {
    window.fake.on("tasks.preview", () =>
      window.fake.reply("tasks.preview", "review_after_a_big_change"),
    );
    window.fake.change("tasks", null);
    window.fake.change("text", "first");
  });
  await openFill(page);
  await expect(box).toContainText("稿件改动很大");
  await expect(start).toBeDisabled();
  await box.getByRole("radio", { name: "重新通读全书" }).check();
  await start.click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  const [{ params }] = (await calls(page, "tasks.start")) as [any];
  expect(params.request.reread).toBe("book");
});

for (const size of [
  { width: 1024, height: 720 },
  { width: 1920, height: 1080 },
]) {
  test(`${size.width} 宽：两个账号有同名模型，看得出默认扣哪一份`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await page.evaluate(() => {
      window.fake.on("tasks.preview", () => {
        const sample = window.fake.reply("tasks.preview", "first_review");
        const direct = sample.routes[1]!.route!;
        return {
          ...sample,
          routes: sample.routes.map(({ tier }) => ({
            tier,
            route: {
              ...direct,
              provider: "sample-client",
              track: "official_client" as const,
              account: "00000000-0000-4000-8000-000000000050" as never,
            },
          })),
          others: [direct],
        };
      });
    });
    const box = await openFill(page);
    const lines = box.getByRole("list", { name: "这一次用的模型" });
    // 三档走同一条的合成一行。
    await expect(lines.getByRole("listitem")).toHaveText([
      "低档、中档、高档：sample-medium · 自己的订阅 · 样例官方客户端 · 用官方客户端",
    ]);
    await expect(lines).toBeInViewport({ ratio: 1 });
    await box.getByRole("combobox").selectOption({ index: 1 });
    await expect(lines.getByRole("listitem")).toHaveText([
      "低档、中档、高档：sample-medium · 社里的 · 样例服务商国内站 · 用密钥接入",
    ]);
  });
}

test("账号名没读成，补查开始不了", async ({ page }) => {
  await page.evaluate(() => {
    window.fake.on("settings.read", () => {
      throw window.fake.refusal("TASK_REFUSED", "nothing_to_do");
    });
  });
  const box = await openFill(page);
  await expect(box.getByRole("button", { name: "再试一次" })).toBeVisible();
  await expect(box.getByRole("button", { name: "开始补查" })).toBeDisabled();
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

const openSwitch = async (page: Page) => {
  await card(page, "等额度的审阅")
    .getByRole("button", { name: "改用别的模型" })
    .click();
  return dialog(page);
};

test("选好了换成哪个，清单重读以后少了一条：选的还是那一个，不会换成别的", async ({
  page,
}) => {
  const box = await openSwitch(page);
  const radios = box.getByRole("radio");
  await expect(radios.first()).toBeVisible();
  const picked = box.getByRole("radio", { name: /sample-other/ });
  await picked.check();
  const before = await radios.count();
  await page.evaluate(() => {
    const providers = window.fake.reply("settings.providers", "every_kind");
    for (const one of providers.providers) {
      one.models = one.models.filter(({ id }) => id !== "sample-large");
    }
    window.fake.on("settings.providers", () => providers);
    window.fake.disconnect();
  });
  await expect(radios).not.toHaveCount(before);
  await expect(picked).toBeChecked();
  await box.getByRole("button", { name: "改用它" }).click();
  await expect.poll(() => calls(page, "tasks.change")).toHaveLength(1);
  const [sent] = await calls(page, "tasks.change");
  expect(sent!.params.change.routes[0].route.model).toBe("sample-other");
});

test("选好了的那一个后来没有了：算没有选，不拿顶上来的顶替", async ({
  page,
}) => {
  const box = await openSwitch(page);
  await box.getByRole("radio", { name: /sample-other/ }).check();
  await page.evaluate(() => {
    const providers = window.fake.reply("settings.providers", "every_kind");
    for (const one of providers.providers) {
      one.models = one.models.filter(({ id }) => id !== "sample-other");
    }
    window.fake.on("settings.providers", () => providers);
    window.fake.disconnect();
  });
  await expect(box.getByRole("radio", { name: /sample-other/ })).toHaveCount(0);
  await expect(box.getByRole("radio", { checked: true })).toHaveCount(0);
  await expect(box.getByRole("button", { name: "改用它" })).toBeDisabled();
});

test("没有用到模型的任务：说换不了，不说没有配好的", async ({ page }) => {
  await page.evaluate(() => {
    const detail = window.fake.reply("tasks.one", "running");
    const [, summary] = window.tasks;
    window.fake.on("tasks.one", () => ({
      ...detail,
      summary: summary!,
      routes: [],
    }));
  });
  const box = await openSwitch(page);
  await expect(box).toContainText("没有要模型做的部分，换不了");
  await expect(box).not.toContainText("没有别的配好的模型");
  await expect(box.getByRole("button", { name: "改用它" })).toBeDisabled();
});

test("补查时改用哪个模型，清单换了次序：照选的那一个交", async ({ page }) => {
  const box = await openFill(page);
  const which = box.getByRole("combobox");
  await expect(which.locator("option")).not.toHaveCount(1);
  const label = await which.locator("option").nth(1).innerText();
  await which.selectOption({ label });
  const wanted = await page.evaluate(() => {
    const now = window.fake.reply("tasks.preview", "first_review");
    const [first] = now.others;
    const extra = { ...first!, model: "sample-large" };
    window.fake.on("tasks.preview", () => ({
      ...now,
      others: [extra, ...now.others],
    }));
    window.fake.disconnect();
    return first!.model;
  });
  await expect(which.locator("option").nth(1)).not.toHaveText(label);
  await expect(which.locator("option:checked")).toHaveText(label);
  await box.getByRole("button", { name: "开始补查" }).click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  const [{ params }] = (await calls(page, "tasks.start")) as [any];
  expect(params.routes[0].route.model).toBe(wanted);
});

test("断开着的时候补查框里不能开始，接上以后才行", async ({ page }) => {
  const box = await openFill(page);
  const start = box.getByRole("button", { name: "开始补查" });
  await expect(start).toBeEnabled();
  await page.evaluate(() => {
    const { fake } = window;
    const connect = fake.connect.bind(fake);
    // 断开以后一直接不上，到 `back` 才接上。
    fake.connect = (...told) =>
      new Promise((done) => {
        Object.assign(window, { back: () => done(connect(...told)) });
      });
    fake.disconnect();
  });
  await expect(start).toBeDisabled();
  await page.evaluate(() => (window as unknown as { back(): void }).back());
  await expect(start).toBeEnabled();
});

test("稿件改动很大时，补查框里前后只有一种说法", async ({ page }) => {
  await page.evaluate(() => {
    const now = window.fake.reply("tasks.preview", "first_review");
    const review = {
      first: false,
      updated: 0,
      reread: 0,
      kept: 0,
      gaps: 2,
      major: true,
      standard: null,
    };
    window.fake.on("tasks.preview", () => ({ ...now, review }));
  });
  const box = await openFill(page);
  await expect(box).toContainText("在下面选");
  await expect(box).not.toContainText("别的不重做");
  await box.getByRole("radio", { name: "重新通读全书" }).check();
  await expect(box).toContainText("全书再重新通读一遍");
  await expect(box).not.toContainText("只补没查到的部分");
});

test("重发框写明每一次发给哪个模型、哪个账号、怎样接入；又多出来的要再看过才能发", async ({
  page,
}) => {
  const sends = await page.evaluate(() => {
    const read = window.fake.reply("tasks.sends", "every_outcome");
    const settings = window.fake.reply("settings.read", "three_tiers");
    const [one] = read.items;
    const route = settings.tiers[0]!.route!;
    const make = (attempt: string) => ({
      ...one!,
      attempt: attempt as never,
      route,
    });
    window.fake.on("tasks.sends", () => ({
      items: (window as unknown as { listed: string[] }).listed.map(make),
      unreadable: [],
      next: null,
    }));
    Object.assign(window, { listed: ["a1", "a2"] });
    const account = settings.accounts.find(({ id }) => id === route.account)!;
    return { model: route.model, account: account.name };
  });
  await card(page, "不知道结果的审阅")
    .getByRole("button", { name: "看说明，再决定重发" })
    .click();
  const box = dialog(page);
  await expect(box.getByRole("listitem")).toHaveCount(2);
  await expect(box.getByRole("listitem").first()).toContainText(
    new RegExp(
      `${sends.model} · ${sends.account} · .*(用密钥接入|用官方客户端)`,
    ),
  );
  await page.evaluate(() => {
    Object.assign(window, { listed: ["a1", "a2", "a3"] });
    window.fake.disconnect();
  });
  await expect(box.getByRole("listitem")).toHaveCount(3);
  const go = box.getByRole("button", { name: "看过了，重发这 3 次" });
  await expect(go).toBeDisabled();
  await box.getByRole("checkbox", { name: /又多出 1 次/ }).check();
  await go.click();
  await expect.poll(() => calls(page, "tasks.change")).toHaveLength(1);
  const [sent] = await calls(page, "tasks.change");
  expect(sent!.params.change.attempts).toEqual(["a1", "a2", "a3"]);
  // 只问结果不明的那几次，不把有了结果的也拿来重发。
  expect(
    (await calls(page, "tasks.sends")).every(
      ({ params }) => params.unknown_only === true,
    ),
  ).toBe(true);
});

/** “已完成”有两页，后一页要 `window.later` 才答得出来。 */
const twoPages = (page: Page) =>
  page.evaluate(() => {
    const [done] = window.tasks.filter(({ group }) => group === "finished");
    Object.assign(window, { later: false });
    window.fake.on("tasks.page", ({ group, after }) => {
      if (group !== "finished") {
        const items = window.tasks.filter((one) => one.group === group);
        return { items, unreadable: [], next: null };
      }
      if (!after) {
        return { items: [done!], unreadable: [], next: "more" as never };
      }
      if (!(window as unknown as { later: boolean }).later) {
        throw window.fake.refusal("TASK_REFUSED", "no_model");
      }
      const older = { ...done!, task: "older" as never, title: "更早的报告" };
      return { items: [older], unreadable: [], next: null };
    });
    window.fake.change("tasks", null);
  });

test("“显示更多”没读成：再试一次，读的是没读成的那一页", async ({ page }) => {
  await twoPages(page);
  const done = group(page, "已完成");
  await done.getByRole("button", { name: "显示更多" }).click();
  const again = done.getByRole("button", { name: "再试一次" });
  await expect(again).toBeVisible();
  await page.evaluate(() => Object.assign(window, { later: true }));
  await again.click();
  await expect(card(page, "更早的报告")).toBeVisible();
  await expect(again).toHaveCount(0);
});

test("点名要看的任务在更早做完的里面：说一声怎么找，翻出来就到它那里", async ({
  page,
}) => {
  await twoPages(page);
  await page.evaluate(() => {
    Object.assign(window, { later: true });
    window.app.go({ page: "library" });
    window.app.go({ page: "tasks", task: "older" as never });
  });
  await expect(page.getByRole("alert")).toContainText("更早做完的");
  await group(page, "已完成").getByRole("button", { name: "显示更多" }).click();
  await expect(card(page, "更早的报告")).toBeFocused();
});

test("任务在做的时候开着用量：往下走一步，用量跟着重新读", async ({ page }) => {
  await page.evaluate(() => {
    Object.assign(window, { sends: 3 });
    window.fake.on("tasks.usage", () => ({
      ...window.fake.reply("tasks.usage", "some_not_reported"),
      sends: (window as unknown as { sends: number }).sends,
    }));
  });
  const running = card(page, "在做的审阅");
  await running.getByRole("button", { name: "详情和用量" }).click();
  await expect(running).toContainText("发出去 3 次");
  await page.evaluate(() => {
    // 走一步，库里的数变了；服务只推来这一行，不另说“任务”这一区变了。
    Object.assign(window, { sends: 4 });
    const one = window.tasks.find(({ task }) => task === "running")!;
    window.fake.change("tasks", one.book, false);
    window.fake.task({
      ...one,
      steps: { ...one.steps, done: one.steps.done + 1 },
      changed_at: one.changed_at + 5,
    });
  });
  await expect(running).toContainText("发出去 4 次");
});

test("等额度的写明在等额度重置；停下的也看得见做到哪里，做完的不摆进度条", async ({
  page,
}) => {
  await expect(card(page, "等额度的审阅").locator(".ai7-pill")).toHaveText(
    "在等额度重置",
  );
  await expect(
    card(page, "不知道结果的审阅").getByRole("progressbar"),
  ).toBeVisible();
  await expect(
    group(page, "已完成").getByRole("article").first(),
  ).toBeVisible();
  await expect(group(page, "已完成").getByRole("progressbar")).toHaveCount(0);
});

test("用时不到一秒的照实说，不写 0 秒", async ({ page }) => {
  await page.evaluate(() => {
    window.fake.on("tasks.usage", () => ({
      ...window.fake.reply("tasks.usage", "some_not_reported"),
      totals: [{ kind: "elapsed_ms" as const, sum: 420, unreported: 0 }],
    }));
  });
  const running = card(page, "在做的审阅");
  await running.getByRole("button", { name: "详情和用量" }).click();
  await expect(running).toContainText("不到 1 秒");
});

/** 做一步，没写下（`moved` 是这时任务自己变成了什么样）服务就断了，再点“查一下结果”。 */
async function loseThenLook(
  page: Page,
  title: string,
  act: () => Promise<void>,
  moved: Partial<TaskSummary> = {},
): Promise<Locator> {
  await page.evaluate(() => window.fake.hold("tasks.change"));
  await act();
  await expect.poll(() => calls(page, "tasks.change")).toHaveLength(1);
  await page.evaluate(
    ({ title, moved }) => {
      window.tasks = window.tasks.map((one) =>
        one.title === title ? { ...one, ...moved } : one,
      );
      // 只断这一次：真写下的由用例自己摆成写下以后的样子。
      window.fake.disconnect();
      window.fake.release("tasks.change");
    },
    { title, moved },
  );
  const notice = page.getByRole("alert");
  await expect(notice).toContainText("还不知道");
  await page.mouse.move(0, 0);
  await notice.getByRole("button", { name: "查一下结果" }).click();
  return notice;
}
/** 只看了，没有再办一次。 */
const onlyOnce = async (page: Page) =>
  expect(await calls(page, "tasks.change")).toHaveLength(1);
const WORKING: Partial<TaskSummary> = {
  state: "running",
  group: "running",
  plan: null,
  actions: ["cancel"],
};
const switchTo = (page: Page) => async () => {
  await card(page, "等额度的审阅")
    .getByRole("button", { name: "改用别的模型" })
    .click();
  await dialog(page)
    .getByRole("radio", { name: /sample-other/ })
    .check();
  await dialog(page).getByRole("button", { name: "改用它" }).click();
};
const resend = (page: Page) => async () => {
  await card(page, "不知道结果的审阅")
    .getByRole("button", { name: "看说明，再决定重发" })
    .click();
  await dialog(page)
    .getByRole("button", { name: /看过了，重发/ })
    .click();
};

test("换模型没换成，任务照原来的自己做起来了：查一下说没有换成，还在用哪个", async ({
  page,
}) => {
  const notice = await loseThenLook(
    page,
    "等额度的审阅",
    switchTo(page),
    WORKING,
  );
  await expect(notice).toContainText("模型没有换成，现在用的是");
  await expect(notice).toContainText("它现在是“正在做”");
  await onlyOnce(page);
});

test("换模型没换成，还在等额度：说没有换成，状态和卡片上写的一样", async ({
  page,
}) => {
  const notice = await loseThenLook(page, "等额度的审阅", switchTo(page));
  await expect(notice).toContainText("模型没有换成");
  await expect(notice).toContainText("在等额度重置");
  await onlyOnce(page);
});

test("换模型其实换成了：线路对得上才说换好了", async ({ page }) => {
  await page.evaluate(() => {
    const { routes } = window.fake.reply("tasks.one", "running");
    window.fake.touches("tasks.change", ({ change }) => {
      if (change.kind === "switch_route") window.routes = change.routes;
      return [];
    });
    window.routes = routes;
    window.fake.hold("tasks.change");
  });
  await switchTo(page)();
  await expect.poll(() => calls(page, "tasks.change")).toHaveLength(1);
  const [sent] = await calls(page, "tasks.change");
  await page.evaluate(
    ({ routes, working }) => {
      window.routes = routes;
      window.tasks = window.tasks.map((one) =>
        one.task === ("quota" as never) ? { ...one, ...working } : one,
      );
      window.fake.disconnect();
      window.fake.release("tasks.change");
    },
    { routes: sent!.params.change.routes, working: WORKING },
  );
  const notice = page.getByRole("alert");
  await notice.getByRole("button", { name: "查一下结果" }).click();
  // 原来断言一声不响。编辑点了“查一下”，查到了也要告诉一声（第 254 条第 8 项）。
  await expect(notice).toContainText("模型换好了，它现在是“正在做”");
  await expect(notice.getByRole("button", { name: "查一下结果" })).toHaveCount(
    0,
  );
  await onlyOnce(page);
});

test("重发没写下，任务自己在做：查一下说还有几次结果不明", async ({ page }) => {
  const notice = await loseThenLook(
    page,
    "不知道结果的审阅",
    resend(page),
    WORKING,
  );
  await expect(notice).toContainText("还有几次结果不明，它现在是“正在做”");
  await onlyOnce(page);
});

test("重发的两次里处理了一次、还有一次不明：不说都没有重发，也不说都处理了", async ({
  page,
}) => {
  const act = async () => {
    await resend(page)();
    await page.evaluate(() => {
      window.handled = ["second-send"];
    });
  };
  const notice = await loseThenLook(page, "不知道结果的审阅", act, WORKING);
  await expect(notice).toContainText("还有几次结果不明");
  await expect(notice).not.toContainText("还没有重发");
  await expect(notice).not.toContainText("已经处理了");
  await onlyOnce(page);
});

test("重发其实写下了：那几次不在结果不明里了，才说处理了", async ({ page }) => {
  await page.evaluate(() => {
    window.handled = ["00000000-0000-4000-8000-000000006028", "second-send"];
  });
  // 开框的时候还列着。
  await page.evaluate(() => {
    const handled = window.handled!;
    window.handled = [];
    window.fake.touches("tasks.change", () => []);
    const { send } = window.fake;
    window.fake.send = async (frame) => {
      if (new TextDecoder().decode(frame).includes('"tasks.change"')) {
        window.handled = handled;
      }
      return send.call(window.fake, frame);
    };
  });
  const notice = await loseThenLook(
    page,
    "不知道结果的审阅",
    resend(page),
    WORKING,
  );
  // 原来断言一声不响，改的缘由同上。
  await expect(notice).toContainText("那几次已经处理了，它现在是“正在做”");
  await expect(notice).not.toContainText("结果不明");
  await onlyOnce(page);
});

test("取消的是这一次自动继续，读回来取消了的是另一次：不算办成", async ({
  page,
}) => {
  const notice = await loseThenLook(
    page,
    "等额度的审阅",
    () =>
      card(page, "等额度的审阅")
        .getByRole("button", { name: "不自动继续" })
        .click(),
    {
      plan: {
        plan: "plan-2" as never,
        state: "cancelled",
        why: null,
        window: "session",
        resets_at: 4_000_000_000,
        continue_at: 4_000_000_060,
        rescheduled: 0,
      },
    },
  );
  await expect(notice).toContainText("原来那次自动继续已经不在了");
  await onlyOnce(page);
});

test("现在就继续没回话，任务已经做完了：说做完了，不叫人再点", async ({
  page,
}) => {
  const notice = await loseThenLook(
    page,
    "等额度的审阅",
    () =>
      card(page, "等额度的审阅")
        .getByRole("button", { name: "现在就继续" })
        .click(),
    { state: "done", group: "finished", plan: null, actions: ["see_result"] },
  );
  await expect(notice).toContainText("它已经结束了，是“做完了”");
  await expect(notice).not.toContainText("再点");
  await onlyOnce(page);
});

for (const [what, kind, restored] of [
  ["书找不到", "book", false],
  ["稿件找不到", "manuscript", false],
  ["中间恢复过书库，任务找不到", "task", true],
] as const) {
  test(`补查没回话，${what}：不说没有开始、不劝人再点，提示留着能再查`, async ({
    page,
  }) => {
    await page.evaluate((kind) => {
      window.fake.hold("tasks.start");
      window.fake.on("tasks.one", () => {
        throw window.failure({ code: "NOT_FOUND", reason: { kind } });
      });
    }, kind);
    await card(page, "审到一半的审阅")
      .getByRole("button", { name: "补查没查到的" })
      .click();
    await dialog(page).getByRole("button", { name: "开始补查" }).click();
    await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
    if (restored) await swapping(page, true);
    await page.evaluate(() => {
      window.fake.disconnect();
      window.fake.release("tasks.start");
    });
    const look = page.getByRole("button", { name: "查一下结果" });
    for (let turn = 0; turn < 2; turn += 1) {
      const before = (await calls(page, "tasks.one")).length;
      await expect(look).toHaveCount(1);
      await page.mouse.move(0, 0);
      await look.click();
      await expect
        .poll(async () => (await calls(page, "tasks.one")).length)
        .toBe(before + 1);
      // 查不出来的缘由说出来，不是把“还不知道”再摆一遍。
      await expect(page.getByRole("alert")).toContainText(
        restored ? "中间恢复或者合并过备份" : "刚才查过，没有查出来：",
      );
    }
    await expect(look).toHaveCount(1);
    await expect(page.getByText("补查没有开始")).toHaveCount(0);
    expect(await calls(page, "tasks.start")).toHaveLength(1);
  });
}

test("取消没回话，中间恢复过备份，任务找得到：不照新库里的说取消了，说清为什么", async ({
  page,
}) => {
  await page.evaluate(() => window.fake.hold("tasks.change"));
  await card(page, "在做的审阅").getByRole("button", { name: "取消" }).click();
  await dialog(page).getByRole("button", { name: "取消任务" }).click();
  await expect.poll(() => calls(page, "tasks.change")).toHaveLength(1);
  await page.evaluate(() => {
    // 恢复回来的库里，这个任务早就取消了。
    window.tasks = window.tasks.map((one) =>
      one.title === "在做的审阅"
        ? { ...one, state: "cancelled", group: "finished", actions: [] }
        : one,
    );
  });
  await swapping(page, true);
  await page.evaluate(() => {
    window.fake.disconnect();
    window.fake.release("tasks.change");
  });
  const notice = page.getByRole("alert");
  const look = notice.getByRole("button", { name: "查一下结果" });
  await look.click();
  await expect(notice).toContainText("中间恢复或者合并过备份");
  await expect(look).toBeVisible();
  await onlyOnce(page);
});

test("正在恢复备份的时候查：说查不出来；恢复没做成，再查就照实说", async ({
  page,
}) => {
  await page.evaluate(() => window.fake.hold("tasks.change"));
  await card(page, "在做的审阅").getByRole("button", { name: "取消" }).click();
  await dialog(page).getByRole("button", { name: "取消任务" }).click();
  await expect.poll(() => calls(page, "tasks.change")).toHaveLength(1);
  await page.evaluate(() => {
    window.fake.disconnect();
    window.fake.release("tasks.change");
  });
  const notice = page.getByRole("alert");
  const look = notice.getByRole("button", { name: "查一下结果" });
  await expect(look).toBeVisible();
  await swapping(page, false);
  await look.click();
  await expect(notice).toContainText("中间恢复或者合并过备份");
  await swapIs(page, { state: "ended", end: { result: "cancelled" } });
  await page.mouse.move(0, 0);
  await look.click();
  await expect(notice).toContainText("没有取消，它还在做");
  await onlyOnce(page);
});

test("重发没回话，发送明细里有读不出来的：把缘由说出来，能再查", async ({
  page,
}) => {
  const act = async () => {
    await resend(page)();
    await page.evaluate(() =>
      window.fake.on("tasks.sends", () => ({
        items: [],
        unreadable: ["x"],
        next: null,
      })),
    );
  };
  const notice = await loseThenLook(page, "不知道结果的审阅", act, WORKING);
  await expect(notice).toContainText("有几次外发的记录读不出来");
  await expect(
    notice.getByRole("button", { name: "查一下结果" }),
  ).toBeVisible();
  await onlyOnce(page);
});

for (const cut of [false, true]) {
  test(`补查开始了、回话没送到，查的时候${cut ? "服务又断开" : "超时"}：不说没有做、没有改动，不叫人再试，补查只有一次`, async ({
    page,
  }) => {
    await page.evaluate(() =>
      window.fake.hold("tasks.start", { answered: true }),
    );
    await card(page, "审到一半的审阅")
      .getByRole("button", { name: "补查没查到的" })
      .click();
    await dialog(page).getByRole("button", { name: "开始补查" }).click();
    await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
    await page.evaluate(() => {
      window.fake.hold("tasks.one");
      window.fake.disconnect();
      window.fake.release("tasks.start");
    });
    const notice = page.getByRole("alert");
    const look = notice.getByRole("button", { name: "查一下结果" });
    await expect(look).toBeVisible();
    await page.mouse.move(0, 0);
    await look.click();
    await expect.poll(() => calls(page, "tasks.one")).not.toHaveLength(0);
    await page.evaluate((cut) => {
      const { fake } = window;
      if (cut) return fake.disconnect();
      fake.on("tasks.one", () => {
        throw window.failure({
          code: "TIMED_OUT",
          reason: { kind: "nothing_written", limit_ms: 30000 },
        });
      });
      fake.release("tasks.one");
    }, cut);
    await expect(notice).toContainText(
      `刚才查过，没有查出来：${
        cut ? "后台服务断开了。" : "等的时间太长，这一步停下了。"
      }先别再做一次，过一会儿再查。`,
    );
    for (const wrong of ["没有做", "没有改动", "再试一次"]) {
      await expect(page.getByText(wrong)).toHaveCount(0);
    }
    await expect(look).toBeVisible();
    expect(await calls(page, "tasks.start")).toHaveLength(1);
  });
}

for (const [when, state] of [
  ["恢复过备份", "ended"],
  ["正在恢复备份", "running"],
] as const) {
  test(`重发没回话，查的时候外发明细在路上，${when}：里面有那一次也不当成查清，提示留着，不再重发`, async ({
    page,
  }) => {
    const act = async () => {
      await resend(page)();
      await page.evaluate(() =>
        window.fake.hold("tasks.sends", { answered: true }),
      );
    };
    const before = (await calls(page, "tasks.sends")).length;
    const notice = await loseThenLook(page, "不知道结果的审阅", act, WORKING);
    await expect
      .poll(async () => (await calls(page, "tasks.sends")).length)
      .toBeGreaterThan(before + 1);
    await swapping(page, state === "ended");
    await page.evaluate(() => window.fake.release("tasks.sends"));
    await expect(notice).toContainText("中间恢复或者合并过备份");
    await expect(notice).not.toContainText("再决定要不要重发");
    await expect(
      notice.getByRole("button", { name: "查一下结果" }),
    ).toBeVisible();
    await onlyOnce(page);
  });
}

test("补查没有查清：收了提示、切页回来都不能再补查，还能查；“不查了”认了才放开", async ({
  page,
}) => {
  const fill = card(page, "审到一半的审阅").getByRole("button", {
    name: "补查没查到的",
  });
  await page.evaluate(() => {
    window.fake.hold("tasks.start", { answered: true });
    window.fake.on("tasks.one", () => {
      throw window.failure({
        code: "TIMED_OUT",
        reason: { kind: "nothing_written", limit_ms: 30000 },
      });
    });
  });
  await fill.click();
  await dialog(page).getByRole("button", { name: "开始补查" }).click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  // 回话还在路上。
  await expect(fill).toBeDisabled();
  await page.evaluate(() => {
    window.fake.disconnect();
    window.fake.release("tasks.start");
  });
  const notice = page.getByRole("alert");
  const look = notice.getByRole("button", { name: "查一下结果" });
  await expect(look).toBeVisible();
  await page.mouse.move(0, 0);
  await look.click();
  await expect(notice).toContainText("刚才查过，没有查出来");
  await expect(fill).toBeDisabled();
  await notice.getByRole("button", { name: "知道了" }).click();
  await page.evaluate(() => window.app.go({ page: "settings" }));
  await page.evaluate(() => window.app.go({ page: "tasks" }));
  // 刚办完一步，清单上的按钮都要缓一会儿，等它过去再看。
  await page.waitForTimeout(800);
  await expect(fill).toBeDisabled();
  // 别的照常。
  await expect(
    card(page, "审到一半的审阅").getByRole("button", { name: "去这本书" }),
  ).toBeEnabled();
  const held = page.getByRole("status").filter({ hasText: "先不能再来一次" });
  await held.getByRole("button", { name: "查一下" }).click();
  await expect(held).toContainText("刚才查过，没有查出来");
  await expect(look).toBeVisible();
  await held.getByRole("button", { name: "不查了" }).click();
  await expect(held).toContainText("花两份钱");
  await expect(fill).toBeDisabled();
  await held.getByRole("button", { name: "认了，不查了" }).click();
  await expect(held).toHaveCount(0);
  await expect(look).toHaveCount(0);
  expect(await calls(page, "tasks.start")).toHaveLength(1);
  await fill.click();
  await dialog(page).getByRole("button", { name: "开始补查" }).click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(2);
});

test("补查说了“不查了”不等于同意重发：再补查，结果不明的照旧另外问，同意了才带上号", async ({
  page,
}) => {
  await page.evaluate(() => {
    window.fake.hold("tasks.start", { answered: true });
    window.fake.on("tasks.one", () => {
      throw window.failure({
        code: "TIMED_OUT",
        reason: { kind: "nothing_written", limit_ms: 30000 },
      });
    });
  });
  const first = await openFill(page);
  await first.getByRole("button", { name: "开始补查" }).click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  await page.evaluate(() => {
    window.fake.disconnect();
    window.fake.release("tasks.start");
  });
  const held = page.getByRole("status").filter({ hasText: "先不能再来一次" });
  await held.getByRole("button", { name: "不查了" }).click();
  await held.getByRole("button", { name: "认了，不查了" }).click();
  await unknownBefore(page, 1);
  const box = await openFill(page);
  const agree = box.getByRole("checkbox", { name: "同意重发这 1 次" });
  await expect(agree).not.toBeChecked();
  const start = box.getByRole("button", { name: "开始补查" });
  await expect(start).toBeDisabled();
  expect(await calls(page, "tasks.start")).toHaveLength(1);
  await agree.check();
  await start.click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(2);
  const [, { params }] = (await calls(page, "tasks.start")) as [any, any];
  expect(params.resend).toEqual(["00000000-0000-4000-8000-000000006028"]);
});

const fillOf = (page: Page) =>
  card(page, "审到一半的审阅").getByRole("button", { name: "补查没查到的" });

test("补查点下去就交出去：换库晚一步，仍只有点的那一笔，不拿换过以后的书库当交的时候的", async ({
  page,
}) => {
  const box = await openFill(page);
  const start = box.getByRole("button", { name: "开始补查" });
  await expect(start).toBeEnabled();
  // 收框以后那一帧扣着，换库插在中间。
  const sentAtOnce = await page.evaluate(async () => {
    const later: FrameRequestCallback[] = [];
    const real = window.requestAnimationFrame;
    window.requestAnimationFrame = (one) => later.push(one);
    const starts = () =>
      window.fake.calls.filter(({ op }) => op.name === "tasks.start").length;
    const go = [...document.querySelectorAll("button")].find(
      (one) => one.textContent === "开始补查",
    )!;
    window.fake.hold("tasks.start");
    // 连点两下。
    go.click();
    go.click();
    await new Promise((done) => setTimeout(done, 100));
    const before = starts();
    window.fake.operation("r", { kind: { name: "backup.restore" } });
    // 等页面收到。
    while (window.app.operations.all.value.length === 0) {
      await new Promise((done) => setTimeout(done, 5));
    }
    window.requestAnimationFrame = real;
    for (const one of later) one(performance.now());
    await new Promise((done) => setTimeout(done, 100));
    return [before, starts()];
  });
  expect(sentAtOnce).toEqual([1, 1]);
  await expect(box).toHaveCount(0);
});

for (const [what, kind, found] of [
  ["恢复了开始以前的备份，没有它了", "backup.restore", false],
  ["合并过备份，查不到", "merge.apply", false],
  ["恢复回来有它、停着", "backup.restore", true],
] as const) {
  test(`补查没有回话，${what}：${found ? "算开始了，说它停下了" : "仍拦着，说可能花过钱，认了才能再补查"}`, async ({
    page,
  }) => {
    await page.evaluate(() => window.fake.hold("tasks.start"));
    const box = await openFill(page);
    await box.getByRole("button", { name: "开始补查" }).click();
    await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
    await page.evaluate((found) => {
      const { fake } = window;
      fake.on("tasks.one", () => {
        const reason = { kind: "task" as const };
        if (!found) throw window.failure({ code: "NOT_FOUND", reason });
        const one = fake.reply("tasks.one", "running");
        const state = "interrupted" as const;
        return { ...one, summary: { ...one.summary, state, plan: null } };
      });
    }, found);
    await swapping(page, true, kind);
    await page.evaluate(() => {
      window.fake.disconnect();
      window.fake.release("tasks.start");
    });
    const notice = page.getByRole("alert");
    const look = notice.getByRole("button", { name: "查一下结果" });
    await expect(look).toBeVisible();
    await page.mouse.move(0, 0);
    const held = page
      .getByRole("status")
      .filter({ hasText: "《桂花巷》（样例作者）：刚才叫 AI 补查没查到的" });
    await expect(held).toContainText("中间又换过书库");
    await expect(held).toContainText("可能已经发出去、花过钱");
    await look.click();
    if (found) {
      await expect(notice).toContainText(
        "查到它开始过。中间恢复或者合并过备份，它现在是“停下了”，到任务页去看。",
      );
      await expect(notice).not.toContainText("进行中");
      await expect(held).toHaveCount(0);
    } else {
      await expect(notice).toContainText(
        "现在的书库里没有这一次，它可能已经发出去、花过钱",
      );
      await expect(page.getByText("补查没有开始")).toHaveCount(0);
      // 刚办完一步，清单上的按钮都要缓一会儿，等它过去再看。
      await page.waitForTimeout(800);
      await expect(fillOf(page)).toBeDisabled();
      await held.getByRole("button", { name: "不查了" }).click();
      await expect(held).toContainText("花两份钱");
      await held.getByRole("button", { name: "认了，不查了" }).click();
      await expect(fillOf(page)).toBeEnabled();
    }
    expect(await calls(page, "tasks.start")).toHaveLength(1);
  });
}

test("重发没有回话、查不成：不能再交第二笔，取消照常；认了“不查了”才能再重发", async ({
  page,
}) => {
  const one = card(page, "不知道结果的审阅");
  const again = one.getByRole("button", { name: "看说明，再决定重发" });
  // 这本书手里没有作者、没有书号：只写书名。
  await page.evaluate(() => {
    const { book } = window.app.session("first" as never)!;
    book.set({ ...book.value, authors: [] });
    window.fake.hold("tasks.change");
  });
  await resend(page)();
  await expect.poll(() => calls(page, "tasks.change")).toHaveLength(1);
  const listed = await page.evaluate(() => {
    const { fake } = window;
    const before = fake.reply("tasks.preview", "sent_before_and_unknown");
    fake.disconnect();
    fake.release("tasks.change");
    fake.on("tasks.sends", () => {
      throw window.failure({
        code: "TIMED_OUT",
        reason: { kind: "nothing_written", limit_ms: 30000 },
      });
    });
    return before.unknown.slice(0, 1);
  });
  const notice = page.getByRole("alert");
  const look = notice.getByRole("button", { name: "查一下结果" });
  await expect(look).toBeVisible();
  await page.mouse.move(0, 0);
  await look.click();
  await expect(notice).toContainText("刚才查过，没有查出来");
  // 刚办完一步，清单上的按钮都要缓一会儿，等它过去再看。
  await page.waitForTimeout(800);
  await expect(again).toBeDisabled();
  await expect(one.getByRole("button", { name: "取消任务" })).toBeEnabled();
  const held = page.getByRole("status").filter({
    hasText:
      "《桂花巷》：刚才叫 AI 重发“不知道结果的审阅”里结果不明的那几次，有没有发出去还没查清",
  });
  await notice.getByRole("button", { name: "知道了" }).click();
  await page.evaluate(() => window.app.go({ page: "settings" }));
  await page.evaluate(() => window.app.go({ page: "tasks" }));
  await held.getByRole("button", { name: "查一下" }).click();
  await expect(held).toContainText("刚才查过，没有查出来");
  await expect(again).toBeDisabled();
  await held.getByRole("button", { name: "不查了" }).click();
  await expect(held).toContainText("它可能已经发出去了");
  await expect(held).toContainText("花两份钱");
  await held.getByRole("button", { name: "认了，不查了" }).click();
  await expect(held).toHaveCount(0);
  await expect(look).toHaveCount(0);
  expect(await calls(page, "tasks.change")).toHaveLength(1);
  await page.evaluate((items) => {
    window.fake.on("tasks.sends", () => ({
      items,
      unreadable: [],
      next: null,
    }));
  }, listed);
  await again.click();
  const go = dialog(page).getByRole("button", { name: /看过了，重发/ });
  // 上回那次可能已经发出去了，另外勾了才能交。
  await expect(go).toBeDisabled();
  await dialog(page).getByRole("checkbox").check();
  await go.click();
  await expect.poll(() => calls(page, "tasks.change")).toHaveLength(2);
});

test("重发没有回话，查到那几次还没处理：放开，能再重发", async ({ page }) => {
  const notice = await loseThenLook(page, "不知道结果的审阅", resend(page));
  await expect(notice).toContainText("还有几次结果不明");
  await expect(
    page.getByRole("status").filter({ hasText: "还没查清" }),
  ).toHaveCount(0);
  await expect(
    card(page, "不知道结果的审阅").getByRole("button", {
      name: "看说明，再决定重发",
    }),
  ).toBeEnabled();
  await onlyOnce(page);
});

for (const done of [false, true]) {
  test(`补查框开着时${done ? "换过书库" : "正在换书库"}：不开始，说清楚；换好了，同意重发的旧勾不算，重新看过、勾了才开始`, async ({
    page,
  }) => {
    await unknownBefore(page, 1);
    const box = await openFill(page);
    const agree = box.getByRole("checkbox");
    await agree.check();
    const start = box.getByRole("button", { name: "开始补查" });
    if (!done) {
      await swapping(page, false);
      await start.click();
      await page.waitForTimeout(300);
      await expect(box.getByRole("alert")).toContainText("正在恢复备份");
      await expect(agree).toBeChecked();
    }
    await swapping(page, true);
    await expect(agree).not.toBeChecked();
    await expect(start).toBeDisabled();
    await agree.check();
    await start.click();
    await expect(box.getByRole("alert")).toContainText(
      "中间恢复或者合并过备份，AI 没有开始",
    );
    expect(await calls(page, "tasks.start")).toEqual([]);
    await expect(agree).toBeChecked();
    await start.click();
    await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  });
}

/** 三个确认框，各先选好、到最后那一下以前。返回那一下的按钮。 */
const ASKED = {
  重发: async (page: Page) => {
    await card(page, "不知道结果的审阅")
      .getByRole("button", { name: "看说明，再决定重发" })
      .click();
    return dialog(page).getByRole("button", { name: /看过了，重发/ });
  },
  换线路: async (page: Page) => {
    const box = await openSwitch(page);
    await box.getByRole("radio", { name: /sample-other/ }).check();
    return box.getByRole("button", { name: "改用它" });
  },
  取消: async (page: Page) => {
    await card(page, "在做的审阅")
      .getByRole("button", { name: "取消任务" })
      .click();
    return dialog(page).getByRole("button", { name: "取消任务" });
  },
};
const LOOKED_AGAIN = /我重新看过了/;

for (const what of ["重发", "换线路", "取消"] as const) {
  test(`${what}的框开着时正在恢复备份，接着换过了：两次都不交，说清楚；照现在的重新认过才交`, async ({
    page,
  }) => {
    const go = await ASKED[what](page);
    await expect(go).toBeEnabled();
    const box = dialog(page);
    await swapping(page, false);
    await go.click();
    await expect(box.getByRole("alert")).toContainText("正在恢复备份");
    await swapping(page, true);
    await go.click();
    await expect(box.getByRole("alert")).toContainText(
      "中间恢复或者合并过备份，没有",
    );
    expect(await calls(page, "tasks.change")).toEqual([]);
    if (what === "换线路") {
      await expect(box.getByRole("radio", { checked: true })).toHaveCount(1);
    }
    await expect(go).toBeDisabled();
    await box.getByRole("checkbox", { name: LOOKED_AGAIN }).check();
    await go.click();
    await expect.poll(() => calls(page, "tasks.change")).toHaveLength(1);
  });

  test(`${what}的框开着时刚重新接上、还没判准：不交`, async ({ page }) => {
    const go = await ASKED[what](page);
    await expect(go).toBeEnabled();
    const before = await page.evaluate(() => {
      const { calls } = window.fake;
      window.fake.hold("system.status");
      window.fake.disconnect();
      return calls.filter(({ op }) => op.name === "system.status").length;
    });
    await expect
      .poll(async () => (await calls(page, "system.status")).length)
      .toBeGreaterThan(before);
    await go.click();
    await expect(dialog(page).getByRole("alert")).toContainText("刚刚重新接上");
    expect(await calls(page, "tasks.change")).toEqual([]);
    await page.evaluate(() => window.fake.release("system.status"));
    await expect(async () => {
      await go.click({ timeout: 500 });
      expect(await calls(page, "tasks.change")).toHaveLength(1);
    }).toPass({ timeout: 5000 });
  });
}

test("重发的框开着时换过书库：照现在的书库重新列，旧库的编号不交；没问回来以前不能认", async ({
  page,
}) => {
  const go = await ASKED.重发(page);
  await expect(go).toBeEnabled();
  await page.evaluate(() => {
    window.handled = ["00000000-0000-4000-8000-000000006028"];
  });
  await swapping(page, true);
  await go.click();
  const box = dialog(page);
  await expect(box.getByRole("alert")).toContainText("没有重发");
  await expect(box.getByRole("listitem")).toHaveCount(1);
  await box.getByRole("checkbox", { name: LOOKED_AGAIN }).check();
  await box.getByRole("button", { name: "看过了，重发这 1 次" }).click();
  await expect.poll(() => calls(page, "tasks.change")).toHaveLength(1);
  const [sent] = await calls(page, "tasks.change");
  expect(sent!.params.change.attempts).toEqual(["second-send"]);
});

test("换线路的框开着时换过书库：还剩几步、能不能换，都照现在的任务说", async ({
  page,
}) => {
  const go = await ASKED.换线路(page);
  await expect(go).toBeEnabled();
  const box = dialog(page);
  await page.evaluate(() => {
    window.tasks = window.tasks.map((one) =>
      one.task === ("quota" as never)
        ? { ...one, steps: { done: 1, total: 88 } }
        : one,
    );
  });
  await swapping(page, true);
  await go.click();
  await expect(box).toContainText("还没做的 87 步");
  await expect(go).toBeDisabled();
  // 换上来的又是另一个样子：已经不能换了。
  await page.evaluate(() => {
    window.tasks = window.tasks.map((one) =>
      one.task === ("quota" as never) ? { ...one, actions: [] } : one,
    );
    window.fake.disconnect();
  });
  await expect(box).toContainText("现在换不了");
  await box.getByRole("checkbox", { name: LOOKED_AGAIN }).check();
  await expect(go).toBeDisabled();
  expect(await calls(page, "tasks.change")).toEqual([]);
});

test("取消的框开着时换过书库，恢复回来的早就停下了：照现在的说，不能拿旧确认取消", async ({
  page,
}) => {
  const go = await ASKED.取消(page);
  await page.evaluate(() => {
    window.tasks = window.tasks.map((one) =>
      one.task === ("running" as never)
        ? { ...one, state: "cancelled" as const, actions: [] }
        : one,
    );
  });
  await swapping(page, true);
  await expect(dialog(page)).toContainText("它现在是“已取消”，用不着取消了");
  await expect(go).toBeDisabled();
  expect(await calls(page, "tasks.change")).toEqual([]);
});

for (const [what, how] of [
  ["命中一条、同一页另有一条读不出来", "lost"],
  ["头一页命中一条、后一页没读成", "cut"],
  ["头一页命中一条、后一页的版本不一样", "moved"],
] as const) {
  test(`查重发时${what}：不算查清，仍占着，能再查`, async ({ page }) => {
    const act = async () => {
      await resend(page)();
      await page.evaluate((how) => {
        const { fake } = window;
        const [one] = fake.reply("tasks.sends", "every_outcome").items;
        const first = {
          ...one!,
          attempt: "00000000-0000-4000-8000-000000006028" as never,
        };
        fake.on("tasks.sends", ({ after }) => {
          if (how === "lost") {
            return { items: [first], unreadable: ["second-send"], next: null };
          }
          if (!after) {
            return { items: [first], unreadable: [], next: "more" as never };
          }
          if (how === "cut") {
            throw window.failure({
              code: "TIMED_OUT",
              reason: { kind: "nothing_written", limit_ms: 30000 },
            });
          }
          return { items: [], unreadable: [], next: null };
        });
        if (how !== "moved") return;
        // 读完头一页，别处又动了一下，通知没有到。
        fake.on("tasks.sends", ({ after }) => {
          if (after) return { items: [], unreadable: [], next: null };
          setTimeout(() => fake.change("tasks", "first", false), 0);
          return { items: [first], unreadable: [], next: "more" as never };
        });
      }, how);
    };
    const notice = await loseThenLook(page, "不知道结果的审阅", act);
    await expect(notice).toContainText("刚才查过，没有查出来");
    await expect(notice).not.toContainText("再决定要不要重发");
    const held = page.getByRole("status").filter({ hasText: "还没查清" });
    await expect(held).toHaveCount(1);
    await page.waitForTimeout(800);
    await expect(
      card(page, "不知道结果的审阅").getByRole("button", {
        name: "看说明，再决定重发",
      }),
    ).toBeDisabled();
    await onlyOnce(page);
  });
}

/** 结果不明的有两页。`window.later` 是后一页怎么答。 */
const twoPagesOfSends = (page: Page) =>
  page.evaluate(() => {
    const { fake } = window;
    const [one] = fake.reply("tasks.sends", "every_outcome").items;
    const make = (attempt: string) => ({ ...one!, attempt: attempt as never });
    Object.assign(window, { bad: 1 });
    fake.on("tasks.sends", ({ after }) => {
      if (!after) {
        return { items: [make("a1")], unreadable: [], next: "more" as never };
      }
      const now = window as unknown as { bad: number };
      if (now.bad > 0) {
        now.bad -= 1;
        throw window.failure({
          code: "TIMED_OUT",
          reason: { kind: "nothing_written", limit_ms: 30000 },
        });
      }
      return { items: [make("a2")], unreadable: [], next: null };
    });
  });

test("重发框后一页没读成：“再试一次”问的是那一页，列全了才能确认", async ({
  page,
}) => {
  await twoPagesOfSends(page);
  const go = await ASKED.重发(page);
  const box = dialog(page);
  const again = box.getByRole("button", { name: "再试一次" });
  await expect(again).toBeVisible();
  await expect(go).toBeDisabled();
  const before = await calls(page, "tasks.sends");
  await again.click();
  await expect(box.getByRole("listitem")).toHaveCount(2);
  await expect(again).toHaveCount(0);
  const asked = (await calls(page, "tasks.sends")).slice(before.length);
  expect(asked.map(({ params }) => params.after)).toEqual(["more"]);
  await go.click();
  await expect.poll(() => calls(page, "tasks.change")).toHaveLength(1);
  const [sent] = await calls(page, "tasks.change");
  expect(sent!.params.change.attempts).toEqual(["a1", "a2"]);
});

test("重发框读后一页的时候变了、通知没有到：自己去核头一页，不一直停在“正在读”", async ({
  page,
}) => {
  await twoPagesOfSends(page);
  await page.evaluate(() => Object.assign(window, { bad: 0 }));
  // 头一页答了以后、后一页答以前，别处动了一下。
  await page.evaluate(() => {
    const { fake } = window;
    const real = fake.calls.push.bind(fake.calls);
    let moved = false;
    fake.calls.push = (...all) => {
      const { op } = all[0]!;
      const later =
        op.name === "tasks.sends" &&
        (op.params as { after: unknown }).after !== null;
      if (later && !moved) {
        moved = true;
        fake.change("tasks", "first", false);
      }
      return real(...all);
    };
  });
  const go = await ASKED.重发(page);
  await expect(dialog(page).getByRole("listitem")).toHaveCount(2);
  await expect(go).toBeEnabled();
});

test("查补查的时候中间换了书库：旧答复不当成现在的样子，在换上来的库里再查一次才说", async ({
  page,
}) => {
  await page.evaluate(() => window.fake.hold("tasks.start"));
  const box = await openFill(page);
  await box.getByRole("button", { name: "开始补查" }).click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  await page.evaluate(() => {
    const { fake } = window;
    fake.on("tasks.one", () => fake.reply("tasks.one", "running"));
    fake.disconnect();
    fake.release("tasks.start");
  });
  const notice = page.getByRole("alert");
  const look = notice.getByRole("button", { name: "查一下结果" });
  await expect(look).toBeVisible();
  await page.mouse.move(0, 0);
  const before = (await calls(page, "tasks.one")).length;
  await page.evaluate(() => window.fake.hold("tasks.one", { answered: true }));
  await look.click();
  await expect
    .poll(async () => (await calls(page, "tasks.one")).length)
    .toBeGreaterThan(before);
  // 旧库答了“正在做”，还在路上。换上来的库里它早就停下了。
  await page.evaluate(() => {
    const { fake } = window;
    fake.on("tasks.one", () => {
      const one = fake.reply("tasks.one", "running");
      const state = "interrupted" as const;
      return { ...one, summary: { ...one.summary, state, plan: null } };
    });
  });
  await swapping(page, true);
  await page.evaluate(() => window.fake.release("tasks.one"));
  await expect(notice).toContainText("它现在是“停下了”");
  await expect(notice).not.toContainText("正在做");
  expect(await calls(page, "tasks.start")).toHaveLength(1);
});

test("两本书名一样、都补查没查清：条目和“不查了”的再问一遍都带手里有的作者、书号", async ({
  page,
}) => {
  await page.evaluate(() => {
    const { fake, app } = window;
    const [one, two] = fake.books.map(({ summary }) => summary);
    const known = app.session(one!.id)!.book;
    known.set({ ...known.value, authors: ["林知远"] });
    two!.authors = [];
    two!.info = { ...one!.info, number: "Q-207" };
    app.open(two!, "manuscript");
    const [gaps] = window.tasks;
    window.tasks = [
      {
        ...gaps!,
        task: "gaps-2" as never,
        book: "second" as never,
        manuscript: "second-manuscript" as never,
        title: "另一本的审阅",
      },
      ...window.tasks,
    ];
  });
  await page.evaluate(() => window.app.go({ page: "tasks" }));
  await page.evaluate(() => window.fake.change("tasks", null));
  for (const title of ["审到一半的审阅", "另一本的审阅"]) {
    const nth = title === "另一本的审阅" ? 2 : 1;
    await page.evaluate(() => window.fake.hold("tasks.start"));
    await card(page, title)
      .getByRole("button", { name: "补查没查到的" })
      .click();
    await dialog(page).getByRole("button", { name: "开始补查" }).click();
    await expect.poll(() => calls(page, "tasks.start")).toHaveLength(nth);
    await page.evaluate(() => {
      window.fake.on("tasks.one", () => {
        throw window.failure({
          code: "TIMED_OUT",
          reason: { kind: "nothing_written", limit_ms: 30000 },
        });
      });
      window.fake.disconnect();
      window.fake.release("tasks.start");
    });
    await expect(
      page.getByRole("status").filter({ hasText: "还没查清" }),
    ).toHaveCount(nth);
  }
  const held = page.getByRole("status").filter({ hasText: "还没查清" });
  await expect(held.filter({ hasText: "《桂花巷》（林知远）" })).toHaveCount(1);
  const that = held.filter({ hasText: "《桂花巷》（书号 Q-207）" });
  await expect(that).toHaveCount(1);
  await that.getByRole("button", { name: "不查了" }).click();
  await expect(page.locator(".ai7-tasks")).toContainText(
    "《桂花巷》（书号 Q-207）：叫 AI 补查没查到的的那一次，不查了吗",
  );
});

/** 换库的事正做着，断开又接上，没有等到结束的通知。`then` 是重新接上以后状态里怎么说它。 */
const cutWhileSwapping = async (
  page: Page,
  name: "backup.restore" | "merge.apply",
  then: "gone" | "cancelled",
) => {
  await swapping(page, false, name);
  await page.evaluate(
    ([name, then]) => {
      const { fake } = window;
      fake.on("tasks.one", () => {
        const reason = { kind: "task" as const };
        throw window.failure({ code: "NOT_FOUND", reason });
      });
      fake.hold("system.status");
      fake.disconnect();
      fake.release("tasks.start");
      if (then === "cancelled") {
        const status = { state: "running" as const };
        fake.operation("r", { kind: { name }, status });
      }
    },
    [name, then] as const,
  );
  await expect(
    page.getByRole("alert").getByRole("button", { name: "查一下结果" }),
  ).toBeVisible();
  await page.evaluate(() => window.fake.release("system.status"));
  await expect
    .poll(() => page.evaluate(() => window.app.operations.judged.value))
    .toBe(true);
};

for (const name of ["backup.restore", "merge.apply"] as const) {
  test(`补查没有回话，${name} 做到一半断开重接、没等到它说做完：可能换过书库，不说没有开始，仍占着`, async ({
    page,
  }) => {
    await page.evaluate(() => window.fake.hold("tasks.start"));
    const box = await openFill(page);
    await box.getByRole("button", { name: "开始补查" }).click();
    await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
    await cutWhileSwapping(page, name, "gone");
    await page.mouse.move(0, 0);
    const notice = page.getByRole("alert");
    await notice.getByRole("button", { name: "查一下结果" }).click();
    await expect(notice).toContainText("它可能已经发出去、花过钱");
    await expect(page.getByText("补查没有开始")).toHaveCount(0);
    await page.waitForTimeout(800);
    await expect(fillOf(page)).toBeDisabled();
    expect(await calls(page, "tasks.start")).toHaveLength(1);
  });
}

test("补查没有回话，恢复做到一半断开重接，接上还在做、后来取消了：没有换过书库，查得清没有开始", async ({
  page,
}) => {
  await page.evaluate(() => window.fake.hold("tasks.start"));
  const box = await openFill(page);
  await box.getByRole("button", { name: "开始补查" }).click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  await cutWhileSwapping(page, "backup.restore", "cancelled");
  await swapIs(page, { state: "ended", end: { result: "cancelled" } });
  await page.mouse.move(0, 0);
  const notice = page.getByRole("alert");
  await notice.getByRole("button", { name: "查一下结果" }).click();
  await expect(notice).toContainText("补查没有开始");
  await expect(fillOf(page)).toBeEnabled();
});

/** 重发交出去，服务也说不准发没发。 */
const loseResend = async (page: Page) => {
  await page.evaluate(() =>
    window.fake.on("tasks.change", () => {
      throw window.failure({
        code: "OUTCOME_UNKNOWN",
        reason: { kind: "no_receipt" },
      });
    }),
  );
  await resend(page)();
  await expect.poll(() => calls(page, "tasks.change")).toHaveLength(1);
  const held = page.getByRole("status").filter({ hasText: "还没查清" });
  await expect(held).toHaveCount(1);
  // 刚办完一步，清单上的按钮都要缓一会儿，等它过去再看。
  await page.waitForTimeout(800);
  return held;
};

test("重发没查清就不查了，再开重发框：说上回那次可能已经发出去，另外勾了才能交", async ({
  page,
}) => {
  const held = await loseResend(page);
  await held.getByRole("button", { name: "不查了" }).click();
  await held.getByRole("button", { name: "认了，不查了" }).click();
  const go = await ASKED.重发(page);
  const box = dialog(page);
  await expect(box).toContainText(
    "上回叫它重发的那一次，有没有发出去没查清，可能已经发出去了",
  );
  await expect(go).toBeDisabled();
  await box.getByRole("checkbox", { name: "同意重发这 2 次" }).check();
  await go.click();
  await expect.poll(() => calls(page, "tasks.change")).toHaveLength(2);
});

test("重发没查清，另一个任务的补查带着其中一次：先不让交，框里能查、能不查了；没带的不拦", async ({
  page,
}) => {
  await loseResend(page);
  await unknownBefore(page, 1);
  const box = await openFill(page);
  const start = box.getByRole("button", { name: "开始补查" });
  await box.getByRole("checkbox").check();
  await expect(start).toBeDisabled();
  const inBox = box.getByRole("status");
  await expect(inBox).toContainText("重发“不知道结果的审阅”里结果不明的那几次");
  await inBox.getByRole("button", { name: "不查了" }).click();
  await inBox.getByRole("button", { name: "认了，不查了" }).click();
  // 那一次里也有它：以前勾的不算了。
  await expect(box.getByRole("checkbox")).not.toBeChecked();
  await expect(start).toBeDisabled();
  await box.getByRole("checkbox").check();
  await start.click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
});

test("重发没查清，补查没有带那几次：照常能补查", async ({ page }) => {
  await loseResend(page);
  const box = await openFill(page);
  await box.getByRole("button", { name: "开始补查" }).click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
});

test("补查带着的那一次没查清：别的任务重发同一次，也先不让交", async ({
  page,
}) => {
  await unknownBefore(page, 1);
  await page.evaluate(() =>
    window.fake.on("tasks.start", () => {
      throw window.failure({
        code: "OUTCOME_UNKNOWN",
        reason: { kind: "no_receipt" },
      });
    }),
  );
  const box = await openFill(page);
  await box.getByRole("checkbox").check();
  await box.getByRole("button", { name: "开始补查" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "还没查清" }),
  ).toHaveCount(1);
  await page.waitForTimeout(800);
  const go = await ASKED.重发(page);
  await expect(dialog(page).getByRole("listitem")).toHaveCount(2);
  await expect(go).toBeDisabled();
  await expect(dialog(page).getByRole("status")).toContainText(
    "补查没查到的，有没有开始还没查清",
  );
  expect(await calls(page, "tasks.change")).toEqual([]);
});

const MAY_PAY_AGAIN =
  "这是从备份恢复的任务。备份以后已经做过的步骤可能会重新发送，再算一次钱。还要继续吗？";

/** 清单里那个停下的任务。`why` 空着是平常停下的。结果不明的一次也没有。 */
const stoppedTask = async (page: Page, why: TaskSummary["why"]) => {
  await page.evaluate((why) => {
    const base = window.tasks.find((one) => one.task === "unknown")!;
    window.tasks = [
      {
        ...base,
        task: "stopped" as never,
        title: "停下的审阅",
        why,
        unknown: 0,
        actions: ["continue", "cancel"],
      },
    ];
    window.fake.change("tasks", null);
  }, why);
  return card(page, "停下的审阅").getByRole("button", { name: "接着做" });
};

test("从备份恢复回来的任务点接着做：结果不明的是零也先问；说不继续就不交，认了只交一次", async ({
  page,
}) => {
  const goOn = await stoppedTask(page, { kind: "restored" });
  await expect(card(page, "停下的审阅")).toContainText(
    "备份以后做过的可能会重新发送，再算一次钱",
  );
  await goOn.click();
  const box = dialog(page);
  await expect(box).toContainText(MAY_PAY_AGAIN);
  await box.getByRole("button", { name: "先不继续" }).click();
  await expect(box).toHaveCount(0);
  await goOn.click();
  await page.keyboard.press("Escape");
  await expect(box).toHaveCount(0);
  expect(await calls(page, "tasks.change")).toEqual([]);
  await goOn.click();
  await box.getByRole("button", { name: "看过了，继续" }).dblclick();
  await expect.poll(() => calls(page, "tasks.change")).toHaveLength(1);
  await page.waitForTimeout(300);
  const all = await calls(page, "tasks.change");
  expect(all.map(({ params }) => params.change)).toEqual([
    { kind: "continue", saw_restored: true },
  ]);
});

test("平常停下的点接着做：不问，当场交", async ({ page }) => {
  const goOn = await stoppedTask(page, { kind: "service_down" });
  await goOn.click();
  await expect.poll(() => calls(page, "tasks.change")).toHaveLength(1);
  await expect(dialog(page)).toHaveCount(0);
  const [only] = await calls(page, "tasks.change");
  expect(only!.params.change).toEqual({ kind: "continue" });
});

test("问要不要继续的时候换过书库：不交，说清楚；照现在的重新认过才交", async ({
  page,
}) => {
  const goOn = await stoppedTask(page, { kind: "restored" });
  await goOn.click();
  const box = dialog(page);
  const sure = box.getByRole("button", { name: "看过了，继续" });
  await expect(sure).toBeEnabled();
  await swapping(page, false);
  await sure.click();
  await expect(box.getByRole("alert")).toContainText("正在恢复备份");
  await swapping(page, true);
  await sure.click();
  await expect(box.getByRole("alert")).toContainText(
    "中间恢复或者合并过备份，没有继续",
  );
  expect(await calls(page, "tasks.change")).toEqual([]);
  await expect(sure).toBeDisabled();
  await box.getByRole("checkbox", { name: LOOKED_AGAIN }).check();
  await sure.click();
  await expect.poll(() => calls(page, "tasks.change")).toHaveLength(1);
});

test("问要不要继续的时候任务变了：要重新认；已经不能继续的，说现在怎样", async ({
  page,
}) => {
  const goOn = await stoppedTask(page, { kind: "restored" });
  await goOn.click();
  const box = dialog(page);
  const sure = box.getByRole("button", { name: "看过了，继续" });
  await expect(sure).toBeEnabled();
  const move = (more: Partial<TaskSummary>) =>
    page.evaluate((more) => {
      const [one] = window.tasks;
      window.tasks = [{ ...one!, ...more, changed_at: one!.changed_at + 1 }];
      window.fake.change("tasks", null);
      window.fake.change("tasks", "first");
    }, more);
  await move({ steps: { done: 3, total: 9 } });
  await expect(sure).toBeDisabled();
  await box.getByRole("checkbox", { name: LOOKED_AGAIN }).check();
  await expect(sure).toBeEnabled();
  await move({ state: "cancelled", actions: [] });
  await expect(box).toContainText("它现在是“已取消”，不用再继续了");
  await box.getByRole("checkbox", { name: LOOKED_AGAIN }).check();
  await expect(sure).toBeDisabled();
  expect(await calls(page, "tasks.change")).toEqual([]);
});

test("换过书库、清单还没重读回来：手里写着平常停下的，也先读任务，恢复回来的照样问", async ({
  page,
}) => {
  const goOn = await stoppedTask(page, { kind: "service_down" });
  await expect(goOn).toBeEnabled();
  await page.evaluate(() => {
    window.fake.hold("tasks.page");
    window.tasks = window.tasks.map((one) => ({
      ...one,
      why: { kind: "restored" as const },
    }));
  });
  await swapping(page, true);
  await goOn.click();
  await expect(dialog(page)).toContainText(MAY_PAY_AGAIN);
  expect(await calls(page, "tasks.change")).toEqual([]);
});

test("从备份恢复的任务换线路：不说“做好的不重做”，说可能再算一次钱", async ({
  page,
}) => {
  await page.evaluate(() => {
    window.tasks = window.tasks.map((one) =>
      one.task === ("quota" as never)
        ? { ...one, why: { kind: "restored" as const } }
        : one,
    );
    window.fake.change("tasks", null);
  });
  await expect(card(page, "等额度的审阅")).toContainText("从备份恢复");
  const box = await openSwitch(page);
  await expect(box).toContainText("备份以后做过的可能会重新发送，再算一次钱");
  await expect(box).not.toContainText("不重做");
});

// ---- 恢复回来的缺口，和换过书库以后照什么定

const SEND_AGAIN = "备份以后做过的可能会重新发送，再算一次钱";
const KNOWN = /知道了，还是要开始/;
const start = (page: Page) =>
  dialog(page).getByRole("button", { name: "开始补查" });

for (const [how, why, restored] of [
  ["任务是恢复回来的", { kind: "restored" }, undefined],
  ["预览说有三处恢复回来的", { kind: "bad_answer" }, 3],
] as const) {
  test(`补查，${how}：先说可能再算一次钱，不勾不能开始，勾了带着记号交`, async ({
    page,
  }) => {
    await page.evaluate(
      ([why, restored]) => {
        const { fake } = window;
        const sample = fake.reply("tasks.preview", "restored_and_unfinished");
        const { restored: _, ...rest } = sample;
        fake.on("tasks.preview", () => ({
          ...rest,
          unknown: [],
          ...(restored !== undefined && { restored }),
        }));
        window.tasks = window.tasks.map((one) =>
          one.task === ("gaps" as never) ? { ...one, why } : one,
        );
        fake.change("tasks", null);
      },
      [why, restored] as const,
    );
    if (why.kind === "restored") {
      await expect(card(page, "审到一半的审阅")).toContainText(SEND_AGAIN);
    }
    const box = await openFill(page);
    await expect(box).toContainText(SEND_AGAIN);
    await expect(box).not.toContainText("不重做");
    await expect(start(page)).toBeDisabled();
    const known = box.getByRole("checkbox", { name: KNOWN });
    await known.check();
    await known.uncheck();
    await expect(start(page)).toBeDisabled();
    expect(await calls(page, "tasks.start")).toEqual([]);
    await known.check();
    await start(page).click();
    await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
    const [only] = await calls(page, "tasks.start");
    expect(only!.params).toMatchObject({ saw_restored: true, resend: [] });
  });
}

test("补查普通的缺口：不多问，也不带恢复的记号", async ({ page }) => {
  const box = await openFill(page);
  await expect(box).toContainText("别的不重做");
  await expect(box.getByRole("checkbox")).toHaveCount(0);
  await start(page).click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  const [only] = await calls(page, "tasks.start");
  expect(only!.params).not.toHaveProperty("saw_restored");
});

test("补查交了，服务说里面有恢复回来的没认过：再摆出来问，勾了才再交", async ({
  page,
}) => {
  await page.evaluate(() => {
    const { fake } = window;
    fake.on("tasks.start", ({ saw_restored }) => {
      if (!saw_restored) {
        throw fake.refusal("TASK_REFUSED", "restored_unconfirmed");
      }
    });
  });
  const box = await openFill(page);
  await start(page).click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  await expect(box).toContainText(SEND_AGAIN);
  await expect(start(page)).toBeDisabled();
  await box.getByRole("checkbox", { name: KNOWN }).check();
  await start(page).click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(2);
  const [, second] = await calls(page, "tasks.start");
  expect(second!.params.saw_restored).toBe(true);
});

type Read =
  | "tasks.preview"
  | "tasks.one"
  | "tasks.sends"
  | "settings.read"
  | "settings.providers";

interface Decides {
  title: string;
  /** 清单里点哪个钮打开，框里最后点的是哪个。 */
  opens: string;
  go: string | RegExp;
  /** 照哪几份读取定。 */
  reads: Read[];
  sends: "tasks.start" | "tasks.change";
  arrange?: (page: Page) => Promise<unknown>;
  /** 点最后那一下以前要选的。 */
  pick?: (page: Page) => Promise<unknown>;
}

/** 动手以前要照着看的几个框。 */
const DECIDES: Record<string, Decides> = {
  补查: {
    title: "审到一半的审阅",
    opens: "补查没查到的",
    go: "开始补查",
    reads: [
      "tasks.preview",
      "tasks.one",
      "settings.read",
      "settings.providers",
    ],
    sends: "tasks.start",
  },
  重发: {
    title: "不知道结果的审阅",
    opens: "看说明，再决定重发",
    go: /看过了，重发/,
    reads: ["tasks.sends", "tasks.one", "settings.read", "settings.providers"],
    sends: "tasks.change",
  },
  换线路: {
    title: "等额度的审阅",
    opens: "改用别的模型",
    go: "改用它",
    pick: (page) =>
      dialog(page)
        .getByRole("radio", { name: /sample-other/ })
        .check(),
    reads: ["tasks.one", "settings.read", "settings.providers"],
    sends: "tasks.change",
  },
  取消: {
    title: "在做的审阅",
    opens: "取消任务",
    go: "取消任务",
    reads: ["tasks.one"],
    sends: "tasks.change",
  },
  继续: {
    title: "停下的审阅",
    opens: "接着做",
    go: "看过了，继续",
    arrange: (page) => stoppedTask(page, { kind: "restored" }),
    reads: ["tasks.one"],
    sends: "tasks.change",
  },
};

const openTo = async (page: Page, { title, opens, go }: Decides) => {
  await card(page, title)
    .getByRole("button", { name: opens, exact: true })
    .click();
  return dialog(page).getByRole("button", { name: go });
};

/** 钮是灰的，“重新看过了”也勾不了，硬点也不交。 */
const cannotYet = async (page: Page, go: Locator, { sends }: Decides) => {
  await expect(go).toBeDisabled();
  await expect(dialog(page)).toContainText(
    // 重发的清单自己写着读到哪里。
    /照现在的重新读过才能定|正在读…|再试一次/,
  );
  const again = dialog(page).getByRole("checkbox", { name: LOOKED_AGAIN });
  if (await again.isVisible()) await expect(again).toBeDisabled();
  await go.evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
  });
  await page.waitForTimeout(200);
  expect(await calls(page, sends)).toEqual([]);
};

/** 照新读到的认了，交得出去一次。开着的时候换的库，头一下只说清楚。 */
const decides = async (page: Page, go: Locator, { sends, pick }: Decides) => {
  await pick?.(page);
  await expect(async () => {
    if ((await calls(page, sends)).length === 1) return;
    const again = dialog(page).getByRole("checkbox", { name: LOOKED_AGAIN });
    if (await again.isVisible()) await again.check({ timeout: 500 });
    await go.click({ timeout: 500 });
    expect(await calls(page, sends)).toHaveLength(1);
  }).toPass({ timeout: 6000 });
};

for (const [what, one] of Object.entries(DECIDES)) {
  test.describe(`换过书库以后，${what}照什么定`, () => {
    test.beforeEach(async ({ page }) => {
      await one.arrange?.(page);
    });

    for (const read of one.reads) {
      test(`框开着时换的，${read} 还没重新读回来：钮是灰的；读回来了才行`, async ({
        page,
      }) => {
        const go = await openTo(page, one);
        await one.pick?.(page);
        await expect(go).toBeEnabled();
        await page.evaluate((read) => window.fake.hold(read), read);
        await swapping(page, true);
        await cannotYet(page, go, one);
        await page.evaluate((read) => window.fake.release(read), read);
        await decides(page, go, one);
      });

      test(`换过才打开框，${read} 没读成：不拿以前读到的顶，有“再试一次”；读成了才行`, async ({
        page,
      }) => {
        // 换库以前开过一次，那几份都读到过。
        const go = await openTo(page, one);
        await one.pick?.(page);
        await expect(go).toBeEnabled();
        await page.keyboard.press("Escape");
        await expect(dialog(page)).toHaveCount(0);
        await page.evaluate((read) => window.brokenReads.push(read), read);
        await swapping(page, true);
        await openTo(page, one);
        const retry = dialog(page).getByRole("button", { name: "再试一次" });
        await expect(retry).toBeVisible();
        await cannotYet(page, go, one);
        await page.evaluate(() => (window.brokenReads = []));
        await retry.click();
        await expect(retry).toHaveCount(0);
        await decides(page, go, one);
      });

      test(`换库以前问的 ${read} 晚到：不算数，等换过以后问的`, async ({
        page,
      }) => {
        const asked = async () => (await calls(page, read)).length;
        const before = await asked();
        const late = () =>
          page.evaluate(
            (read) => window.fake.hold(read, { answered: true }),
            read,
          );
        // 这两份没有通知会叫它重读：头一次问的就扣在路上。
        const once = read === "tasks.preview" || read === "settings.providers";
        if (once) await late();
        // 这几个框换库以前不读任务，是旁边开着的详情在读。
        if (read === "tasks.one" && ["补查", "重发", "取消"].includes(what)) {
          await card(page, one.title)
            .getByRole("button", { name: "详情和用量" })
            .click();
          await expect.poll(asked).toBeGreaterThan(before);
        }
        const go = await openTo(page, one);
        if (!once) {
          await one.pick?.(page);
          await expect(go).toBeEnabled();
          await late();
          const opened = await asked();
          await page.evaluate(() => {
            window.fake.change("tasks", "first");
            window.fake.change("settings", null);
          });
          await expect.poll(asked).toBeGreaterThan(opened);
        } else await expect.poll(asked).toBeGreaterThan(before);
        // 换好的通知先到，旧的回话跟着到；换过以后问的还没有回。
        await page.evaluate((read) => {
          const { fake } = window;
          fake.operation("r", {
            kind: { name: "backup.restore" },
            status: { state: "ended", end: { result: "succeeded" } },
          });
          fake.release(read);
          fake.hold(read);
        }, read);
        await swapping(page, true);
        await cannotYet(page, go, one);
        await page.evaluate((read) => window.fake.release(read), read);
        await decides(page, go, one);
      });
    }
  });
}

test("换过一次书库、读到现在的了，补查框开着时又换一次：再重新读过才能定", async ({
  page,
}) => {
  await swapping(page, true);
  await openFill(page);
  await expect(start(page)).toBeEnabled();
  await page.evaluate(() => {
    window.fake.hold("tasks.preview");
    window.fake.operation("again", {
      kind: { name: "merge.apply" },
      status: { state: "ended", end: { result: "succeeded" } },
    });
  });
  await cannotYet(page, start(page), DECIDES["补查"]!);
  await page.evaluate(() => window.fake.release("tasks.preview"));
  await decides(page, start(page), DECIDES["补查"]!);
});

test("补查的框开着时换过书库，换上来的范围和线路都变了：头一下只说清楚，照新的看过才交", async ({
  page,
}) => {
  const box = await openFill(page);
  await expect(box).toContainText("没查到的 2 处");
  await page.evaluate(() => {
    const { fake } = window;
    const now = fake.reply("tasks.preview", "first_review");
    const [other] = now.others;
    fake.on("tasks.preview", () => ({
      ...now,
      routes: now.routes.map((one) => ({ ...one, route: other! })),
      review: { ...now.review!, major: false, gaps: 7 },
    }));
  });
  await swapping(page, true);
  await expect(box).toContainText("没查到的 7 处");
  await expect(box.getByRole("list", { name: "这一次用的模型" })).toContainText(
    "sample-other",
  );
  await start(page).click();
  await expect(box.getByRole("alert")).toContainText("AI 没有开始");
  expect(await calls(page, "tasks.start")).toEqual([]);
  await start(page).click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
});

/** 等额度的那一个，点“现在就继续”。换过书库以后，清单还没有重读回来。 */
const nowAfterSwap = async (page: Page, now: Partial<TaskSummary>) => {
  await page.evaluate((now) => {
    window.fake.hold("tasks.page");
    window.tasks = window.tasks.map((one) =>
      one.task === ("quota" as never) ? { ...one, ...now } : one,
    );
  }, now);
  await swapping(page, true);
  await card(page, "等额度的审阅")
    .getByRole("button", { name: "现在就继续" })
    .click();
};
const planOf = (plan: string): Partial<TaskSummary> => ({
  plan: {
    plan: plan as never,
    state: "scheduled",
    why: null,
    window: "session",
    resets_at: 4_000_000_000,
    continue_at: 4_000_000_060,
    rescheduled: 0,
  },
});

test("换过书库点现在就继续，还是那一次计划：照它交", async ({ page }) => {
  await nowAfterSwap(page, {});
  await expect.poll(() => calls(page, "tasks.change")).toHaveLength(1);
  const [only] = await calls(page, "tasks.change");
  expect(only!.params.change).toEqual({
    kind: "continue_now",
    plan: "plan-1",
  });
});

for (const [what, now, says] of [
  ["换了一次计划", planOf("plan-2"), "照现在的样子再选"],
  [
    "只剩普通的接着做",
    { plan: null, actions: ["continue", "cancel"] },
    "照现在的样子再选",
  ],
  [
    "是恢复回来的，只剩普通的接着做",
    { plan: null, actions: ["continue", "cancel"], why: { kind: "restored" } },
    "照现在的样子再选",
  ],
  ["已经取消了", { state: "cancelled", actions: [] }, "不用再继续了"],
] as [string, Partial<TaskSummary>, string][]) {
  test(`换过书库点现在就继续，${what}：不交，说清楚`, async ({ page }) => {
    await nowAfterSwap(page, now);
    await expect(
      page.getByRole("alert").filter({ hasText: says }),
    ).toBeVisible();
    await expect(dialog(page)).toHaveCount(0);
    await page.waitForTimeout(300);
    expect(await calls(page, "tasks.change")).toEqual([]);
  });
}

test("恢复回来的点现在就继续：先问；问着的时候换了一次计划，不能照旧的交", async ({
  page,
}) => {
  const put = (more: Partial<TaskSummary>) =>
    page.evaluate((more) => {
      window.tasks = window.tasks.map((one) =>
        one.task === ("quota" as never) ? { ...one, ...more } : one,
      );
      window.fake.change("tasks", null);
      window.fake.change("tasks", "first");
    }, more);
  await put({ why: { kind: "restored" } });
  const row = card(page, "等额度的审阅");
  await expect(row).toContainText("从备份恢复");
  await row.getByRole("button", { name: "现在就继续" }).click();
  const box = dialog(page);
  await expect(box).toContainText(MAY_PAY_AGAIN);
  const sure = box.getByRole("button", { name: "看过了，继续" });
  await expect(sure).toBeEnabled();
  await put(planOf("plan-2"));
  await expect(box).toContainText("和刚才点的不一样了");
  await expect(sure).toBeDisabled();
  await box.getByRole("checkbox", { name: LOOKED_AGAIN }).check();
  await expect(sure).toBeDisabled();
  expect(await calls(page, "tasks.change")).toEqual([]);
});

test("问要不要继续的时候只有做了几步变了：写着现在的，要重新认", async ({
  page,
}) => {
  await (await stoppedTask(page, { kind: "restored" })).click();
  const box = dialog(page);
  const sure = box.getByRole("button", { name: "看过了，继续" });
  await expect(sure).toBeEnabled();
  await page.evaluate(() => {
    const [one] = window.tasks;
    window.tasks = [{ ...one!, steps: { done: 5, total: 9 } }];
    window.fake.change("tasks", null);
    window.fake.change("tasks", "first");
  });
  await expect(box).toContainText("做了 5/9 步");
  await expect(sure).toBeDisabled();
  await box.getByRole("checkbox", { name: LOOKED_AGAIN }).check();
  await sure.click();
  await expect.poll(() => calls(page, "tasks.change")).toHaveLength(1);
});

test("用量的书目读到一半没读成：再试一次从没读成的那一页接着读，头一页没变也读得齐", async ({
  page,
}) => {
  await page.evaluate(() => {
    const { fake } = window;
    const all = fake.books.map(({ summary }) => summary);
    let cut = true;
    fake.on("library.books", ({ after }) => {
      if (!after) {
        return {
          items: all.slice(0, 1),
          unreadable: [],
          next: "more" as never,
        };
      }
      if (cut) {
        cut = false;
        throw window.failure({
          code: "TIMED_OUT",
          reason: { kind: "nothing_written", limit_ms: 30000 },
        });
      }
      return { items: all.slice(1), unreadable: [], next: null };
    });
    fake.change("catalog", null);
  });
  const book = group(page, "用量");
  const retry = book.getByRole("button", { name: "再试一次" });
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect(book.getByRole("option")).toHaveCount(
    await page.evaluate(() => window.fake.books.length),
  );
  // 外壳另读一份最近打开过的，不算。
  const pages = (await calls(page, "library.books")).flatMap(({ params }) =>
    params.order === "title" ? [params.after] : [],
  );
  expect(pages.slice(-2)).toEqual(["more", "more"]);
});

/** 补查的预览：里面有恢复回来的，也有结果不明的，两种勾都摆得出来。 */
interface Look {
  gaps: number;
  restored: number;
  /** 用的是哪一条：照设置，还是换成了另一条。 */
  other: boolean;
  attempts: string[];
}
const LOOK: Look = {
  gaps: 2,
  restored: 1,
  other: false,
  attempts: ["send-1"],
};
const looks = (page: Page, look: Partial<Look> = {}) =>
  page.evaluate(
    (look) => {
      const { fake } = window;
      const now = fake.reply("tasks.preview", "sent_before_and_unknown");
      const [other] = now.others;
      const [sent] = now.unknown;
      fake.on("tasks.preview", () => ({
        ...now,
        review: { ...now.review!, major: false, gaps: look.gaps },
        restored: look.restored,
        routes: look.other
          ? now.routes.map((one) => ({ ...one, route: other! }))
          : now.routes,
        unknown: look.attempts.map((attempt) => ({
          ...sent!,
          attempt: attempt as never,
        })),
      }));
    },
    { ...LOOK, ...look },
  );
const ticks = (page: Page) => [
  dialog(page).getByRole("checkbox", { name: KNOWN }),
  dialog(page).getByRole("checkbox", { name: /同意重发这/ }),
];
/** 硬点也打不上勾，摆不出来的更不用说；钮也是灰的。 */
const cannotTick = async (page: Page) => {
  await expect(start(page)).toBeDisabled();
  for (const tick of ticks(page)) {
    if ((await tick.count()) === 0) continue;
    await expect(tick).toBeDisabled();
    await tick.evaluate((box: HTMLInputElement) => box.click());
    await expect(tick).not.toBeChecked();
  }
};

for (const [read, how] of [
  ["tasks.preview", "还没读回来"],
  ["tasks.preview", "没读成"],
  ["tasks.one", "还没读回来"],
  ["settings.read", "还没读回来"],
  ["settings.read", "没读成"],
  ["settings.providers", "还没读回来"],
] as const) {
  test(`补查的框开着时换过书库，${read} ${how}：两种勾都打不上；读准了照眼前的勾`, async ({
    page,
  }) => {
    await looks(page);
    const box = await openFill(page);
    await expect(ticks(page)[0]!).toBeEnabled();
    await looks(page, { gaps: 7, other: true });
    if (how === "没读成") {
      await page.evaluate((read) => window.brokenReads.push(read), read);
    } else await page.evaluate((read) => window.fake.hold(read), read);
    await swapping(page, true);
    await expect(box).toContainText("照现在的重新读过才能定");
    await cannotTick(page);
    if (how === "没读成") {
      // 真的没读成了再放开：放早了，正在路上的那一次会读成。
      const retry = box.getByRole("button", { name: "再试一次" });
      await expect(retry).toBeVisible();
      await page.evaluate(() => (window.brokenReads = []));
      await retry.click();
    } else await page.evaluate((read) => window.fake.release(read), read);
    await expect(box).toContainText("没查到的 7 处");
    for (const tick of ticks(page)) {
      await expect(tick).not.toBeChecked();
      await expect(start(page)).toBeDisabled();
      await tick.check();
    }
    await start(page).click();
    await expect(box.getByRole("alert")).toContainText("AI 没有开始");
    expect(await calls(page, "tasks.start")).toEqual([]);
    await start(page).click();
    await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  });
}

for (const [what, look] of [
  ["什么也没变", {}],
  ["范围变了", { gaps: 7 }],
  ["线路变了", { other: true }],
  ["恢复的处数变了", { restored: 3 }],
  ["尝试号变了", { attempts: ["send-2"] }],
] as [string, Partial<Look>][]) {
  test(`补查的框勾好了，去别的页再回来，${what}：${what === "什么也没变" ? "勾还在" : "两种勾都不算了"}`, async ({
    page,
  }) => {
    await looks(page);
    await openFill(page);
    for (const tick of ticks(page)) await tick.check();
    await expect(start(page)).toBeEnabled();
    await looks(page, look);
    const before = (await calls(page, "tasks.preview")).length;
    await page.evaluate(() => window.app.go({ page: "settings" }));
    await expect(dialog(page)).toHaveCount(0);
    await page.evaluate(() => window.app.go({ page: "tasks" }));
    await expect
      .poll(async () => (await calls(page, "tasks.preview")).length)
      .toBeGreaterThan(before);
    for (const tick of ticks(page)) {
      await expect(tick).toBeEnabled();
      await expect(tick).toBeChecked({
        checked: what === "什么也没变",
      });
    }
  });
}

test("补查勾好了又改用别的模型：线路变了，两种勾都要重新打", async ({
  page,
}) => {
  await looks(page);
  const box = await openFill(page);
  for (const tick of ticks(page)) await tick.check();
  await box.getByRole("combobox").selectOption({ index: 1 });
  for (const tick of ticks(page)) await expect(tick).not.toBeChecked();
  await expect(start(page)).toBeDisabled();
});

for (const how of ["还没读回来", "没读成"] as const) {
  test(`补查交了，服务说有恢复回来的没认过，重新问的预览${how}：不拿上回的顶，不能勾也不能交；读成了照新的问`, async ({
    page,
  }) => {
    await page.evaluate((how) => {
      const { fake } = window;
      fake.on("tasks.start", ({ saw_restored }) => {
        if (saw_restored) return;
        // 拒的那一刻起，预览读不到了。
        if (how === "没读成") window.brokenReads.push("tasks.preview");
        else fake.hold("tasks.preview");
        throw fake.refusal("TASK_REFUSED", "restored_unconfirmed");
      });
    }, how);
    const box = await openFill(page);
    await expect(box).toContainText("没查到的 2 处");
    await looks(page, { gaps: 7, other: true, attempts: [] });
    await start(page).click();
    await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
    await expect(box).toHaveCount(1);
    if (how === "没读成") {
      await expect(box.getByRole("button", { name: "再试一次" })).toBeVisible();
    } else await expect(box).toContainText("正在看要做多少");
    await expect(box).not.toContainText("没查到的 2 处");
    await cannotTick(page);
    expect(await calls(page, "tasks.start")).toHaveLength(1);
    if (how === "没读成") {
      await page.evaluate(() => (window.brokenReads = []));
      await box.getByRole("button", { name: "再试一次" }).click();
    } else await page.evaluate(() => window.fake.release("tasks.preview"));
    await expect(box).toContainText("没查到的 7 处");
    await expect(start(page)).toBeDisabled();
    await ticks(page)[0]!.check();
    await start(page).click();
    await expect.poll(() => calls(page, "tasks.start")).toHaveLength(2);
    const [, second] = await calls(page, "tasks.start");
    expect(second!.params.saw_restored).toBe(true);
  });
}

/** 按住回车不放，键盘自己一下接一下地重复。 */
const holdEnter = async (page: Page) => {
  for (let nth = 0; nth < 6; nth += 1) {
    await page.keyboard.down("Enter");
    await page.waitForTimeout(40);
  }
  await page.keyboard.up("Enter");
};

for (const how of ["还没读回来", "没读成"] as const) {
  test(`补查的框开着、预览${how}，服务重启了：接上以后自己重问，不用再点`, async ({
    page,
  }) => {
    await page.evaluate((how) => {
      if (how === "没读成") window.brokenReads.push("tasks.preview");
      else window.fake.hold("tasks.preview");
    }, how);
    const box = await openFill(page);
    await cannotTick(page);
    if (how === "没读成") {
      await expect(box.getByRole("button", { name: "再试一次" })).toBeVisible();
    }
    await looks(page, { gaps: 7 });
    await page.evaluate(() => {
      window.fake.disconnect();
      window.brokenReads = [];
      window.fake.release("tasks.preview");
    });
    await expect(box).toContainText("没查到的 7 处");
    await expect(ticks(page)[0]!).toBeEnabled();
  });
}

for (const reread of [false, true]) {
  test(`补查选了“只这一次改用”，交了被拒、框又摆出来：选的还在，再交用的还是它${reread ? "；稿件改动很大的，怎么办照旧要自己选" : ""}`, async ({
    page,
  }) => {
    await page.evaluate((major) => {
      const { fake } = window;
      const now = fake.reply("tasks.preview", "sent_before_and_unknown");
      fake.on("tasks.preview", () => ({
        ...now,
        review: { ...now.review!, major },
        unknown: [],
      }));
      fake.on("tasks.start", ({ saw_restored }) => {
        if (saw_restored) return;
        throw fake.refusal("TASK_REFUSED", "restored_unconfirmed");
      });
    }, reread);
    const box = await openFill(page);
    const pick = box.getByRole("combobox");
    await pick.selectOption({ index: 1 });
    const chosen = await pick.inputValue();
    const used = await box.getByLabel("这一次用的模型").innerText();
    const book = box.getByRole("radio", { name: "重新通读全书" });
    if (reread) await book.check();
    await start(page).click();
    await expect(ticks(page)[0]!).toBeEnabled();
    await expect(pick).toHaveValue(chosen);
    expect(await box.getByLabel("这一次用的模型").innerText()).toBe(used);
    if (reread) await book.check();
    await ticks(page)[0]!.check();
    await start(page).click();
    await expect.poll(() => calls(page, "tasks.start")).toHaveLength(2);
    const [first, second] = await calls(page, "tasks.start");
    expect(first!.params.routes.length).toBeGreaterThan(0);
    expect(second!.params.routes).toEqual(first!.params.routes);
    expect(second!.params.request).toEqual(first!.params.request);
  });
}

for (const swapped of [true, false]) {
  test(`${swapped ? "换过书库以后，" : ""}重发框读后一页时清单变了、没有通知：自己重头读齐，不停在“正在读”`, async ({
    page,
  }) => {
    await twoPagesOfSends(page);
    await page.evaluate(() => Object.assign(window, { bad: 0 }));
    if (swapped) await swapping(page, true);
    await page.evaluate(() => {
      const { fake } = window;
      const real = fake.calls.push.bind(fake.calls);
      let moved = false;
      fake.calls.push = (...all) => {
        const { op } = all[0]!;
        const later = op.name === "tasks.sends" && !!op.params.after;
        if (later && !moved) {
          moved = true;
          fake.change("tasks", "first", false);
        }
        return real(...all);
      };
    });
    const go = await ASKED.重发(page);
    await expect(go).toBeEnabled();
    await expect(dialog(page).getByRole("listitem")).toHaveCount(2);
    await expect(dialog(page)).not.toContainText("正在读");
    // 头一页重问过，后一页也重问了一次；读齐了就不再问。
    const pages = async () =>
      (await calls(page, "tasks.sends")).map(({ params }) => params.after);
    const asked = await pages();
    expect(asked.filter((after) => after)).toHaveLength(2);
    expect(asked.slice(-2)).toEqual([null, "more"]);
    await page.waitForTimeout(300);
    expect(await pages()).toEqual(asked);
  });
}

for (const what of ["重发", "取消", "换线路"] as const) {
  test(`${what}的框开着时换过书库，在钮上按住回车：没认的一次也不交，认过的只交一次`, async ({
    page,
  }) => {
    const go = await ASKED[what](page);
    await swapping(page, true);
    await expect(go).toBeEnabled();
    await go.focus();
    await holdEnter(page);
    await page.waitForTimeout(200);
    await expect(dialog(page).getByRole("alert")).toBeFocused();
    expect(await calls(page, "tasks.change")).toEqual([]);
    await dialog(page).getByRole("checkbox", { name: LOOKED_AGAIN }).check();
    await go.focus();
    await holdEnter(page);
    await onlyOnce(page);
  });
}

test("补查的框开着时换过书库，在开始钮上按住回车：只说清楚，不接着交", async ({
  page,
}) => {
  const box = await openFill(page);
  await swapping(page, true);
  await expect(start(page)).toBeEnabled();
  await start(page).focus();
  await holdEnter(page);
  await expect(box.getByRole("alert")).toBeFocused();
  await page.waitForTimeout(200);
  expect(await calls(page, "tasks.start")).toEqual([]);
  await start(page).click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
});

// ---- 一次勾只管一次交：变回来也要重新勾

const tickBoth = async (page: Page) => {
  for (const tick of ticks(page)) {
    await expect(tick).not.toBeChecked();
    await tick.check();
  }
  await expect(start(page)).toBeEnabled();
};
const noneTicked = async (page: Page) => {
  for (const tick of ticks(page)) await expect(tick).not.toBeChecked();
  await expect(start(page)).toBeDisabled();
};
/** 服务重启，预览重读回来。 */
const restart = async (page: Page) => {
  const before = (await calls(page, "tasks.preview")).length;
  await page.evaluate(() => window.fake.disconnect());
  await expect
    .poll(async () => (await calls(page, "tasks.preview")).length)
    .toBeGreaterThan(before);
  await expect(ticks(page)[0]!).toBeEnabled();
};

test("补查勾好了，改用别的模型又改回照设置：两种勾都不自己回来，重新勾完只交一次", async ({
  page,
}) => {
  await looks(page);
  const box = await openFill(page);
  await tickBoth(page);
  const pick = box.getByRole("combobox");
  await pick.selectOption({ index: 1 });
  await noneTicked(page);
  await pick.selectOption({ index: 0 });
  await noneTicked(page);
  await start(page).evaluate((button: HTMLButtonElement) => button.click());
  expect(await calls(page, "tasks.start")).toEqual([]);
  await tickBoth(page);
  await start(page).click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
});

test("补查勾好了，以前的结论怎么办改了又改回：两种勾都不自己回来", async ({
  page,
}) => {
  await page.evaluate(() => {
    const { fake } = window;
    const now = fake.reply("tasks.preview", "sent_before_and_unknown");
    fake.on("tasks.preview", () => ({
      ...now,
      review: { ...now.review!, major: true },
      restored: 1,
    }));
  });
  const box = await openFill(page);
  await box.getByRole("radio", { name: "重新通读全书" }).check();
  await tickBoth(page);
  await box.getByRole("radio", { name: /沿用以前的/ }).check();
  await noneTicked(page);
  await box.getByRole("radio", { name: "重新通读全书" }).check();
  await noneTicked(page);
});

test("补查勾好了，要补的从 2 处变成 7 处又变回 2 处：两种勾都不自己回来", async ({
  page,
}) => {
  await looks(page);
  const box = await openFill(page);
  await tickBoth(page);
  await looks(page, { gaps: 7 });
  await restart(page);
  await expect(box).toContainText("没查到的 7 处");
  await noneTicked(page);
  await looks(page);
  await restart(page);
  await expect(box).toContainText("没查到的 2 处");
  await noneTicked(page);
});

test("补查勾好了，服务重启：重读回来以前不能交；读回来一样的，勾还在，直接能交", async ({
  page,
}) => {
  await looks(page);
  const box = await openFill(page);
  await tickBoth(page);
  await page.evaluate(() => window.fake.hold("tasks.preview"));
  const before = (await calls(page, "tasks.preview")).length;
  await page.evaluate(() => window.fake.disconnect());
  await expect
    .poll(async () => (await calls(page, "tasks.preview")).length)
    .toBeGreaterThan(before);
  await expect(start(page)).toBeDisabled();
  await page.evaluate(() => window.fake.release("tasks.preview"));
  for (const tick of ticks(page)) {
    await expect(tick).toBeEnabled();
    await expect(tick).toBeChecked();
  }
  await expect(box).not.toContainText("用的模型设置变了");
  await start(page).click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
});

for (const chosen of [true, false]) {
  for (const [what, change] of [
    ["思考强度", { effort: "low" }],
    ["服务商", { provider: "sample-other-provider" }],
    ["通道", { track: "official_client" }],
  ] as const) {
    test(`补查${chosen ? "选了只这一次改用" : "照设置"}，勾好以后线路只换了${what}：勾不算了，旁边说一句${chosen ? "，再认再交的是换过的" : ""}`, async ({
      page,
    }) => {
      await looks(page);
      const box = await openFill(page);
      const pick = box.getByRole("combobox");
      if (chosen) await pick.selectOption({ index: 1 });
      await tickBoth(page);
      await expect(box).not.toContainText("用的模型设置变了");
      await page.evaluate(
        ({ change, attempt, chosen }) => {
          const { fake } = window;
          const now = fake.reply("tasks.preview", "sent_before_and_unknown");
          const [other] = now.others;
          const [sent] = now.unknown;
          fake.on("tasks.preview", () => ({
            ...now,
            review: { ...now.review!, major: false, gaps: 2 },
            restored: 1,
            unknown: [{ ...sent!, attempt: attempt as never }],
            others: [{ ...other!, ...change }],
            // 选了改用的，照设置的那几条不动：只有选中的那一条变了。
            routes: chosen
              ? now.routes
              : now.routes.map((one) => ({
                  ...one,
                  route: one.route && { ...one.route, ...change },
                })),
          }));
        },
        { change, attempt: LOOK.attempts[0]!, chosen },
      );
      await restart(page);
      await expect(box).toContainText("用的模型设置变了，再看一眼");
      await noneTicked(page);
      await tickBoth(page);
      await start(page).click();
      await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
      const [only] = await calls(page, "tasks.start");
      const { routes } = only!.params;
      expect(routes.length > 0).toBe(chosen);
      for (const { route } of routes) expect(route).toMatchObject(change);
    });
  }
}

test("换线路的框换过书库、重新认过，改选别的又改回：那一勾不自己回来", async ({
  page,
}) => {
  const go = await ASKED.换线路(page);
  await swapping(page, true);
  await expect(go).toBeEnabled();
  await go.click();
  const agree = dialog(page).getByRole("checkbox", { name: LOOKED_AGAIN });
  await agree.check();
  await expect(go).toBeEnabled();
  const radios = dialog(page).getByRole("radio");
  const chosen = dialog(page).getByRole("radio", { name: /sample-other/ });
  expect(await radios.count()).toBeGreaterThan(1);
  await radios.and(page.locator(":not(:checked)")).first().check();
  await expect(agree).not.toBeChecked();
  await chosen.check();
  await expect(agree).not.toBeChecked();
  await expect(go).toBeDisabled();
});

for (const [what, listed] of [
  ["一样的", ["a1", "a2", "a3"]],
  ["换了一次的", ["a1", "a2", "a4"]],
  ["又多一次的", ["a1", "a2", "a3", "a4"]],
] as const) {
  test(`重发框勾好了，没换书库、只重启了服务：新清单读回来以前不能交；读回来${what}，${what === "一样的" ? "勾还在" : "重新勾"}`, async ({
    page,
  }) => {
    await page.evaluate(() => {
      const [one] = window.fake.reply("tasks.sends", "every_outcome").items;
      window.fake.on("tasks.sends", () => ({
        items: (window as unknown as { listed: string[] }).listed.map(
          (attempt) => ({ ...one!, attempt: attempt as never }),
        ),
        unreadable: [],
        next: null,
      }));
      Object.assign(window, { listed: ["a1", "a2"] });
    });
    const go = await ASKED.重发(page);
    const box = dialog(page);
    await expect(box.getByRole("listitem")).toHaveCount(2);
    await expect(go).toBeEnabled();
    await page.evaluate(() => {
      Object.assign(window, { listed: ["a1", "a2", "a3"] });
      window.fake.change("tasks", "first");
    });
    await expect(box.getByRole("listitem")).toHaveCount(3);
    const agree = box.getByRole("checkbox", { name: /这几次我也看过了/ });
    await agree.check();
    await expect(go).toBeEnabled();

    const before = (await calls(page, "tasks.sends")).length;
    await page.evaluate((listed) => {
      Object.assign(window, { listed });
      window.fake.hold("tasks.sends");
      window.fake.disconnect();
    }, listed);
    await expect
      .poll(async () => (await calls(page, "tasks.sends")).length)
      .toBeGreaterThan(before);
    // 外框已经接上新的进程、什么都不等了，只差这一份清单。
    await expect
      .poll(() => page.evaluate(() => window.app.link.value.state))
      .toBe("ready");
    await page.waitForTimeout(200);
    await go.evaluate((button: HTMLButtonElement) => button.click());
    await page.waitForTimeout(100);
    expect(await calls(page, "tasks.change")).toEqual([]);
    await expect(go).toBeDisabled();
    // 旧的清单照样摆着看。
    await expect(box.getByRole("listitem")).toHaveCount(3);

    await page.evaluate(() => window.fake.release("tasks.sends"));
    await expect(box.getByRole("listitem")).toHaveCount(listed.length);
    await expect(agree).toBeEnabled();
    if (what !== "一样的") {
      await expect(agree).not.toBeChecked();
      await expect(go).toBeDisabled();
      await agree.check();
    }
    await expect(agree).toBeChecked();
    await go.click();
    await expect.poll(() => calls(page, "tasks.change")).toHaveLength(1);
    const [only] = await calls(page, "tasks.change");
    expect(only!.params.change).toEqual({ kind: "resend", attempts: listed });
  });
}

/** 补查的框，稿件改动很大。照“重新通读”算的，比沿用多一处恢复、多用一档。 */
const bigFill = async (page: Page, forgets = false) => {
  await page.evaluate((forgets) => {
    const { fake } = window;
    const now = fake.reply("tasks.preview", "sent_before_and_unknown");
    Object.assign(window, { major: true });
    fake.on("tasks.preview", ({ request }) => {
      if (request.kind !== "review") throw new Error("不是审阅");
      const book = request.reread === "book";
      const { major } = window as unknown as { major: boolean };
      return {
        ...now,
        routes: book ? now.routes : now.routes.slice(0, 1),
        restored: book ? 2 : 1,
        review: {
          ...now.review!,
          gaps: book ? 9 : 2,
          major: major && !(forgets && request.reread !== "reuse"),
        },
      };
    });
  }, forgets);
  const box = await openFill(page);
  const pick = (name: string | RegExp) => box.getByRole("radio", { name });
  return { box, through: pick("重新通读全书"), keeping: pick(/沿用以前的/) };
};
const lastAsked = async (page: Page) =>
  (await calls(page, "tasks.preview")).at(-1)!.params.request;

for (const forgets of [false, true]) {
  test(`补查，稿件改动很大，选了重新通读：框里写的、勾的、交出去的都是它，只交一次${forgets ? "；服务照选好的回答不再说是大改，那一栏也留着" : ""}`, async ({
    page,
  }) => {
    const { box, through } = await bigFill(page, forgets);
    const lines = box.getByLabel("这一次用的模型");
    await expect(box).toContainText("没查到的 2 处");
    await expect(lines).not.toContainText("高档");
    expect(await lastAsked(page)).toMatchObject({ reread: "reuse" });
    await expect(start(page)).toBeDisabled();
    await through.check();
    await expect(box).toContainText("没查到的 9 处");
    await expect(lines).toContainText("高档");
    await expect(box).toContainText("全书再重新通读一遍");
    await expect(through).toBeChecked();
    await tickBoth(page);
    const asked = await lastAsked(page);
    await start(page).click();
    await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
    await expect(box).toHaveCount(0);
    const [only, ...more] = await calls(page, "tasks.start");
    expect(more).toEqual([]);
    expect(only!.params.request).toEqual(asked);
    expect(only!.params.request).toMatchObject({ reread: "book" });
    expect(only!.params.saw_restored).toBe(true);
  });
}

test("补查，稿件改动很大，选了以后重问还没回来：那一栏留着，焦点不丢，不能开始；读回来还要勾", async ({
  page,
}) => {
  const { box, through } = await bigFill(page);
  for (const one of ticks(page)) await one.check();
  await page.evaluate(() => window.fake.hold("tasks.preview"));
  await through.evaluate((one) => {
    const seen = { gone: false };
    Object.assign(window, { column: seen });
    new MutationObserver(() => {
      seen.gone ||= !one.isConnected;
    }).observe(document.body, { childList: true, subtree: true });
  });
  await through.focus();
  await page.keyboard.press("Space");
  await expect.poll(() => lastAsked(page)).toMatchObject({ reread: "book" });
  await expect(through).toBeChecked();
  await expect(through).toBeFocused();
  // 沿用的那一份不顶上来，勾也打不上。
  await expect(box).not.toContainText("没查到的 2 处");
  await expect(box).toContainText("正在看要做多少");
  await cannotTick(page);
  await start(page).evaluate((button: HTMLButtonElement) => button.click());
  await page.evaluate(() => window.fake.release("tasks.preview"));
  await expect(box).toContainText("没查到的 9 处");
  await expect(through).toBeFocused();
  await noneTicked(page);
  expect(
    await page.evaluate(
      () => (window as unknown as { column: { gone: boolean } }).column.gone,
    ),
  ).toBe(false);
  expect(await calls(page, "tasks.start")).toEqual([]);
});

test("补查选了重新通读，重读出来不再是改动很大的：选的作废，不带着交；又成了改动很大的，要重新选", async ({
  page,
}) => {
  const { box, through } = await bigFill(page);
  await through.check();
  await expect(box).toContainText("没查到的 9 处");
  await page.evaluate(() => Object.assign(window, { major: false }));
  await restart(page);
  await expect(through).toHaveCount(0);
  await expect(box).toContainText("没查到的 2 处");
  await page.evaluate(() => Object.assign(window, { major: true }));
  await restart(page);
  await expect(through).toBeVisible();
  await expect(through).not.toBeChecked();
  await page.evaluate(() => Object.assign(window, { major: false }));
  await restart(page);
  await expect(through).toHaveCount(0);
  await tickBoth(page);
  await start(page).click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  expect((await calls(page, "tasks.start"))[0]!.params.request).toMatchObject({
    reread: "reuse",
  });
});

test("补查的框写明没查到的几处，也写明按改动更新、重读、沿用各几章；稿件改动很大时跟着选的变，没读回来不能开始", async ({
  page,
}) => {
  await page.evaluate(() => {
    const { fake } = window;
    const now = fake.reply("tasks.preview", "review_after_a_big_change");
    // 两种问法缺口一样多，章数不一样。
    fake.on("tasks.preview", ({ request }) => {
      const book = request.kind === "review" && request.reread === "book";
      return {
        ...now,
        review: {
          ...now.review!,
          first: false,
          major: true,
          gaps: 2,
          updated: book ? 2 : 1,
          reread: book ? 3 : 2,
          kept: book ? 5 : 7,
        },
      };
    });
  });
  const box = await openFill(page);
  const reused = "按改动更新 1 章，重读 2 章，其余 7 章沿用。";
  const through = "按改动更新 2 章，重读 3 章，其余 5 章沿用。";
  await expect(box).toContainText("没查到的 2 处");
  await expect(box).toContainText(reused);
  await expect(start(page)).toBeDisabled();

  await page.evaluate(() => window.fake.hold("tasks.preview"));
  await box.getByRole("radio", { name: "重新通读全书" }).check();
  await expect(box).not.toContainText(reused);
  await expect(start(page)).toBeDisabled();
  await start(page).evaluate((one: HTMLButtonElement) => one.click());
  await page.evaluate(() => window.fake.release("tasks.preview"));
  await expect(box).toContainText(through);
  await expect(box).toContainText("没查到的 2 处");
  await box.getByRole("radio", { name: /标明没有复核/ }).check();
  await expect(box).toContainText(reused);
  await expect(box).toContainText("没查到的 2 处");
  await box.getByRole("radio", { name: "重新通读全书" }).check();
  await expect(box).toContainText(through);
  await expect(box).toContainText("没查到的 2 处");
  expect(await calls(page, "tasks.start")).toEqual([]);

  await expect(start(page)).toBeEnabled();
  const asked = await lastAsked(page);
  await start(page).click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  await expect(box).toHaveCount(0);
  const [only, ...more] = await calls(page, "tasks.start");
  expect(more).toEqual([]);
  expect(only!.params.request).toEqual(asked);
  expect(only!.params.request).toMatchObject({ reread: "book" });
});

test("补查，服务没说要做多少章：只写没查到的几处，照样能开始", async ({
  page,
}) => {
  await page.evaluate(() => {
    const { fake } = window;
    const now = fake.reply("tasks.preview", "review_after_a_big_change");
    fake.on("tasks.preview", () => ({ ...now, review: null }));
  });
  const box = await openFill(page);
  await expect(box).toContainText(/没查到的 \d+ 处/);
  await expect(box).not.toContainText("按改动更新");
  await start(page).click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
});
