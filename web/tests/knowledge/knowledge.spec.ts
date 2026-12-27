import { expect, type Page, test } from "@playwright/test";

// 本书简报、审阅标准、本书规则。

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const region = (page: Page, name: string) =>
  page.getByRole("region", { name, exact: true });
const sent = (page: Page, name: string) =>
  page.evaluate(
    (name) =>
      window.fake.calls
        .filter((call) => call.op.name === name)
        .map((call) => (call.op as { params?: any }).params),
    name,
  );

async function open(
  page: Page,
  which: "nothing_written" | "standard_by_editor" | "only_the_standard",
) {
  await page.addInitScript((which) => {
    window.beforeOpen = (fake) => {
      const now = fake.reply("brief.read", which);
      let rules = fake.reply("rules.book", "empty").items;
      fake.on("brief.read", () => now);
      fake.on("rules.book", () => ({
        items: rules,
        unreadable: [],
        next: null,
      }));
      fake.on("brief.save", ({ words }) => {
        Object.assign(now.brief, words);
        now.saved_at = 1;
      });
      fake.on("brief.set_standard", ({ standard }) => {
        now.brief.standard = standard;
      });
      fake.on("rules.save", (params) => {
        for (const rule of params.rules) {
          const at = rules.findIndex((one) => one.id === rule.id);
          if (at < 0) rules = [...rules, rule];
          else rules = rules.with(at, rule);
        }
      });
      fake.on("rules.remove", (params) => {
        rules = rules.filter((one) => !params.rules.includes(one.id));
      });
      for (const name of [
        "brief.save",
        "brief.set_standard",
        "rules.save",
        "rules.remove",
      ] as const) {
        fake.touches(name, () => [["rules", "first"]]);
      }
    };
  }, which);
  await page.goto("/tests/support/app.html");
  await expect(page.getByRole("status")).toHaveText("已保存");
  await page.evaluate(() => window.app.go({ page: "knowledge" }));
  await expect(region(page, "审阅标准")).toBeVisible();
}

test("简报哪一项都可以不填；只填一项，别的交空", async ({ page }) => {
  await open(page, "nothing_written");
  await expect(page.getByLabel("哪一本书")).toHaveValue("first");
  await page.getByLabel("作品体裁").fill("散文集");
  await page.getByLabel("作品体裁").press("Enter");
  await expect(region(page, "审阅标准")).toBeVisible();
  await expect(page.getByText("简报存好了。")).toBeVisible();
  const [save] = await sent(page, "brief.save");
  expect(save.words).toEqual({
    genre: "散文集",
    written_period: null,
    story_period: null,
    register: null,
    protected_style: null,
    stage: null,
  });
});

test("没存上：填的留着，说下一步；别处改过的摆出来", async ({ page }) => {
  await open(page, "standard_by_editor");
  await page.evaluate(() =>
    window.fake.on("brief.save", () => {
      throw window.failure({
        code: "STORAGE_FAILED",
        reason: { kind: "disk_low", free_mb: 1, needed_mb: 9 },
      });
    }),
  );
  await page.getByLabel("当前阶段").fill("三审");
  await button(page, "保存简报").click();
  await expect(page.getByRole("alert")).toContainText("清理一下磁盘");
  await expect(page.getByLabel("当前阶段")).toHaveValue("三审");
  await page.evaluate(() => {
    const read = window.fake.reply("brief.read", "standard_by_editor");
    read.brief.stage = "付印前";
    window.fake.on("brief.read", () => read);
    window.fake.change("rules", "first");
  });
  await expect(region(page, "审阅标准")).toBeVisible();
  await expect(page.getByText("现在存着的是：付印前")).toBeVisible();
  await expect(page.getByLabel("当前阶段")).toHaveValue("三审");
});

test("审阅标准：谁定的、依据摆着，不要确认；改了就是编辑的", async ({
  page,
}) => {
  await open(page, "only_the_standard");
  const standard = region(page, "审阅标准");
  const book = standard.getByRole("group", { name: "全书 · AI7 定的" });
  await expect(book).toContainText("通篇用旧译名");
  await expect(book).toContainText("摆渡的人不姓周");
  await expect(standard.getByRole("button", { name: /确认/ })).toHaveCount(0);
  await expect(book.getByRole("radio", { name: "轻度规范" })).toBeChecked();
  await book.getByRole("radio", { name: "当代标准" }).click();
  const mine = standard.getByRole("group", { name: "全书 · 你定的" });
  await expect(mine.getByRole("radio", { name: "当代标准" })).toBeChecked();
  await mine.getByRole("button", { name: "删去“旧译名”" }).click();
  await expect(mine.getByRole("button", { name: /旧译名/ })).toHaveCount(0);
  await mine.getByLabel("再容许一种写法").fill("方言词");
  await mine.getByLabel("再容许一种写法").press("Enter");
  await expect(
    mine.getByRole("button", { name: "删去“方言词”" }),
  ).toBeVisible();
  const last = (await sent(page, "brief.set_standard")).at(-1)!;
  expect(last.standard.book).toMatchObject({
    level: "contemporary",
    allowed: ["“的”“底”并用", "方言词"],
    set_by: "editor",
  });
  // 另外定的部分原样带着。
  expect(last.standard.parts).toHaveLength(2);
  expect(last.standard.parts[0].standard.set_by).toBe("ai7");
});

test("规则：加、停用、删；没存上时字还在", async ({ page }) => {
  await open(page, "nothing_written");
  const rules = region(page, "本书规则");
  await expect(rules).toContainText("还没有规则");
  await button(page, "加一条规则").click();
  await rules.getByLabel("种类").selectOption("word");
  await rules.getByLabel("推荐写法").fill("渡船");
  await rules.getByLabel("不用的写法").fill("摆渡船\n\n渡轮");
  await page.evaluate(() => window.fake.hold("rules.save"));
  await button(page, "保存规则").click();
  await page.evaluate(() => window.fake.disconnect());
  await page.evaluate(() => window.fake.release("rules.save"));
  await expect(button(page, "查一下结果")).toBeVisible();
  await expect(rules.getByLabel("推荐写法")).toHaveValue("渡船");
  await button(page, "查一下结果").click();
  const one = rules.getByRole("listitem", { name: "词表条目：渡船" });
  await expect(one).toContainText("不用：摆渡船、渡轮");
  await expect(rules.getByRole("form")).toHaveCount(0);
  await one.getByRole("button", { name: "停用" }).click();
  await expect(one).toContainText("已停用");
  await one.getByRole("button", { name: "删除" }).click();
  await button(page, "确认删除").click();
  await expect(rules).toContainText("还没有规则");
});

test("换书：各记各的没存的字；别处打开哪本，回来就看哪本", async ({ page }) => {
  await open(page, "nothing_written");
  // 看过的书都留着，只认看得见的那一格。
  const genre = page.getByLabel("作品体裁").filter({ visible: true });
  await genre.fill("小说");
  await page.getByLabel("哪一本书").selectOption("second");
  await expect(genre).toHaveValue("");
  await page.getByLabel("哪一本书").selectOption("first");
  await expect(genre).toHaveValue("小说");
  await page.getByLabel("哪一本书").selectOption("second");
  await button(page, "书库").click();
  await page.getByRole("button", { name: /渡口/ }).first().click();
  await expect(page.getByRole("status")).toHaveText("已保存");
  await page.evaluate(() => window.app.go({ page: "knowledge" }));
  await expect(page.getByLabel("哪一本书")).toHaveValue("second");
});

for (const [width, height] of [
  [1024, 720],
  [1920, 1080],
] as const) {
  test(`${width}×${height}：看得见点得着，不用横着滚`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await open(page, "standard_by_editor");
    await expect(page.getByLabel("作品体裁")).toBeInViewport({ ratio: 1 });
    await page.getByLabel("当前阶段").fill("三审");
    await button(page, "保存简报").click();
    await button(page, "加一条规则").click();
    await button(page, "取消").click();
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth,
      ),
    ).toBe(true);
  });
}
