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
  { visit = true } = {},
) {
  await page.addInitScript((which) => {
    window.beforeOpen = (fake) => {
      // 一本书一份，照稿件号分；写的时候照协议核对看到的是哪一版。
      const books = new Map<string, ReturnType<typeof make>>();
      const make = () => ({
        now: fake.reply("brief.read", which),
        rules: fake.reply("rules.book", "empty").items,
      });
      const of = (manuscript: string) => {
        if (!books.has(manuscript)) books.set(manuscript, make());
        return books.get(manuscript)!;
      };
      const bookOf = (manuscript: string) =>
        manuscript.replace("-manuscript", "");
      const check = (manuscript: string, base: number) => {
        const current = fake.version("rules", bookOf(manuscript));
        if (base === current) return;
        throw window.failure(
          {
            code: "EDIT_STALE",
            reason: {
              kind: "rules_changed",
              base: base as never,
              current: current as never,
            },
          },
          { next: "refresh_compare", scope: "window" },
        );
      };
      fake.on("brief.read", ({ manuscript }) => of(manuscript).now);
      fake.on("rules.book", ({ manuscript }) => ({
        items: of(manuscript).rules,
        unreadable: [],
        next: null,
      }));
      fake.on("brief.save", ({ manuscript, base, words }) => {
        check(manuscript, base);
        const { now } = of(manuscript);
        Object.assign(now.brief, words);
        now.saved_at = 1;
      });
      fake.on("brief.set_standard", ({ manuscript, base, standard }) => {
        check(manuscript, base);
        of(manuscript).now.brief.standard = standard;
      });
      fake.on("rules.save", ({ manuscript, base, rules }) => {
        check(manuscript, base);
        const book = of(manuscript);
        for (const rule of rules) {
          const at = book.rules.findIndex((one) => one.id === rule.id);
          if (at < 0) book.rules = [...book.rules, rule];
          else book.rules = book.rules.with(at, rule);
        }
      });
      fake.on("rules.remove", ({ manuscript, base, rules }) => {
        check(manuscript, base);
        const book = of(manuscript);
        book.rules = book.rules.filter((one) => !rules.includes(one.id));
      });
      for (const name of [
        "brief.save",
        "brief.set_standard",
        "rules.save",
        "rules.remove",
      ] as const) {
        fake.touches(name, ({ manuscript }) => [["rules", bookOf(manuscript)]]);
      }
    };
  }, which);
  await page.goto("/tests/support/app.html");
  await expect(page.getByRole("status")).toHaveText("已保存");
  if (!visit) return;
  await page.evaluate(() => window.app.go({ page: "knowledge" }));
  await expect(region(page, "审阅标准")).toBeVisible();
}

/** 从书库打开这本书的稿件。 */
async function openManuscript(page: Page, title: string) {
  await button(page, "书库").click();
  await page
    .getByRole("button", { name: new RegExp(title) })
    .first()
    .click();
  await expect(
    page.getByRole("heading", { name: title, level: 1 }),
  ).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("已保存");
}

const toKnowledge = async (page: Page) => {
  await page.evaluate(() => window.app.go({ page: "knowledge" }));
  await expect(
    page.getByRole("region", { name: "审阅标准", exact: true }),
  ).toBeVisible();
};

const hold = (page: Page, name: "brief.save" | "rules.save") =>
  page.evaluate((name) => window.fake.hold(name), name);
const release = (
  page: Page,
  name: "brief.save" | "rules.save" | "brief.set_standard",
) => page.evaluate((name) => window.fake.release(name), name);
/** 没答就断开，再放行：这一次没有写下。 */
const cut = (page: Page, name: "brief.save" | "rules.save") =>
  page.evaluate((name) => {
    window.fake.disconnect();
    window.fake.release(name);
  }, name);
/** 交出去过的写入号。 */
const writeIds = (page: Page) =>
  page.evaluate(() =>
    window.fake.calls.flatMap((call) =>
      call.mode === "write" ? [call.write_id] : [],
    ),
  );

test("简报哪一项都可以不填；只填一项，别的交空", async ({ page }) => {
  await open(page, "nothing_written");
  await expect(page.getByLabel("哪一本书")).toHaveValue("first");
  await page.getByLabel("作品体裁").fill("散文集");
  await page.getByLabel("作品体裁").press("Enter");
  await expect(region(page, "审阅标准")).toBeVisible();
  await expect(page.getByText("简报存好了。")).toBeVisible();
  const [save] = await sent(page, "brief.save");
  expect(save).toMatchObject({ manuscript: "first-manuscript", base: 1 });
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

// 存的途中、断开以后接着写的字。

test("简报：存的途中接着写的不清掉，不说存好了，下一次交上", async ({
  page,
}) => {
  await open(page, "nothing_written");
  await hold(page, "brief.save");
  await page.getByLabel("作品体裁").fill("散文集");
  await button(page, "保存简报").click();
  await page.getByLabel("作者风格禁区").fill("不要动方言对白");
  await release(page, "brief.save");
  await expect(button(page, "保存简报")).toBeEnabled();
  await expect(page.getByLabel("作者风格禁区")).toHaveValue("不要动方言对白");
  await expect(page.getByText("简报存好了。")).toHaveCount(0);
  await expect(page.getByText("别处改过")).toHaveCount(0);
  await button(page, "保存简报").click();
  await expect(page.getByText("简报存好了。")).toBeVisible();
  const last = (await sent(page, "brief.save")).at(-1)!;
  expect(last.words).toMatchObject({
    genre: "散文集",
    protected_style: "不要动方言对白",
  });
});

test("简报：断开后接着写，查一下结果不清掉；不自动重交", async ({ page }) => {
  await open(page, "nothing_written");
  await hold(page, "brief.save");
  await page.getByLabel("作品体裁").fill("散文集");
  await button(page, "保存简报").click();
  await cut(page, "brief.save");
  await expect(button(page, "查一下结果")).toBeVisible();
  await page.waitForTimeout(200);
  expect(await writeIds(page)).toHaveLength(1);
  await page.getByLabel("作者风格禁区").fill("旧译名照原样");
  await button(page, "查一下结果").click();
  // 答复回来以后再看。
  await expect
    .poll(() => page.evaluate(() => window.fake.receipts.size))
    .toBe(1);
  await page.waitForTimeout(200);
  await expect(button(page, "保存简报")).toBeEnabled();
  await expect(page.getByLabel("作者风格禁区")).toHaveValue("旧译名照原样");
  await expect(page.getByText("简报存好了。")).toHaveCount(0);
  const ids = await writeIds(page);
  expect(ids).toHaveLength(2);
  expect(ids[1]).toBe(ids[0]);
});

test("规则：存的途中接着写的，表单不关，下一次改同一条", async ({ page }) => {
  await open(page, "nothing_written");
  const rules = region(page, "本书规则");
  await button(page, "加一条规则").click();
  await rules.getByLabel("怎样写").fill("对白不加引号");
  await hold(page, "rules.save");
  await button(page, "保存规则").click();
  await rules.getByLabel("依据或说明").fill("作者来信要求");
  await release(page, "rules.save");
  await expect(rules.getByRole("listitem")).toContainText("对白不加引号");
  await expect(rules.getByLabel("依据或说明")).toHaveValue("作者来信要求");
  // 改一条已有的也一样，而且这一版是自己刚存的，不说别处改过。
  await button(page, "保存规则").click();
  await expect(rules.getByRole("form")).toHaveCount(0);
  await rules.getByRole("button", { name: "改", exact: true }).click();
  await rules.getByLabel("主题").fill("对白");
  await hold(page, "rules.save");
  await button(page, "保存规则").click();
  await rules.getByLabel("适用范围").fill("全书");
  await release(page, "rules.save");
  await expect(rules.getByRole("listitem")).toContainText("主题：对白");
  await expect(rules.getByLabel("适用范围")).toHaveValue("全书");
  await expect(rules.getByText("在别处改过")).toHaveCount(0);
  await button(page, "保存规则").click();
  await expect(rules.getByRole("form")).toHaveCount(0);
  await expect(rules.getByRole("listitem")).toHaveCount(1);
  await expect(rules.getByRole("listitem")).toContainText("适用范围：全书");
  const all = await sent(page, "rules.save");
  expect(new Set(all.map((one) => one.rules[0].id)).size).toBe(1);
});

test("规则：断开后接着写，查一下结果不关表单；不自动重交", async ({ page }) => {
  await open(page, "nothing_written");
  const rules = region(page, "本书规则");
  await button(page, "加一条规则").click();
  await rules.getByLabel("怎样写").fill("对白不加引号");
  await hold(page, "rules.save");
  await button(page, "保存规则").click();
  await cut(page, "rules.save");
  await expect(button(page, "查一下结果")).toBeVisible();
  await page.waitForTimeout(200);
  expect(await writeIds(page)).toHaveLength(1);
  await rules.getByLabel("依据或说明").fill("作者来信要求");
  await button(page, "查一下结果").click();
  await expect(rules.getByRole("listitem")).toContainText("对白不加引号");
  await expect(rules.getByLabel("依据或说明")).toHaveValue("作者来信要求");
  const ids = await writeIds(page);
  expect(ids).toHaveLength(2);
  expect(ids[1]).toBe(ids[0]);
});

test("规则：存的途中收起又开了一张，晚到的答复不关掉新的", async ({ page }) => {
  await open(page, "nothing_written");
  const rules = region(page, "本书规则");
  await button(page, "加一条规则").click();
  await rules.getByLabel("怎样写").fill("对白不加引号");
  await hold(page, "rules.save");
  await button(page, "保存规则").click();
  await button(page, "取消").click();
  await button(page, "加一条规则").click();
  await rules.getByLabel("怎样写").fill("数字用汉字");
  await release(page, "rules.save");
  await expect(rules.getByRole("listitem")).toContainText("对白不加引号");
  await page.waitForTimeout(200);
  await expect(rules.getByLabel("怎样写")).toHaveValue("数字用汉字");
});

test("容许的写法：存的途中接着打的字留着", async ({ page }) => {
  await open(page, "only_the_standard");
  const book = region(page, "审阅标准").getByRole("group").first();
  const box = book.getByLabel("再容许一种写法");
  await box.fill("方言词");
  await page.evaluate(() => window.fake.hold("brief.set_standard"));
  await box.press("Enter");
  await box.fill("旧字形");
  await release(page, "brief.set_standard");
  await expect(
    book.getByRole("button", { name: "删去“方言词”" }),
  ).toBeVisible();
  await expect(box).toHaveValue("旧字形");
});

// 写到哪本书。

test("从哪本书的稿件过来就摆哪本：头一次进来、换书再回来", async ({ page }) => {
  await open(page, "nothing_written", { visit: false });
  await openManuscript(page, "渡口");
  await toKnowledge(page);
  const which = page.getByLabel("哪一本书");
  await expect(which).toHaveValue("second");
  await openManuscript(page, "桂花巷");
  await toKnowledge(page);
  await expect(which).toHaveValue("first");
  await openManuscript(page, "渡口");
  await toKnowledge(page);
  await expect(which).toHaveValue("second");
  // 手动挑的，没有再打开过别的书就不动。
  await which.selectOption("first");
  await button(page, "书库").click();
  await toKnowledge(page);
  await expect(which).toHaveValue("first");
  // 回到同一本的稿件再过来，还是照正开着的。
  await openManuscript(page, "渡口");
  await toKnowledge(page);
  await expect(which).toHaveValue("second");
  const genre = page.getByLabel("作品体裁").filter({ visible: true });
  await genre.fill("中篇小说");
  await genre.press("Enter");
  await expect(page.getByText("简报存好了。")).toBeVisible();
  const [save] = await sent(page, "brief.save");
  expect(save).toMatchObject({ manuscript: "second-manuscript", base: 1 });
});

test("页面开着时书目重排：不换书，焦点和字都在；写的落在这一本", async ({
  page,
}) => {
  await open(page, "nothing_written");
  const genre = page.getByLabel("作品体裁").filter({ visible: true });
  await genre.click();
  await genre.pressSequentially("散文");
  await page.evaluate(() => {
    window.fake.books.reverse();
    window.fake.change("catalog", null);
  });
  await expect(page.getByRole("option").first()).toHaveText("渡口");
  await page.keyboard.type("集");
  await expect(genre).toBeFocused();
  await expect(genre).toHaveValue("散文集");
  await expect(page.getByLabel("哪一本书")).toHaveValue("first");
  // 规则和标准写到第二本上，落在第二本。
  await page.getByLabel("哪一本书").selectOption("second");
  const standard = region(page, "审阅标准");
  await standard.getByRole("button", { name: "当代标准" }).click();
  await expect(standard.getByRole("group")).toContainText("你定的");
  await button(page, "加一条规则").click();
  const rules = region(page, "本书规则");
  await rules.getByLabel("怎样写").fill("对白不加引号");
  await button(page, "保存规则").click();
  await expect(rules.getByRole("listitem")).toHaveCount(1);
  for (const name of ["brief.set_standard", "rules.save"]) {
    const [one] = await sent(page, name);
    expect(one.manuscript).toBe("second-manuscript");
    expect(one.base).toBeGreaterThan(0);
  }
});

test("书目分两页：正写着第二页的书，第一页变了字还在", async ({ page }) => {
  await open(page, "nothing_written");
  await page.evaluate(() => {
    const [sample] = window.fake.books;
    const all = Array.from({ length: 230 }, (_, at) => ({
      ...sample!.summary,
      id: `b${at}` as never,
      manuscript: `b${at}-manuscript` as never,
      info: { ...sample!.summary.info, title: `书${at}` },
    }));
    Object.assign(window, { shelf: all });
    // 照真服务：每页 200 本，游标记的是上一页最后一本。
    window.fake.on("library.books", ({ after }) => {
      const from = after ? all.findIndex((one) => one.id === after) + 1 : 0;
      const items = all.slice(from, from + 200);
      const more = from + 200 < all.length;
      return {
        items,
        unreadable: [],
        next: more ? (items.at(-1)!.id as never) : null,
      };
    });
    window.fake.change("catalog", null);
  });
  const which = page.getByLabel("哪一本书");
  await which.selectOption("b220");
  const genre = page.getByLabel("作品体裁").filter({ visible: true });
  await genre.fill("中篇小说");
  await page.evaluate(() => {
    const all = (window as any).shelf as unknown[];
    all.unshift(...all.splice(210, 1));
    window.fake.delay = 100;
    window.fake.change("catalog", null);
  });
  await expect(page.getByRole("option").first()).toHaveText("书210");
  await expect(page.getByRole("option", { name: "书229" })).toBeAttached();
  await expect(which).toHaveValue("b220");
  await expect(genre).toHaveValue("中篇小说");
});

// 带的是看到的那一版。

test("简报在别处改过：这一次不盖掉，摆出来看过再存", async ({ page }) => {
  await open(page, "standard_by_editor");
  await page.getByLabel("当前阶段").fill("三审");
  await page.evaluate(() => {
    const read = window.fake.reply("brief.read", "standard_by_editor");
    read.brief.stage = "付印前";
    window.fake.on("brief.read", () => read);
    window.fake.change("rules", "first");
  });
  await expect(page.getByText("现在存着的是：付印前")).toBeVisible();
  await button(page, "保存简报").click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByLabel("当前阶段")).toHaveValue("三审");
  const [first] = await sent(page, "brief.save");
  expect(first.base).toBe(1);
  await button(page, "保存简报").click();
  await expect.poll(() => sent(page, "brief.save")).toHaveLength(2);
  expect((await sent(page, "brief.save"))[1].base).toBe(2);
});

test("改一条已有的规则：号不变，原来的字都在；别处改过先拦住", async ({
  page,
}) => {
  await open(page, "nothing_written");
  const rules = region(page, "本书规则");
  await button(page, "加一条规则").click();
  await rules.getByLabel("种类").selectOption("word");
  await rules.getByLabel("推荐写法").fill("渡船");
  await rules.getByLabel("不用的写法").fill("摆渡船");
  await rules.getByLabel("依据或说明").fill("作者习惯");
  await button(page, "保存规则").click();
  const one = rules.getByRole("listitem");
  await one.getByRole("button", { name: "停用" }).click();
  await expect(one).toContainText("已停用");
  await expect(one).toContainText("不用：摆渡船");
  await one.getByRole("button", { name: "改", exact: true }).click();
  await expect(rules.getByLabel("种类")).toHaveValue("word");
  await expect(rules.getByLabel("推荐写法")).toHaveValue("渡船");
  await expect(rules.getByLabel("不用的写法")).toHaveValue("摆渡船");
  await expect(rules.getByLabel("依据或说明")).toHaveValue("作者习惯");
  await rules.getByLabel("主题").fill("用词");
  // 别处又把这一条启用了。
  const before = (await sent(page, "rules.save")).at(-1)!.rules[0];
  await page.evaluate((rule) => {
    window.fake.on("rules.book", () => ({
      items: [{ ...rule, enabled: true }],
      unreadable: [],
      next: null,
    }));
    window.fake.change("rules", "first");
  }, before);
  await expect(rules.getByText("在别处改过")).toBeVisible();
  await button(page, "保存规则").click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(rules.getByLabel("主题")).toHaveValue("用词");
  await button(page, "保存规则").click();
  await expect(rules.getByRole("form")).toHaveCount(0);
  const all = await sent(page, "rules.save");
  expect(all).toHaveLength(4);
  expect(new Set(all.map((each) => each.rules[0].id)).size).toBe(1);
  expect(all[3].base).toBeGreaterThan(all[2].base);
});

test("只改某一部分的标准；不用我定的交空", async ({ page }) => {
  await open(page, "only_the_standard");
  const standard = region(page, "审阅标准");
  const part = standard.getByRole("group").nth(1);
  const before = await part.getByRole("radio", { checked: true }).count();
  expect(before).toBe(1);
  await part.getByRole("radio", { checked: false }).first().click();
  await expect(part).toContainText("你定的");
  await expect(standard.getByRole("group").first()).toContainText("AI7 定的");
  const [one] = await sent(page, "brief.set_standard");
  expect(one.manuscript).toBe("first-manuscript");
  expect(one.standard.book.set_by).toBe("ai7");
  expect(one.standard.parts[0].standard.set_by).toBe("editor");
  await button(page, "不用我定的，下次审阅让 AI7 重新判断").click();
  await expect(standard).toContainText("还没有定");
  expect((await sent(page, "brief.set_standard")).at(-1)!.standard).toBeNull();
});

/** 读上几百份别的东西，缓存里没人看的旧读数就被挤掉了（和在书库里一个字一个字地搜书一样）。 */
const crowdOut = (page: Page) =>
  page.evaluate(() => {
    for (let at = 0; at < 250; at++) {
      const params = { search: `${at}`, after: null };
      window.app.cache.watch({ name: "library.people", params }, () => {})();
    }
  });

test("离开很久、读过的被挤掉了：没存的简报和规则还在；重读不成照样说", async ({
  page,
}) => {
  await open(page, "nothing_written");
  await page.getByLabel("作品体裁").fill("没存的简报");
  await button(page, "加一条规则").click();
  const rules = region(page, "本书规则");
  await rules.getByLabel("怎样写").fill("没存的规则");
  const kept = async () => {
    await expect(page.getByLabel("作品体裁")).toHaveValue("没存的简报");
    await expect(rules.getByLabel("怎样写")).toHaveValue("没存的规则");
  };

  await button(page, "书库").click();
  await crowdOut(page);
  await page.evaluate(() => window.fake.hold("brief.read"));
  await page.evaluate(() => window.app.go({ page: "knowledge" }));
  await kept();
  await page.evaluate(() => window.fake.release("brief.read"));
  await kept();

  await button(page, "书库").click();
  await crowdOut(page);
  await page.evaluate(() => {
    for (const name of ["brief.read", "rules.book"] as const) {
      window.fake.on(name, () => {
        throw window.failure({
          code: "STORAGE_FAILED",
          reason: { kind: "disk_low", free_mb: 1, needed_mb: 9 },
        });
      });
    }
  });
  await page.evaluate(() => window.app.go({ page: "knowledge" }));
  await expect(button(page, "再试一次")).toHaveCount(2);
  await kept();
});
