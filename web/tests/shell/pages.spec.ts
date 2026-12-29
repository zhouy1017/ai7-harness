import { expect, type Page, test } from "@playwright/test";

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const status = (page: Page) => page.getByRole("status");
const editor = (page: Page) => page.locator(".ai7-editor:visible");
const scrolled = (page: Page) => page.evaluate(() => Math.round(scrollY));

test.beforeEach(async ({ page }) => {
  await page.goto("/tests/support/app.html");
  await expect(status(page)).toHaveText("已保存");
  // 正文的字体换上以后才量位置。
  await page.evaluate(() => document.fonts.ready);
});

const PAGES: [name: string, go: string[], seen: string][] = [
  ["稿件", [], "院子里的桂花开了一半"],
  ["稿件的批注栏", ["批注"], "跟着正文"],
  ["稿次与版本", ["稿次与版本"], "存为版本"],
  ["交付", ["交付"], "看看会带出去什么"],
  ["书库", ["书库"], "渡口"],
  ["导入新书", ["书库", "导入新书"], "选一个稿件文件"],
  ["设置", ["设置"], "素玉"],
];

for (const [width, height] of [
  [1024, 720],
  [1280, 650],
] as const) {
  test(`${width}×${height} 每一页都走得到，左右不超出`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    // 假服务默认没有版本；答上，右栏才摆得出“存为版本”。
    await page.addInitScript(() => {
      window.beforeOpen = (fake) => {
        const empty = { items: [], unreadable: [], next: null };
        fake.on("versions.list", () => empty);
        fake.on("versions.rounds", () => empty);
      };
    });
    await page.reload();
    await expect(status(page)).toHaveText("已保存");
    for (const [name, go, seen] of PAGES) {
      for (const one of go) await button(page, one).click();
      await expect(page.getByText(seen).locator("visible=true").first(), {
        message: name,
      }).toBeInViewport();
      const { inner, outer } = await page.evaluate(() => ({
        inner: document.documentElement.scrollWidth,
        outer: document.documentElement.clientWidth,
      }));
      expect(inner, name).toBe(outer);
      for (const one of ["书库", "设置"]) {
        await expect(button(page, one)).toBeInViewport({ ratio: 1 });
      }
      if (go.at(-1) !== "设置" && name !== "导入新书") continue;
      await expect(page.locator(".ai7-bar h1")).toHaveText(name);
    }
  });
}

test("书开着时去别的页，回来还是原来的编辑器、选区和位置", async ({ page }) => {
  const root = await editor(page).elementHandle();
  await editor(page).locator("p").nth(120).click();
  await page.keyboard.press("Shift+ArrowRight");
  const top = await scrolled(page);
  expect(top).toBeGreaterThan(1000);
  const chosen = await page.evaluate(() => getSelection()!.toString());

  await button(page, "书库").click();
  expect(await scrolled(page)).toBe(0);
  await button(page, "桂花巷").click();
  expect(await scrolled(page)).toBe(top);
  expect(await root!.evaluate((one) => one.isConnected)).toBe(true);
  await expect(editor(page)).toBeFocused();
  expect(await page.evaluate(() => getSelection()!.toString())).toBe(chosen);
});

test("两本书各有各的编辑器，字不会打到另一本里", async ({ page }) => {
  await button(page, "书库").click();
  await button(page, "渡口").click();
  await expect(page.locator(".ai7-bar h1")).toHaveText("渡口");
  await expect(editor(page).locator("p")).toHaveText([
    "渡口的灯还亮着。",
    "船来了。",
  ]);
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type("夜里，");
  await expect(status(page)).toHaveText("已保存");
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.fake.books.map(({ paragraphs }) => paragraphs[0]!.text),
      ),
    )
    .toEqual([expect.not.stringContaining("夜里"), "夜里，渡口的灯还亮着。"]);
});

test("收起来的稿件不理键盘，也不发请求", async ({ page }) => {
  await editor(page).locator("p").first().click();
  await button(page, "设置").click();
  await expect(page.getByLabel("素玉")).toBeVisible();
  // 画过两帧，稿件收起来了页面已经知道了。
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );
  const asked = await page.evaluate(() => window.fake.calls.length);
  await page.keyboard.type("不该进稿件");
  await page.evaluate(() => {
    window.fake.change("text", "first");
    window.fake.change("marks", "first");
  });
  await page.waitForTimeout(800);
  expect(await page.evaluate(() => window.fake.calls.length)).toBe(asked);
});

test("右栏打开、收起，正在读的那一行不动", async ({ page }) => {
  for (const width of [1280, 1024]) {
    await page.setViewportSize({ width, height: 650 });
    const line = editor(page).locator("p").nth(100);
    await line.evaluate((one) => one.scrollIntoView({ block: "center" }));
    const place = async () => {
      const { y, width } = (await line.boundingBox())!;
      return { y, width };
    };
    const before = await place();
    await button(page, "批注").click();
    await expect(page.getByRole("complementary")).toBeVisible();
    expect(await place()).toEqual(before);
    await button(page, "批注").click();
    await expect(page.getByRole("complementary")).toHaveCount(0);
    expect(await place()).toEqual(before);
  }
});

test("旧版盖住稿件，收走以后还在原处", async ({ page }) => {
  await editor(page).locator("p").nth(120).click();
  const top = await scrolled(page);
  await page.evaluate(() => window.app.current!.cover.set("旧版的内容"));
  await expect(page.getByText("旧版的内容")).toBeInViewport();
  await expect(editor(page)).toHaveCount(0);
  await page.evaluate(() => window.app.current!.cover.set(undefined));
  await expect(editor(page)).toBeFocused();
  expect(await scrolled(page)).toBe(top);
});

test("往上走的光标不会停在标题栏下面", async ({ page }) => {
  await editor(page).locator("p").nth(60).click();
  for (let n = 0; n < 40; n++) await page.keyboard.press("ArrowUp");
  const { caret, covered } = await page.evaluate(() => ({
    caret: getSelection()!.getRangeAt(0).getBoundingClientRect().top,
    covered: document.querySelector(".ai7-tools")!.getBoundingClientRect()
      .bottom,
  }));
  expect(caret).toBeGreaterThanOrEqual(covered);
});

test("提示点掉以后，光标回到稿件，接着打", async ({ page }) => {
  await editor(page).locator("p").first().click();
  // 拖着文字放进稿件，这一版不做。
  await editor(page)
    .locator("p")
    .first()
    .evaluate((paragraph) => {
      const { left, top } = paragraph.getBoundingClientRect();
      const dataTransfer = new DataTransfer();
      dataTransfer.setData("text/plain", "拖来的");
      paragraph.dispatchEvent(
        new DragEvent("drop", {
          dataTransfer,
          clientX: left + 5,
          clientY: top + 5,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  await expect(page.getByRole("alert")).toContainText("稿件没有变");
  await button(page, "知道了").click();
  await expect(page.getByRole("alert")).toBeHidden();
  await expect(editor(page)).toBeFocused();
});

test("打印只有稿件", async ({ page }) => {
  await page.evaluate(() => {
    window.print = () => (document.title = "印过了");
  });
  await button(page, "批注").click();
  await button(page, "打印").click();
  await expect(page).toHaveTitle("印过了");
  await page.emulateMedia({ media: "print" });
  await expect(editor(page).locator("p").first()).toBeVisible();
  for (const one of [
    page.getByRole("navigation").first(),
    page.locator(".ai7-bar"),
    page.getByRole("toolbar"),
    page.getByRole("complementary"),
    status(page),
  ]) {
    await expect(one).toBeHidden();
  }
});

test("外观只有素玉和暖纸，默认素玉，重开还是选过的", async ({ page }) => {
  const color = () =>
    page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const before = await color();
  await button(page, "设置").click();
  await expect(page.getByRole("radio")).toHaveCount(2);
  await expect(page.getByLabel("素玉")).toBeChecked();
  await page.getByLabel("暖纸").check();
  const after = await color();
  expect(after).not.toBe(before);
  await page.reload();
  await expect(status(page)).toHaveText("已保存");
  expect(await color()).toBe(after);
});

test("没有书时到书库，不会停在空白页", async ({ page }) => {
  await page.addInitScript(() => {
    window.beforeOpen = (fake) => fake.books.splice(0);
  });
  await page.reload();
  await expect(page.getByText("还没有书。")).toBeVisible();
  await expect(page.locator(".ai7-bar h1")).toHaveText("书库");
});

test("提示收起来，下面的不往上挪：连点第二下点不到别的按钮", async ({
  page,
}) => {
  for (const at of ["稿件", "书库"]) {
    if (at === "书库") await button(page, "书库").click();
    const below =
      at === "稿件"
        ? page.getByRole("toolbar")
        : page.locator(".ai7-sheet:visible").first();
    const top = async () => (await below.boundingBox())!.y;
    await page.evaluate(() => {
      window.app.fail(
        window.failure({
          code: "STORAGE_FAILED",
          reason: { kind: "nothing_written" },
        }),
      );
      document.title = "没点到";
      // 提示自己的按钮不算。
      const seen = ({ target }: Event) => {
        const hit = target instanceof Element && target.closest("button");
        if (hit && !hit.closest(".ai7-notice")) document.title = "点到别的了";
      };
      // 抢在按钮自己收走提示以前看。
      document.addEventListener("click", seen, { capture: true });
    });
    const notice = page.getByRole("alert");
    await expect(notice).toBeVisible();
    const before = await top();
    await notice.getByRole("button", { name: "知道了" }).dblclick();
    await expect(notice).toBeHidden();
    expect(await top()).toBe(before);
    await expect(page).toHaveTitle("没点到");
  }
  // 换一页就不留空了。
  await button(page, "设置").click();
  const bar = (await page.locator(".ai7-bar").boundingBox())!;
  const sheet = (await page.locator(".ai7-settings").boundingBox())!;
  expect(sheet.y).toBe(bar.y + bar.height);
});

/** 摆一条提示；`outage` 是断开那一处的，压在平常的下面。按过的记在 `window.pressed`。 */
const tell = (page: Page, name: string, at: "notice" | "outage" = "notice") =>
  page.evaluate(
    ([name, at]) => {
      const seen = window as unknown as { pressed: string[] };
      seen.pressed ??= [];
      const store = window.app[at];
      const close = () => {
        seen.pressed.push(name);
        store.set(undefined);
      };
      store.set({ text: `说的是${name}。`, buttons: [["知道了", close]] });
    },
    [name, at] as const,
  );
const pressed = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { pressed: string[] }).pressed ?? [],
  );

/** 真的鼠标在同一处连点两下，隔 40 毫秒，第二下时画面已经换过了。 */
async function twice(page: Page, name: string): Promise<void> {
  const one = page.getByRole("alert").getByRole("button", { name }).first();
  const { x, y, width, height } = (await one.boundingBox())!;
  await page.mouse.click(x + width / 2, y + height / 2);
  await page.waitForTimeout(40);
  await page.mouse.click(x + width / 2, y + height / 2);
}

test("窄窗滚下去以后连点两下“知道了”：第二下不点到后面的按钮", async ({
  page,
}) => {
  await page.setViewportSize({ width: 630, height: 680 });
  await page.evaluate(() => {
    const seen = window as unknown as { printed: string[] };
    seen.printed = [];
    window.print = () => seen.printed.push("打印");
    for (const kind of ["mousedown", "click"]) {
      document.addEventListener(
        kind,
        ({ target }) => {
          const hit = target instanceof Element && target.closest("button");
          if (hit && !hit.closest(".ai7-notice")) {
            seen.printed.push(`${kind} ${hit.textContent}`);
          }
        },
        { capture: true },
      );
    }
    scrollTo(0, 520);
  });
  await expect.poll(() => scrolled(page)).toBeGreaterThan(400);
  // 字的长短不一样，按钮收起来以后底下是工具栏的哪一个也不一样。
  for (const words of ["甲", "甲".repeat(60), "甲".repeat(120)]) {
    await tell(page, words);
    await twice(page, "知道了");
    await expect(page.getByRole("alert")).toBeHidden();
    await page.waitForTimeout(600);
  }
  expect(
    await page.evaluate(
      () => (window as unknown as { printed: string[] }).printed,
    ),
  ).toEqual([]);
  // 过一会儿再点的照常算。
  await editor(page).locator("p").nth(20).click();
  await expect(page.locator(".ProseMirror-focused")).toBeVisible();
});

test("收掉一条、原处露出另一条：第二下不算在后一条上", async ({ page }) => {
  await tell(page, "断开", "outage");
  await tell(page, "失败");
  await twice(page, "知道了");
  await expect(page.getByRole("alert")).toContainText("说的是断开");
  await page.waitForTimeout(600);
  expect(await pressed(page)).toEqual(["失败"]);
  await page.getByRole("alert").getByRole("button").click();
  await expect(page.getByRole("alert")).toBeHidden();
  expect(await pressed(page)).toEqual(["失败", "断开"]);
});

test("几条里收掉一条，别的顶上来：第二下不算在顶上来的那条上", async ({
  page,
}) => {
  await page.evaluate(() => {
    const unknown = () =>
      window.failure({
        code: "OUTCOME_UNKNOWN",
        reason: { kind: "no_receipt" },
      });
    window.app.failAs(unknown(), "头一件还不知道。");
    window.app.failAs(unknown(), "第二件还不知道。");
  });
  const alert = page.getByRole("alert");
  await expect(alert.getByRole("button")).toHaveCount(2);
  await twice(page, "知道了");
  await page.waitForTimeout(600);
  await expect(alert).toContainText("头一件还不知道。");
  await expect(alert).not.toContainText("第二件");
});

/** 摆一条提示，点了头一个按钮就换成后一条，几个按钮；按过哪个记在 `window.pressed`。 */
const tellTwice = (page: Page, first: string, then: string[]) =>
  page.evaluate(
    ([first, then]) => {
      const seen = window as unknown as { pressed: string[] };
      seen.pressed = [];
      const { notice } = window.app;
      const press = (name: string) => () => {
        seen.pressed.push(name);
        notice.set(undefined);
      };
      const next = () => {
        seen.pressed.push("头一条");
        const buttons = then.map(
          (name) => [name, press(name)] satisfies [string, () => void],
        );
        notice.set({ text: "后一条。", buttons });
      };
      notice.set({ text: "头一条。", buttons: [[first, next]] });
    },
    [first, then] as const,
  );

test("按回车换上来的提示，用 Tab 换过按钮再按回车，照做", async ({ page }) => {
  await tellTwice(page, "一处一处选", ["用已保存的", "用我的草稿", "都留下"]);
  const alert = page.getByRole("alert");
  await alert.getByRole("button", { name: "一处一处选" }).focus();
  await page.keyboard.press("Enter");
  await expect(alert).toContainText("后一条");
  const mine = alert.getByRole("button", { name: "用我的草稿" });
  // 原来的按钮没了，从它那里往下数，头一次到第几个各家不一样。
  await page.keyboard.press("Tab");
  if (!(await mine.evaluate((one) => one === document.activeElement))) {
    await page.keyboard.press("Tab");
  }
  await expect(mine).toBeFocused();
  await page.keyboard.press("Enter");
  expect(await pressed(page)).toEqual(["头一条", "用我的草稿"]);
});

test("按住回车不放、没换过按钮就连按两下：后一条不算", async ({ page }) => {
  const alert = page.getByRole("alert");
  for (const held of [true, false]) {
    await tellTwice(page, "知道了", ["知道了"]);
    await alert.getByRole("button", { name: "知道了" }).focus();
    await page.keyboard.down("Enter");
    if (!held) await page.keyboard.up("Enter");
    await expect(alert).toContainText("后一条");
    // 按住的，过了半秒系统才接着发。
    if (held) await page.waitForTimeout(600);
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await page.waitForTimeout(100);
    expect(await pressed(page)).toEqual(["头一条"]);
    await expect(alert).toContainText("后一条");
  }
});

test("点不动的按钮看得出来，指上去也不变样", async ({ page }) => {
  await button(page, "书库").click();
  await button(page, "新建一本书").click();
  const create = button(page, "建这本书");
  const look = () =>
    create.evaluate((one) => {
      const { opacity, cursor, backgroundColor } = getComputedStyle(one);
      return { opacity: Number(opacity), cursor, backgroundColor };
    });
  await expect(create).toBeDisabled();
  const off = await look();
  expect(off.opacity).toBeLessThan(0.7);
  expect(off.cursor).toBe("default");
  await create.hover({ force: true });
  expect(await look()).toEqual(off);
  await page.getByLabel("书名").fill("新来的书");
  await expect(create).toBeEnabled();
  expect((await look()).opacity).toBe(1);
});
