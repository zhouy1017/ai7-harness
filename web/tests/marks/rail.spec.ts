import { expect, type Page, test } from "@playwright/test";
import { LINE_START } from "../support/keys";
import type { Seed } from "./page";

const status = (page: Page) => page.getByRole("status");
const line = (page: Page, nth: number) =>
  page.locator(".ai7-editor p").nth(nth);
const rail = (page: Page) => page.getByRole("complementary", { name: "批注" });
const list = (page: Page) => rail(page).getByRole("listbox");
const cards = (page: Page) => list(page).getByRole("option");
const card = (page: Page, text: string) =>
  cards(page).filter({ hasText: text });
const marked = (page: Page) => page.locator(".ai7-editor [data-mark]");
const press = (page: Page, name: string) =>
  rail(page).getByRole("button", { name, exact: true });

async function open(page: Page, seeds: Seed[] = []): Promise<void> {
  await page.goto("/tests/marks/page.html");
  await expect(status(page)).toHaveText("已保存");
  await page.getByRole("button", { name: "批注", exact: true }).click();
  await expect(list(page)).toBeAttached();
  if (seeds.length === 0) return;
  await page.evaluate((all) => window.marksService.put(all), seeds);
}

const changes = (page: Page) =>
  page.evaluate(() => window.marksService.changed);
const names = (page: Page) =>
  page.evaluate(() =>
    window.marksService.calls
      .filter(({ mode }) => mode === "write")
      .map(({ op }) => op.name),
  );

const suggestion = (nth: number, to = "丹桂"): Seed => ({
  nth,
  quote: "桂花",
  kind: "suggestion",
  replacement: to,
  body: `第${nth}条建议`,
});
const comment = (nth: number, body = `第${nth}条批注`): Seed => ({
  nth,
  quote: "院子",
  body,
});

test("只画视野附近的标记，滚过去了再画那里的", async ({ page }) => {
  await open(
    page,
    Array.from({ length: 300 }, (_, nth) => comment(nth)),
  );
  await expect(card(page, "第0条批注")).toBeVisible();
  await expect.poll(() => marked(page).count()).toBeGreaterThan(3);
  expect(await marked(page).count()).toBeLessThan(90);
  expect(await cards(page).count()).toBeLessThan(90);
  await line(page, 299).scrollIntoViewIfNeeded();
  await expect(card(page, "第299条批注")).toBeAttached();
  await expect(line(page, 299).locator("[data-mark]")).toHaveText("院子");
  await expect(card(page, "第0条批注")).toHaveCount(0);
  await expect(line(page, 0).locator("[data-mark]")).toHaveCount(0);
});

test("标记照样稿：三种线型，指上去、选中了才铺底；高亮本来就是底色", async ({
  page,
}) => {
  await open(page, [
    comment(1),
    suggestion(2),
    { ...comment(3), kind: "note", body: "第3条备注" },
    { ...comment(4), kind: "highlight" },
  ]);
  const look = (nth: number) =>
    line(page, nth)
      .locator("[data-mark]")
      .evaluate((one) => {
        const { backgroundColor, cursor, ...style } = getComputedStyle(one);
        return {
          filled: backgroundColor !== "rgba(0, 0, 0, 0)",
          line:
            style.textDecorationLine === "none"
              ? "none"
              : style.textDecorationStyle,
          cursor,
        };
      });
  await expect(card(page, "第2条建议")).toBeVisible();
  const cursor = "pointer";
  const lines = { 1: "dashed", 2: "solid", 3: "dotted" };
  for (const [nth, kind] of Object.entries(lines)) {
    const mark = line(page, Number(nth)).locator("[data-mark]");
    const plain = { filled: false, line: kind, cursor };
    expect(await look(Number(nth)), `第 ${nth} 段`).toEqual(plain);
    await mark.hover();
    await expect
      .poll(() => look(Number(nth)))
      .toEqual({ ...plain, filled: true });
    await line(page, 0).hover();
    await expect.poll(() => look(Number(nth))).toEqual(plain);
  }
  expect(await look(4)).toMatchObject({ filled: true, line: "none" });
  await card(page, "第2条建议").click();
  await expect
    .poll(() => look(2))
    .toEqual({ filled: true, line: "solid", cursor });
  expect((await look(1)).filled).toBe(false);
});

test("全书列表只给视野内的段画底色，编辑、撤销和来回滚动后仍对准原字", async ({
  page,
}) => {
  await open(page, [comment(1), comment(299)]);
  await press(page, "全书").click();
  await expect(card(page, "第299条批注")).toBeAttached();
  const here = line(page, 1).locator("[data-mark]");
  const far = line(page, 299).locator("[data-mark]");
  await expect(here).toHaveText("院子");
  await expect(far).toHaveCount(0);
  const before = await line(page, 1).innerText();
  await line(page, 1).click();
  await page.keyboard.press(LINE_START);
  await page.keyboard.type("abc");
  await expect(line(page, 1)).toHaveText("abc" + before);
  await expect(here).toHaveText("院子");
  await expect(status(page)).toHaveText("已保存");

  // 假服务只回放这一次撤销，页面走正常的历史查询和重读。
  await page.evaluate((original) => {
    const service = window.marksService;
    const edit = service.calls.find(
      ({ op }) => op.name === "manuscript.commit_edit",
    );
    if (edit?.op.name !== "manuscript.commit_edit")
      throw new Error("编辑还没有提交");
    const { intent } = edit.op.params;
    service.on("manuscript.history", () => ({
      undo: { intent, kind: "type" as const, at: 1 },
      redo: null,
    }));
    service.on("manuscript.undo", () => {
      service.paragraphs[1]!.text = original;
      const at = service.marks[0]!.position;
      const start = original.indexOf("院子");
      service.marks[0]!.position = { ...at, start, end: start + 2 };
      service.change("text", "book", false);
      service.change("marks", "book");
    });
  }, before);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(line(page, 1)).toHaveText(before);
  await expect(here).toHaveText("院子");
  await line(page, 299).scrollIntoViewIfNeeded();
  await expect(far).toHaveText("院子");
  await expect(here).toHaveCount(0);
  await line(page, 1).scrollIntoViewIfNeeded();
  await expect(here).toHaveText("院子");
  await expect(far).toHaveCount(0);
});

test("接受一条，稿件换了字，卡片和底色一起没了", async ({ page }) => {
  await open(page, [suggestion(1), comment(2)]);
  const one = card(page, "第1条建议");
  await expect(one).toContainText("桂花");
  await expect(one).toContainText("丹桂");
  await one.getByRole("button", { name: "接受", exact: true }).dblclick();
  await expect(line(page, 1)).toContainText("丹桂开了一半");
  await expect(one).toHaveCount(0);
  await expect(line(page, 1).locator("[data-mark]")).toHaveCount(0);
  // 点两下也只交一次，接受别的那一条更不会。
  expect(await changes(page)).toHaveLength(1);
  await expect(line(page, 2)).toContainText("桂花");
});

test("刚打的字先存好，接受排在它后面", async ({ page }) => {
  await open(page, [suggestion(1)]);
  await expect(card(page, "第1条建议")).toBeVisible();
  await line(page, 0).click();
  await page.keyboard.type("x");
  await card(page, "第1条建议")
    .getByRole("button", { name: "接受", exact: true })
    .click();
  await expect(line(page, 1)).toContainText("丹桂");
  await expect(line(page, 0)).toContainText("x");
  expect(await names(page)).toEqual(["manuscript.commit_edit", "marks.change"]);
});

test("别处改过的建议，不照旧的那一份接受", async ({ page }) => {
  await open(page, [suggestion(1)]);
  await expect(card(page, "第1条建议")).toContainText("丹桂");
  // 悄悄改掉，页面还没有收到通知。
  await page.evaluate(() => {
    window.marksService.marks[0]!.replacement = "金桂";
  });
  await card(page, "第1条建议")
    .getByRole("button", { name: "接受", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText("改过");
  expect(await changes(page)).toHaveLength(0);
  await expect(card(page, "第1条建议")).toContainText("金桂");
});

test("改一改再接受，写进去的是改过的", async ({ page }) => {
  await open(page, [suggestion(1)]);
  await press(page, "改一改再接受").click();
  await rail(page).getByRole("textbox", { name: "改后的文字" }).fill("金桂");
  await press(page, "照这样接受").click();
  await expect(line(page, 1)).toContainText("金桂开了一半");
  const [asked] = await changes(page);
  expect(asked!.changes).toMatchObject([
    { kind: "decide", state: "accepted", applied: "金桂" },
  ]);
});

test("上下走查，A 接受，R 拒绝，处置完到下一条", async ({ page }) => {
  await open(page, [suggestion(1), suggestion(2), suggestion(3)]);
  await expect(cards(page)).toHaveCount(3);
  await list(page).focus();
  await page.keyboard.press("ArrowDown");
  await expect(card(page, "第1条建议")).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.keyboard.press("j");
  await expect(card(page, "第2条建议")).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.keyboard.press("k");
  await page.keyboard.press("a");
  await expect(line(page, 1)).toContainText("丹桂");
  await expect(card(page, "第2条建议")).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(list(page)).toBeFocused();
  await page.keyboard.press("r");
  await expect(card(page, "第2条建议")).toHaveCount(0);
  await expect(line(page, 2)).toContainText("桂花");
  await expect(card(page, "第3条建议")).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

test("在稿件里打字，右栏不抢焦点，字母不当成快捷键", async ({ page }) => {
  await open(page, [suggestion(1)]);
  await expect(card(page, "第1条建议")).toBeVisible();
  await line(page, 0).click();
  await page.keyboard.type("ar");
  await page.evaluate(() =>
    window.marksService.put([{ nth: 2, quote: "院子", body: "后来的批注" }]),
  );
  await expect(card(page, "后来的批注")).toBeVisible();
  await page.keyboard.type("jk");
  await expect(page.locator(".ai7-editor")).toBeFocused();
  await expect(line(page, 0)).toContainText("arjk");
  expect(await changes(page)).toHaveLength(0);
});

test("点稿件里的底色选中它的卡片，光标还在稿件里", async ({ page }) => {
  await open(page, [comment(1), comment(2)]);
  await line(page, 2).locator("[data-mark]").click();
  await expect(card(page, "第2条批注")).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page.locator(".ai7-editor")).toBeFocused();
});

test("卡片写明来源，模型带档位；退回来的说为什么", async ({ page }) => {
  await open(page, [
    {
      ...comment(1),
      source: { from: "model", name: "样例模型", tier: "high" },
      returned: { why: "edited", kept: "v" as never },
    },
    comment(2),
  ]);
  await expect(card(page, "第1条批注")).toContainText("样例模型（高档）");
  await expect(card(page, "第1条批注")).toContainText("手改过");
  await expect(card(page, "第2条批注")).toContainText("编辑");
});

test("待处理的数不算处置完的和旧版结果，旧版结果另有入口", async ({ page }) => {
  await open(page, [
    comment(1),
    { ...comment(2), state: "resolved", placed: false },
    { ...comment(3), placed: false },
    { ...comment(4), body: "旧的本地结果", unreviewed: true },
  ]);
  await expect(rail(page)).toContainText("待处理 2");
  await expect(card(page, "旧的本地结果")).toHaveCount(0);
  await press(page, "位置待确认 1").click();
  await expect(cards(page)).toHaveCount(1);
  await expect(cards(page)).toContainText("第3条批注");
  await press(page, "旧版检查结果 1").click();
  await expect(cards(page)).toContainText("旧的本地结果");
});

test("冲突的不给接受，能拒绝或重新定位", async ({ page }) => {
  await open(page, [
    { ...suggestion(1), placed: false, conflict: "other" as never },
  ]);
  await press(page, "冲突 1").click();
  const one = card(page, "第1条建议");
  await expect(one.getByRole("button", { name: "拒绝" })).toBeVisible();
  await expect(one.getByRole("button", { name: "重新定位" })).toBeVisible();
  await expect(
    one.getByRole("button", { name: "接受", exact: true }),
  ).toHaveCount(0);
  await list(page).focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("a");
  await page.waitForTimeout(200);
  expect(await changes(page)).toHaveLength(0);
});

test("一组的卡片写明几条，接受一下整组一起", async ({ page }) => {
  await open(page, [
    {
      ...suggestion(1),
      bundle: { id: "g" as never, place: 1, size: 2, written: 0 },
    },
    {
      ...suggestion(2),
      bundle: { id: "g" as never, place: 2, size: 2, written: 0 },
    },
  ]);
  await expect(card(page, "第1条建议")).toContainText("一组 2 条");
  await card(page, "第1条建议")
    .getByRole("button", { name: "接受", exact: true })
    .click();
  await expect(line(page, 1)).toContainText("丹桂");
  await expect(line(page, 2)).toContainText("丹桂");
  await expect(cards(page)).toHaveCount(0);
  expect(await changes(page)).toHaveLength(1);
});

test("批量接受先列出来看，重叠的和位置待确认的不在里面", async ({ page }) => {
  await open(page, [
    suggestion(1),
    suggestion(2),
    suggestion(3),
    { ...suggestion(3, "银桂"), body: "和第三条抢同一处" },
    { ...suggestion(4), placed: false },
    suggestion(250),
  ]);
  await press(page, "全书").click();
  await press(page, "批量接受建议").click();
  const preview = rail(page).getByRole("region", { name: "批量处理" });
  await expect(preview.getByRole("listitem")).toHaveCount(3);
  await expect(preview).toContainText("3 条不在里面");
  await preview.getByRole("button", { name: "接受这 3 条" }).click();
  await expect(line(page, 1)).toContainText("丹桂");
  await expect(line(page, 2)).toContainText("丹桂");
  await expect(line(page, 250)).toContainText("丹桂");
  await expect(line(page, 3)).toContainText("桂花");
  const asked = await changes(page);
  expect(asked).toHaveLength(1);
  expect(asked[0]!.changes).toHaveLength(3);
});

test("按类别筛，全书列表翻页看得到后面的", async ({ page }) => {
  await open(page, [
    suggestion(1),
    ...Array.from({ length: 60 }, (_, nth) => comment(nth + 100)),
  ]);
  await press(page, "全书").click();
  await rail(page)
    .getByRole("combobox", { name: "类别" })
    .selectOption("comment");
  await expect(card(page, "第1条建议")).toHaveCount(0);
  await expect(card(page, "第100条批注")).toBeVisible();
  await press(page, "下一页").click();
  await expect(card(page, "第159条批注")).toBeVisible();
});

test("走到头了接着找视野外的下一条", async ({ page }) => {
  await open(page, [comment(1), comment(280)]);
  await expect(cards(page)).toHaveCount(1);
  await list(page).focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(card(page, "第280条批注")).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(line(page, 280)).toBeInViewport();
});

test("选中一段字加批注，跨两段的连成一组", async ({ page }) => {
  await open(page);
  // 编辑器读到的选区：落在一段里才有，跨段的是空的。
  const selected = () =>
    page.evaluate(() => window.app.current!.editor!.selected() ?? "跨段");
  await line(page, 1).click();
  await expect.poll(selected).toMatchObject({ start: expect.any(Number) });
  await page.evaluate(() => {
    const [first, second] = [1, 2].map(
      (nth) => document.querySelectorAll(".ai7-editor p")[nth]!.firstChild!,
    );
    getSelection()!.setBaseAndExtent(first!, 4, second!, 3);
  });
  // 编辑器要等浏览器说选区变了才去读，慢的机器上晚得没准。
  await expect.poll(selected).toBe("跨段");
  await press(page, "加批注").click();
  await rail(page)
    .getByRole("textbox", { name: "批注内容" })
    .fill("这两段连着看");
  await press(page, "记下").click();
  await expect(cards(page)).toHaveCount(2);
  await expect(card(page, "一组 2 条")).toHaveCount(2);
  const added = await page.evaluate(
    () => window.marksService.added[0] as { marks: { position: unknown }[] },
  );
  expect(added.marks).toHaveLength(2);
});

test("点卡片上的按钮，不抢稿件里的焦点，正文不乱滚", async ({ page }) => {
  await open(page, [suggestion(1), suggestion(2)]);
  await expect(cards(page)).toHaveCount(2);
  await line(page, 0).click();
  const before = await page.evaluate(() => scrollY);
  await card(page, "第2条建议")
    .getByRole("button", { name: "拒绝", exact: true })
    .click();
  await expect(card(page, "第2条建议")).toHaveCount(0);
  await expect(page.locator(".ai7-editor")).toBeFocused();
  expect(await page.evaluate(() => scrollY)).toBe(before);
});

test("在右栏里翻看时，重读标记不把右栏拽回选中的那张", async ({ page }) => {
  await open(
    page,
    Array.from({ length: 20 }, (_, nth) => comment(nth)),
  );
  await card(page, "第0条批注").click();
  const side = rail(page);
  await side.hover();
  await side.evaluate((element) => (element.scrollTop = 600));
  await page.evaluate(() =>
    window.marksService.put([{ nth: 25, quote: "院子", body: "新来的" }]),
  );
  await expect(card(page, "新来的")).toBeAttached();
  await page.waitForTimeout(100);
  expect(await side.evaluate((element) => element.scrollTop)).toBeGreaterThan(
    300,
  );
});

test("滚正文时右栏跟着走；指针在右栏里时不动", async ({ page }) => {
  await open(
    page,
    Array.from({ length: 300 }, (_, nth) => comment(nth)),
  );
  await expect(card(page, "第0条批注")).toBeVisible();
  const toParagraph = (nth: number) =>
    line(page, nth).evaluate((element) =>
      element.scrollIntoView({ block: "start" }),
    );
  await line(page, 0).hover();
  await toParagraph(150);
  await page.mouse.wheel(0, -120);
  await expect(card(page, "第150条批注")).toBeInViewport();

  // 指针停在右栏里：正文滚出两段去，右栏里看着的那一张不挪。
  await rail(page).hover();
  const where = () =>
    card(page, "第155条批注").evaluate(
      (element) => element.getBoundingClientRect().top,
    );
  const before = await where();
  await toParagraph(160);
  await page.waitForTimeout(400);
  expect(Math.abs((await where()) - before)).toBeLessThan(40);
});

const offsets = (page: Page, nth: number) =>
  line(page, nth).evaluate((paragraph) =>
    Array.from(paragraph.querySelectorAll("[data-mark]"), (mark) => {
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      range.setEndBefore(mark);
      const start = range.toString().length;
      return [start, start + mark.textContent!.length];
    }),
  );

const markReads = (page: Page) =>
  page.evaluate(() =>
    window.marksService.calls.flatMap(({ op }) =>
      op.name === "marks.page" ? [op.params.which.by] : [],
    ),
  );

test("全书列表旧回包晚于保存，不把底色挪回同名词，重读后仍对准原字", async ({
  page,
}) => {
  await open(page, [comment(0), comment(299)]);
  await expect.poll(() => offsets(page, 0)).toEqual([[4, 6]]);
  const reads = () => markReads(page);
  const before = await reads();
  const near = [...before, "paragraphs"];
  const both = [...near, "matching"];
  await page.evaluate(() => window.marksService.hold("marks.page"));
  await press(page, "全书").click();
  await expect.poll(reads).toEqual(near);
  // 放过眼前几段，列表也已经查好，但把回包留到编辑保存以后。
  await page.evaluate(() => {
    window.marksService.release("marks.page");
    window.marksService.hold("marks.page", { answered: true });
  });
  await expect.poll(reads).toEqual(both);
  await line(page, 0).click({ position: { x: 3, y: 12 } });
  await page.keyboard.press(LINE_START);
  await page.keyboard.type("abcd院子");
  await expect.poll(() => names(page)).toContain("manuscript.commit_edit");
  await expect(status(page)).toHaveText("已保存");
  await expect.poll(() => offsets(page, 0)).toEqual([[10, 12]]);
  // 扣住补读，排除旧位置被下一次正确读取迅速遮住。
  await page.evaluate(() => {
    window.marksService.release("marks.page");
    window.marksService.hold("marks.page");
  });
  await expect.poll(reads).toEqual([...both, "paragraphs"]);
  expect(await offsets(page, 0)).toEqual([[10, 12]]);
  await expect(card(page, "第299条批注")).toHaveCount(0);
  await page.evaluate(() => window.marksService.release("marks.page"));
  await expect(card(page, "第299条批注")).toBeAttached();
  await expect.poll(() => offsets(page, 0)).toEqual([[10, 12]]);
  expect(await reads()).toEqual([...both, "paragraphs", "matching"]);
});

test("补读途中第二次改字，保存后才按新范围重读", async ({ page }) => {
  await open(page, [comment(0), comment(299)]);
  await expect.poll(() => offsets(page, 0)).toEqual([[4, 6]]);
  const reads = () => markReads(page);
  const before = await reads();
  const hold = () =>
    page.evaluate(() =>
      window.marksService.hold("marks.page", { answered: true }),
    );
  await hold();
  await press(page, "全书").click();
  await expect.poll(reads).toEqual([...before, "paragraphs"]);
  // 第一次在标记后加字，不会收到标记变化通知，仍要识别出正文已经换过。
  await line(page, 0).click({ position: { x: 3, y: 12 } });
  await page.keyboard.press(LINE_START);
  for (let i = 0; i < 7; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.type("x");
  await expect.poll(() => names(page)).toEqual(["manuscript.commit_edit"]);
  await expect(status(page)).toHaveText("已保存");
  await page.evaluate(() => {
    window.marksService.release("marks.page");
    window.marksService.hold("marks.page", { answered: true });
    window.marksService.hold("manuscript.commit_edit");
  });
  const pending = [...before, "paragraphs", "paragraphs"];
  await expect.poll(reads).toEqual(pending);
  await page.keyboard.press(LINE_START);
  await page.keyboard.type("abcd院子");
  await expect
    .poll(() => names(page))
    .toEqual(["manuscript.commit_edit", "manuscript.commit_edit"]);
  await press(page, "跟着正文").click();
  await page.evaluate(() => window.marksService.release("marks.page"));
  await expect.poll(() => offsets(page, 0)).toEqual([[10, 12]]);
  expect(await reads()).toEqual(pending);
  await page.evaluate(() =>
    window.marksService.release("manuscript.commit_edit"),
  );
  await expect(status(page)).toHaveText("已保存");
  await expect.poll(reads).toEqual([...pending, "paragraphs"]);
  await expect(card(page, "第0条批注")).toBeAttached();
  await expect.poll(() => offsets(page, 0)).toEqual([[10, 12]]);
  await expect(card(page, "第299条批注")).toHaveCount(0);
});

test.describe("全书列表存盘前", () => {
  // 同样的字出现在旧位置，单看底色里的字不能发现错位。
  const prefix = "abcd院子";
  test.beforeEach(async ({ page }) => {
    await open(page, [comment(0), comment(299)]);
    await press(page, "全书").click();
    await expect(card(page, "第299条批注")).toBeAttached();
    await expect.poll(() => offsets(page, 0)).toEqual([[4, 6]]);
    await page.evaluate(() =>
      window.marksService.hold("manuscript.commit_edit"),
    );
    await line(page, 0).click({ position: { x: 3, y: 12 } });
    await page.keyboard.press(LINE_START);
    await page.keyboard.type(prefix);
    await expect
      .poll(() =>
        line(page, 0).evaluate(
          (p, value) => p.textContent!.startsWith(value),
          prefix,
        ),
      )
      .toBe(true);
    await expect.poll(() => names(page)).toContain("manuscript.commit_edit");
    await expect.poll(() => offsets(page, 0)).toEqual([[10, 12]]);
  });

  test("滚到远处再回来，两处底色都在原字上", async ({ page }) => {
    await line(page, 299).scrollIntoViewIfNeeded();
    await expect(card(page, "第299条批注")).toBeAttached();
    await expect.poll(() => offsets(page, 299)).toEqual([[6, 8]]);
    await expect.poll(() => offsets(page, 0)).toEqual([]);
    await line(page, 0).scrollIntoViewIfNeeded();
    await expect.poll(() => offsets(page, 0)).toEqual([[10, 12]]);
    await expect.poll(() => offsets(page, 299)).toEqual([]);
    await page.evaluate(() =>
      window.marksService.release("manuscript.commit_edit"),
    );
    await expect(status(page)).toHaveText("已保存");
    await expect.poll(() => offsets(page, 0)).toEqual([[10, 12]]);
  });

  for (const scope of ["跟着正文", "全书"]) {
    test(`滚到远处点击${scope}，保存前后往返都对准原字`, async ({ page }) => {
      const far = async () => {
        await line(page, 299).scrollIntoViewIfNeeded();
        await expect.poll(() => offsets(page, 299)).toEqual([[6, 8]]);
        await expect.poll(() => offsets(page, 0)).toEqual([]);
      };
      const first = async () => {
        await line(page, 0).scrollIntoViewIfNeeded();
        await expect.poll(() => offsets(page, 0)).toEqual([[10, 12]]);
        await expect.poll(() => offsets(page, 299)).toEqual([]);
      };
      await far();
      await press(page, scope).click();
      await expect(press(page, scope)).toHaveAttribute("aria-pressed", "true");
      await expect(line(page, 299)).toBeInViewport();
      await expect.poll(() => offsets(page, 299)).toEqual([[6, 8]]);
      await first();
      await far();
      await page.evaluate(() =>
        window.marksService.release("manuscript.commit_edit"),
      );
      await expect(status(page)).toHaveText("已保存");
      await expect(card(page, "第299条批注")).toBeAttached();
      await expect.poll(() => offsets(page, 299)).toEqual([[6, 8]]);
      await first();
      await far();
    });
  }

  test("切回跟着正文，不跳到新加的同名词上", async ({ page }) => {
    await press(page, "跟着正文").click();
    await expect(card(page, "第299条批注")).toHaveCount(0);
    await expect.poll(() => offsets(page, 0)).toEqual([[10, 12]]);
    await page.evaluate(() =>
      window.marksService.release("manuscript.commit_edit"),
    );
    await expect(status(page)).toHaveText("已保存");
    await expect.poll(() => offsets(page, 0)).toEqual([[10, 12]]);
  });
});

test("打字和回车时，底色跟着原来的字走", async ({ page }) => {
  await open(page, [comment(1), suggestion(1)]);
  const here = page.locator(".ai7-editor [data-mark]");
  await expect(here).toHaveText(["院子", "桂花"]);
  await line(page, 1).click({ position: { x: 3, y: 12 } });
  // 存盘的答复收着不给：这时看到的只能是页面自己挪的。
  await page.evaluate(() => window.marksService.hold("manuscript.commit_edit"));
  await page.keyboard.press(LINE_START);
  await page.keyboard.type("前面加字");
  await expect(here).toHaveText(["院子", "桂花"]);
  await page.keyboard.press("Enter");
  await expect(here).toHaveText(["院子", "桂花"]);
  await expect(line(page, 2).locator("[data-mark]")).toHaveCount(2);
});

test("位置待确认的和插入建议，在正文里有记号；回复数写在卡片上", async ({
  page,
}) => {
  await open(page, [
    { ...comment(1), placed: false, replies: 2 },
    { ...suggestion(2, "又"), quote: "" },
  ]);
  await expect(line(page, 1).locator("[data-mark]")).toHaveText("位置待确认");
  await expect(line(page, 2).locator("[data-mark]")).toHaveText("‸");
  await expect(card(page, "第1条批注")).toContainText("2 条回复");
});

test("计数读不出来就说读不出来，不写成零；再试一次读得回来", async ({
  page,
}) => {
  await page.goto("/tests/marks/page.html?broken");
  await expect(status(page)).toHaveText("已保存");
  await page.getByRole("button", { name: "批注", exact: true }).click();
  await expect(rail(page)).toContainText("标记没有读出来");
  await expect(rail(page)).not.toContainText("待处理 0");
  await page.evaluate(() => {
    window.marksService.countsBroken = false;
  });
  await press(page, "再试一次").click();
  await expect(rail(page)).toContainText("待处理 0");
  await expect(rail(page)).not.toContainText("标记没有读出来");
});

/** 稿面上的和服务里存的，一段一段都一样。 */
async function same(page: Page): Promise<void> {
  await expect(status(page)).toHaveText("已保存");
  const { shown, saved } = await page.evaluate(() => ({
    shown: window.app.current!.editor!.paragraphs().map(({ text }) => text),
    saved: window.marksService.paragraphs.map(({ text }) => text),
  }));
  expect(shown).toEqual(saved);
}

test("批量、整组接受后稿面等于库里，接着打字改的是对的地方", async ({
  page,
}) => {
  const pair = (nth: number, place: number): Seed => ({
    ...suggestion(nth),
    bundle: { id: "g" as never, place, size: 2, written: 0 },
  });
  await open(page, [suggestion(1), suggestion(2), pair(4, 1), pair(5, 2)]);
  await card(page, "第4条建议")
    .getByRole("button", { name: "接受", exact: true })
    .click();
  await expect(line(page, 5)).toContainText("丹桂");
  await same(page);
  await press(page, "全书").click();
  await press(page, "批量接受建议").click();
  await press(page, "接受这 2 条").click();
  await expect(line(page, 2)).toContainText("丹桂");
  await same(page);
  // 这一段的字往后挪了一个：打字照稿面上的位置交上去。
  await line(page, 1).click();
  await page.keyboard.press(LINE_START);
  await page.keyboard.type("夜");
  await same(page);
  await expect(line(page, 1)).toContainText("夜第1段。院子里的丹桂");
  const reads = await page.evaluate(() =>
    window.marksService.calls.map(({ op }) => op.name),
  );
  expect(reads).toContain("manuscript.changes");
});

test("按住 A 只接受一条", async ({ page }) => {
  await open(
    page,
    [1, 2, 3, 4].map((nth) => suggestion(nth)),
  );
  await expect(cards(page)).toHaveCount(4);
  await list(page).focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.down("a");
  for (let nth = 0; nth < 8; nth += 1) {
    await page.waitForTimeout(80);
    await page.keyboard.down("a");
  }
  await page.keyboard.up("a");
  // 等头一条做完：卡片少了一张，写的也只有这一次。
  await expect(cards(page)).toHaveCount(3);
  expect(await changes(page)).toHaveLength(1);
});

test("没做成的时候，写的字还在", async ({ page }) => {
  await open(page, [comment(1)]);
  await press(page, "回复").click();
  const box = rail(page).getByRole("textbox", { name: "回复内容" });
  await box.fill("写了很久的一段话");
  await page.evaluate(() => (window.marksService.refused = true));
  await box.press("Enter");
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(box).toHaveValue("写了很久的一段话");
});

test("快捷键只认本平台的修饰键：别的不撤销，也不当成单按的接受", async ({
  page,
}) => {
  await open(page, [suggestion(1), suggestion(2)]);
  const mac = process.platform === "darwin";
  const [ours, others] = mac ? ["Meta", "Control"] : ["Control", "Meta"];
  await card(page, "第1条建议").click();
  await list(page).focus();
  for (const key of ["z", "a", "r"])
    await page.keyboard.press(`${others}+${key}`);
  await page.keyboard.press(`${ours}+a`);
  // 这一下是认的。它问到服务时，前面几下早就过了。
  await page.keyboard.press(`${ours}+z`);
  const asked = () =>
    page.evaluate(
      () =>
        window.marksService.calls.filter(
          ({ op }) => op.name === "manuscript.history",
        ).length,
    );
  await expect.poll(asked).toBe(1);
  expect(await changes(page)).toEqual([]);
});

test.describe("关窗口时，批注卡片里写到一半的", () => {
  const close = (page: Page) =>
    page.evaluate(() => window.marksService.askToClose());
  const answers = (page: Page) =>
    page.evaluate(() => window.marksService.closeAnswers);
  const notice = (page: Page) => page.getByRole("alert");

  test("先问，回去还在那张卡片上，滚远了也一样；说不要才关", async ({
    page,
  }) => {
    await open(page, [comment(0), comment(250)]);
    await press(page, "回复").click();
    const box = rail(page).getByRole("textbox", { name: "回复内容" });
    await box.fill("这一处请作者再看看");
    await line(page, 250).scrollIntoViewIfNeeded();
    await expect(card(page, "第250条批注")).toBeVisible();
    await expect(box).toHaveCount(0);
    await page.getByRole("button", { name: "批注", exact: true }).click();
    await expect(rail(page)).toHaveCount(0);

    await close(page);
    await expect(notice(page)).toContainText("1 处写到一半");
    await expect(notice(page)).toContainText("这一处请作者再看看");
    expect(await answers(page)).toEqual([false]);
    await page.getByRole("button", { name: "回去接着写" }).click();
    await expect(notice(page)).toBeHidden();
    await expect(box).toHaveValue("这一处请作者再看看");
    await expect(box).toBeInViewport();

    await close(page);
    await page.getByRole("button", { name: "不要这些字，直接关" }).click();
    await expect.poll(() => answers(page)).toEqual([false, false, true]);
  });

  test("点开了没写、没改的，不拦着", async ({ page }) => {
    await open(page, [comment(0), suggestion(1)]);
    await card(page, "第0条批注").click();
    await press(page, "回复").click();
    await card(page, "第1条建议").click();
    await press(page, "改一改再接受").click();
    await expect(rail(page).getByRole("textbox")).toHaveCount(2);
    await close(page);
    await expect.poll(() => answers(page)).toEqual([true]);
    await expect(notice(page)).toBeHidden();
  });

  test("稿件也没存上的，两样一次说全", async ({ page }) => {
    await open(page, [comment(0)]);
    await press(page, "回复").click();
    await rail(page)
      .getByRole("textbox", { name: "回复内容" })
      .fill("写到一半的回复");
    await page.evaluate(() =>
      window.marksService.hold("manuscript.commit_edit"),
    );
    await line(page, 3).click();
    await page.keyboard.type("没存上的");
    await close(page);
    await expect(notice(page)).toContainText("1 段还没保存", { timeout: 8000 });
    await expect(notice(page)).toContainText("写到一半的回复");
    await expect(notice(page)).toContainText("另存的文件里没有它们");
  });
});

test("回复写到一半，正文滚远再滚回来还在", async ({ page }) => {
  await open(page, [comment(1)]);
  await press(page, "回复").click();
  const box = rail(page).getByRole("textbox", { name: "回复内容" });
  await box.fill("写到一半");
  await line(page, 299).evaluate((element) => element.scrollIntoView());
  await expect(cards(page)).toHaveCount(0);
  await line(page, 0).evaluate((element) => element.scrollIntoView());
  await expect(box).toHaveValue("写到一半");
});

test("收起来的稿件，标记变了也不发请求", async ({ page }) => {
  await open(page, [comment(1)]);
  await press(page, "全书").click();
  await expect(cards(page)).toHaveCount(1);
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.waitForTimeout(300);
  const asked = () =>
    page.evaluate(() => window.marksService.calls.length as number);
  const before = await asked();
  await page.evaluate(() =>
    window.marksService.put([{ nth: 2, quote: "院子", body: "后来的" }]),
  );
  await page.waitForTimeout(600);
  expect(await asked()).toBe(before);
  // 回来就读新的。
  await page.getByRole("button", { name: "书库", exact: true }).click();
  await page.getByRole("button", { name: /样稿/ }).first().click();
  await expect(card(page, "后来的")).toBeAttached();
});

test("在标记的字中间打一个字又删掉，底色回来", async ({ page }) => {
  await open(page, [comment(1)]);
  const here = line(page, 1).locator("[data-mark]");
  await expect(here).toHaveText("院子");
  await line(page, 1).click({ position: { x: 3, y: 12 } });
  await page.keyboard.press(LINE_START);
  for (let nth = 0; nth < "第1段。院".length; nth += 1) {
    await page.keyboard.press("ArrowRight");
  }
  await page.keyboard.type("x");
  await page.keyboard.press("Backspace");
  await expect(here).toHaveText("院子");
});

test("字还没存好时点另一张卡片，底色不消失", async ({ page }) => {
  await open(page, [comment(1), suggestion(1), comment(2)]);
  const here = page.locator(".ai7-editor [data-mark]");
  await expect(here).toHaveCount(3);
  await line(page, 1).click({ position: { x: 3, y: 12 } });
  await page.evaluate(() => window.marksService.hold("manuscript.commit_edit"));
  await page.keyboard.press(LINE_START);
  await page.keyboard.type("前面加字");
  await card(page, "第2条批注").click();
  await expect(here).toHaveText(["院子", "桂花", "院子"]);
});

for (const verb of ["接受", "拒绝"]) {
  test(`批量${verb}：有读不出来的，说清楚有几条不在里面`, async ({ page }) => {
    await open(page, [suggestion(1)]);
    await page.evaluate(() => {
      window.marksService.unreadable = ["bad-1", "bad-2"];
    });
    await press(page, "全书").click();
    await press(page, `批量${verb}建议`).click();
    const preview = rail(page).getByRole("region", { name: "批量处理" });
    await expect(preview).toContainText(
      "还有 2 条读不出来，不在里面，这次不处置。",
    );
    await expect(preview.getByRole("listitem")).toHaveCount(1);
  });
}

test("批量预览过期了会换成现在的", async ({ page }) => {
  await open(page, [suggestion(1), suggestion(2)]);
  await press(page, "全书").click();
  await press(page, "批量接受建议").click();
  const preview = rail(page).getByRole("region", { name: "批量处理" });
  await expect(preview.getByRole("listitem")).toHaveCount(2);
  await page.evaluate(() => {
    window.marksService.marks[0]!.replacement = "金桂";
  });
  await press(page, "接受这 2 条").click();
  await expect(preview).toContainText("金桂");
  await press(page, "接受这 2 条").click();
  await expect(line(page, 1)).toContainText("金桂");
});

test("批量预览列出来以后，有一条换到了别处：不照旧清单写，列出现在的", async ({
  page,
}) => {
  await open(page, [suggestion(1), suggestion(2)]);
  await press(page, "全书").click();
  await press(page, "批量接受建议").click();
  const preview = rail(page).getByRole("region", { name: "批量处理" });
  await expect(preview).toContainText("第 2 段");
  await page.evaluate(() => {
    const { marks, paragraphs } = window.marksService;
    // 原文、改法、处置都没有变，只是定到了另一段里一样的字上。
    marks[0]!.position = {
      ...marks[0]!.position,
      paragraph: paragraphs[5]!.id,
    };
  });
  await press(page, "接受这 2 条").click();
  await expect(preview).toContainText("第 6 段");
  await expect(line(page, 5)).toContainText("桂花");
  expect(await changes(page)).toHaveLength(0);
  await press(page, "接受这 2 条").click();
  await expect(line(page, 5)).toContainText("丹桂");
  await expect(line(page, 1)).toContainText("桂花");
});

test("批量预览列好了切走再回来：重读回来以前，旧的那份不能按", async ({
  page,
}) => {
  await open(page, [suggestion(1), suggestion(2)]);
  await press(page, "全书").click();
  await press(page, "批量接受建议").click();
  await expect(press(page, "接受这 2 条")).toBeVisible();
  await page.getByRole("button", { name: "书库", exact: true }).click();
  await expect(page.locator(".ai7-editor")).toBeHidden();
  await page.evaluate(() => {
    window.marksService.marks[0]!.state = "rejected";
    window.marksService.hold("marks.page");
  });
  await page.getByRole("button", { name: "样稿", exact: true }).click();
  const preview = rail(page).getByRole("region", { name: "批量处理" });
  await expect(preview).toContainText("正在读");
  await expect(preview.getByRole("button", { name: /^接受这/ })).toHaveCount(0);
  await page.evaluate(() => window.marksService.release("marks.page"));
  await expect(press(page, "接受这 1 条")).toBeVisible();
});

for (const verb of ["接受", "拒绝"]) {
  for (const listed of [true, false]) {
    test(`批量${verb}，旧来源的${listed ? "列好了" : "还在路上"}就换来源：旧的不能按，只处置新来源的`, async ({
      page,
    }) => {
      const author = { from: "author", name: "作者甲" } as const;
      await open(page, [
        {
          ...suggestion(1),
          source: { from: "model", name: "样例模型", tier: "high" },
        },
        { ...suggestion(2), source: author },
        { ...suggestion(3), source: author },
      ]);
      const from = rail(page).getByRole("combobox", { name: "来源" });
      const hold = () =>
        page.evaluate(() =>
          window.marksService.hold("marks.page", { answered: true }),
        );
      await press(page, "全书").click();
      await from.selectOption("model");
      await expect(cards(page)).toHaveCount(1);
      if (!listed) await hold();
      await press(page, `批量${verb}建议`).click();
      await expect.poll(() => previews(page)).toBe(1);
      if (listed) {
        await expect(press(page, `${verb}这 1 条`)).toBeVisible();
        await hold();
      }
      await from.selectOption("author");
      const preview = rail(page).getByRole("region", { name: "批量处理" });
      await expect(preview).toContainText("正在读");
      await expect(press(page, `${verb}这 1 条`)).toHaveCount(0);
      await page.evaluate(() => window.marksService.release("marks.page"));
      await press(page, `${verb}这 2 条`).click();
      const states = () =>
        page.evaluate(() => window.marksService.marks.map((one) => one.state));
      const done = verb === "接受" ? "accepted" : "rejected";
      await expect.poll(states).toEqual(["open", done, done]);
    });
  }
}

/** 批量预览要过几次清单。 */
const previews = (page: Page) =>
  page.evaluate(
    () =>
      window.marksService.calls.filter(
        ({ op }) =>
          op.name === "marks.page" &&
          op.params.which.by === "matching" &&
          op.params.which.filter.kinds.includes("suggestion"),
      ).length,
  );

/** 摆出 60 条建议，点了批量接受，头一页已经答了、还没送到。 */
async function previewing(page: Page): Promise<void> {
  await open(
    page,
    Array.from({ length: 60 }, (_, nth) => suggestion(nth + 1)),
  );
  await press(page, "全书").click();
  await expect(card(page, "第1条建议")).toBeVisible();
  await page.evaluate(() =>
    window.marksService.hold("marks.page", { answered: true }),
  );
  await press(page, "批量接受建议").click();
  await expect.poll(() => previews(page)).toBe(1);
}

/** 别处拒绝了第 1 条，扣着的答复这才送到。`again` 是后面的接着扣。 */
const elsewhere = (page: Page, again = false) =>
  page.evaluate((again) => {
    const { marksService: service } = window;
    service.marks[0]!.state = "rejected";
    service.change("marks", "book", false);
    service.release("marks.page");
    if (again) service.hold("marks.page", { answered: true });
  }, again);

/** 列出来的正好是还没处置的 59 条：第 1 条在第 2 段。 */
async function lists59(page: Page): Promise<void> {
  const lines = rail(page)
    .getByRole("region", { name: "批量处理" })
    .getByRole("listitem");
  await expect(lines).toHaveCount(59);
  const all = await lines.allTextContents();
  expect(all.map((text) => parseInt(text.replace(/\D+/, "")))).toEqual(
    Array.from({ length: 59 }, (_, nth) => nth + 3),
  );
}

test("批量预览翻页时标记变了：从头再读，不重也不漏", async ({ page }) => {
  await previewing(page);
  await elsewhere(page);
  await lists59(page);
});

for (const last of [false, true]) {
  test(`批量预览读到${last ? "末" : "头一"}页时切走：不再往下问，回来重读一遍`, async ({
    page,
  }) => {
    await previewing(page);
    if (last) {
      // 末页答的已经是另一版：没切走就要从头再读。
      await elsewhere(page, true);
      await expect.poll(() => previews(page)).toBe(2);
    }
    await page.getByRole("button", { name: "书库", exact: true }).click();
    await expect(page.locator(".ai7-editor")).toBeHidden();
    await elsewhere(page);
    // 答复隔几毫秒就到，真要接着问早就问了。
    await page.waitForTimeout(300);
    expect(await previews(page)).toBe(last ? 2 : 1);
    await page.getByRole("button", { name: "样稿", exact: true }).click();
    await lists59(page);
  });
}

test("批量拒绝：先列出来，拒绝以后稿面不动", async ({ page }) => {
  await open(page, [
    suggestion(1),
    suggestion(2),
    { ...suggestion(3), placed: false },
  ]);
  await press(page, "全书").click();
  await press(page, "批量拒绝建议").click();
  const preview = rail(page).getByRole("region", { name: "批量处理" });
  await expect(preview.getByRole("listitem")).toHaveCount(3);
  await press(page, "拒绝这 3 条").click();
  await expect(cards(page)).toHaveCount(0);
  await expect(line(page, 1)).toContainText("桂花");
  const [asked] = await changes(page);
  expect(asked!.changes).toHaveLength(3);
});

test("组字时点接受，等组字结束再做，拼音不进稿件", async ({ page }) => {
  await open(page, [suggestion(1)]);
  await expect(card(page, "第1条建议")).toBeVisible();
  await line(page, 0).click();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition", {
    text: "qiuye",
    selectionStart: 5,
    selectionEnd: 5,
  });
  await card(page, "第1条建议")
    .getByRole("button", { name: "接受", exact: true })
    .click();
  await page.waitForTimeout(400);
  expect(await changes(page)).toHaveLength(0);
  await expect(page.locator(".ai7-editor")).toBeFocused();
  await cdp.send("Input.insertText", { text: "秋夜" });
  await expect(line(page, 1)).toContainText("丹桂");
  await expect(line(page, 0)).toContainText("秋夜");
  await expect(line(page, 0)).not.toContainText("qiuye");
});

test("整组里有看不到的，先全列出来再接受", async ({ page }) => {
  const pair = (nth: number, place: number): Seed => ({
    ...suggestion(nth),
    bundle: { id: "g" as never, place, size: 2, written: 0 },
  });
  await open(page, [pair(1, 1), pair(250, 2)]);
  await card(page, "第1条建议")
    .getByRole("button", { name: "接受", exact: true })
    .click();
  const group = rail(page).getByRole("region", { name: "整组接受" });
  await expect(group.getByRole("listitem")).toHaveCount(2);
  await expect(group).toContainText("第 251 段");
  expect(await changes(page)).toHaveLength(0);
  // 看不到的那一条在别处改过了：不照旧的接受。
  await page.evaluate(() => {
    window.marksService.marks[1]!.replacement = "金桂";
  });
  await press(page, "接受整组 2 条").click();
  await expect(page.getByRole("alert")).toContainText("改过");
  expect(await changes(page)).toHaveLength(0);
});

test("表格里的建议不给接受，说清为什么", async ({ page }) => {
  await page.goto("/tests/marks/page.html?table");
  await expect(status(page)).toHaveText("已保存");
  await page.getByRole("button", { name: "批注", exact: true }).click();
  await page.evaluate((one) => window.marksService.put([one]), suggestion(299));
  await line(page, 299).evaluate((element) => element.scrollIntoView());
  const one = card(page, "第299条建议");
  await expect(one).toContainText("表格里的字在这里不能改");
  await expect(
    one.getByRole("button", { name: "接受", exact: true }),
  ).toHaveCount(0);
  await expect(one.getByRole("button", { name: "拒绝" })).toBeVisible();
});

test("走查走得过整段删掉的那一条", async ({ page }) => {
  // 服务把它报在原处前面那一段的末尾。
  const at = "第150段。院子里的桂花开了一半，他把信又看了一遍。".length;
  await open(page, [comment(1), comment(280)]);
  await page.evaluate((end) => {
    const { paragraphs } = window.marksService;
    window.marksService.put([
      {
        nth: 150,
        quote: "院子",
        body: "整段删掉的",
        placed: false,
        position: { paragraph: paragraphs[150]!.id, start: end, end },
      },
    ]);
  }, at);
  await expect(cards(page)).toHaveCount(1);
  await list(page).focus();
  const on = (text: string) =>
    expect(card(page, text)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowDown");
  await on("第1条批注");
  await page.keyboard.press("ArrowDown");
  await on("整段删掉的");
  await page.keyboard.press("ArrowDown");
  await on("第280条批注");
});

const paired = (nth: number, place: number, size = 2): Seed => ({
  ...suggestion(nth),
  bundle: { id: "g" as never, place, size, written: 0 },
});
const group = (page: Page) =>
  rail(page).getByRole("region", { name: "整组接受" });
const accept = (page: Page, text: string) =>
  card(page, text).getByRole("button", { name: "接受", exact: true });

test("旧版没复审的建议，单条接受得了", async ({ page }) => {
  await open(page, [{ ...suggestion(1), unreviewed: true }]);
  await press(page, "旧版检查结果 1").click();
  await accept(page, "第1条建议").click();
  await expect(line(page, 1)).toContainText("丹桂开了一半");
  expect(await changes(page)).toHaveLength(1);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("旧版没复审的一组，整组列出来再接受", async ({ page }) => {
  await open(page, [
    { ...paired(1, 1), unreviewed: true },
    { ...paired(250, 2), unreviewed: true },
  ]);
  await press(page, "旧版检查结果 2").click();
  await accept(page, "第1条建议").click();
  await expect(group(page).getByRole("listitem")).toHaveCount(2);
  await expect(group(page)).toContainText("第 251 段");
  expect(await changes(page)).toHaveLength(0);
  await press(page, "接受整组 2 条").click();
  await expect(line(page, 1)).toContainText("丹桂");
  await expect(line(page, 250)).toContainText("丹桂");
});

test("列出的条数和这一组的条数对不上，不给接受", async ({ page }) => {
  await open(page, [paired(1, 1, 3), paired(250, 2, 3)]);
  await accept(page, "第1条建议").click();
  await expect(group(page)).toContainText("应有 3 条，只列出 2 条");
  await expect(
    group(page).getByRole("button", { name: /接受整组/ }),
  ).toBeDisabled();
});

test("批量接受：同一组没有列全的，整组不进", async ({ page }) => {
  const of = (id: string, nth: number, place: number): Seed => ({
    ...paired(nth, place),
    bundle: { id: id as never, place, size: 2, written: 0 },
  });
  await open(page, [
    suggestion(0),
    of("whole", 1, 1),
    of("whole", 2, 2),
    // 另一条办过了、没复审、来源不是正筛着的：清单上都只看得到这一组的一条。
    of("handled", 3, 1),
    { ...of("handled", 4, 2), state: "accepted" },
    of("unreviewed", 5, 1),
    { ...of("unreviewed", 6, 2), unreviewed: true },
    of("other", 7, 1),
    { ...of("other", 8, 2), source: { from: "author", name: "作者甲" } },
  ]);
  await press(page, "全书").click();
  await rail(page)
    .getByRole("combobox", { name: "来源" })
    .selectOption("editor");
  await press(page, "批量接受建议").click();
  const preview = rail(page).getByRole("region", { name: "批量处理" });
  await expect(preview.getByRole("listitem")).toHaveCount(3);
  await expect(preview).toContainText("另有 3 条不在里面");
  await expect(preview).toContainText("同一组的没有列全");
  await preview.getByRole("button", { name: "接受这 3 条" }).click();
  for (const nth of [0, 1, 2]) {
    await expect(line(page, nth)).toContainText("丹桂");
  }
  for (const nth of [3, 5, 6, 7, 8]) {
    await expect(line(page, nth)).toContainText("桂花");
  }
});

test("整组在别处办完了，接受整组 0 条点不动", async ({ page }) => {
  await open(page, [paired(1, 1), paired(250, 2)]);
  await accept(page, "第1条建议").click();
  await expect(group(page).getByRole("listitem")).toHaveCount(2);
  await page.evaluate(() => {
    for (const one of window.marksService.marks) one.state = "rejected";
  });
  await press(page, "接受整组 2 条").click();
  await expect(press(page, "接受整组 0 条")).toBeDisabled();
  await expect(group(page)).toContainText("已经处理过了");
  expect(await changes(page)).toHaveLength(0);
});

test("成组的改一改再接受：面板是要写的字，写成以前不清表单", async ({
  page,
}) => {
  await open(page, [paired(1, 1), paired(250, 2)]);
  await press(page, "全书").click();
  await rail(page).getByRole("combobox", { name: "状态" }).selectOption("");
  const one = card(page, "第1条建议");
  await one.getByRole("button", { name: "改一改再接受" }).click();
  const input = one.getByRole("textbox", { name: "改后的文字" });
  await input.fill("金桂");
  await press(page, "照这样接受").click();
  await expect(group(page).getByRole("listitem").first()).toContainText("金桂");
  await expect(group(page).getByRole("listitem").last()).toContainText("丹桂");
  await press(page, "先不做").click();
  await expect(input).toHaveValue("金桂");
  // 写的时候说别处动过了：字还在。
  await press(page, "照这样接受").click();
  await page.evaluate(() => {
    window.marksService.refused = true;
  });
  await press(page, "接受整组 2 条").click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(input).toHaveValue("金桂");
  await page.evaluate(() => {
    window.marksService.refused = false;
  });
  await press(page, "接受整组 2 条").click();
  await expect(line(page, 1)).toContainText("金桂开了一半");
  await expect(line(page, 250)).toContainText("丹桂开了一半");
  await expect(input).toHaveCount(0);
});

test("整组读不出来，写的字还在", async ({ page }) => {
  await open(page, [paired(1, 1), paired(250, 2)]);
  await press(page, "改一改再接受").click();
  const input = rail(page).getByRole("textbox", { name: "改后的文字" });
  await input.fill("金桂");
  await page.evaluate(() => {
    window.marksService.matchingBroken = true;
  });
  await press(page, "照这样接受").click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(input).toHaveValue("金桂");
  await expect(group(page)).toHaveCount(0);
});

test("走查遇到页面上没有的段，接着往后走", async ({ page }) => {
  await open(page, [
    comment(1),
    { nth: 150, quote: "院子", body: "段没了的", gone: true, placed: false },
    comment(280),
  ]);
  await expect(cards(page)).toHaveCount(1);
  await list(page).focus();
  const on = (text: string) =>
    expect(card(page, text)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowDown");
  await on("第1条批注");
  await page.keyboard.press("ArrowDown");
  await on("第280条批注");
  // 连按两下。中间不等第280条：走得快时它已经不在右栏里了，等不到。
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await on("第1条批注");
});

test("组字时点接受，说清在等什么", async ({ page }) => {
  await open(page, [suggestion(1)]);
  await expect(card(page, "第1条建议")).toBeVisible();
  await line(page, 0).click();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition", {
    text: "qiuye",
    selectionStart: 5,
    selectionEnd: 5,
  });
  await accept(page, "第1条建议").click();
  const waiting = rail(page).getByText("输入法里还有没选定的字");
  await expect(waiting).toBeVisible();
  await cdp.send("Input.insertText", { text: "秋夜" });
  await expect(line(page, 1)).toContainText("丹桂");
  await expect(waiting).toHaveCount(0);
});

test("改报到表格里的，不说表格里不能改", async ({ page }) => {
  await page.goto("/tests/marks/page.html?table");
  await expect(status(page)).toHaveText("已保存");
  await page.getByRole("button", { name: "批注", exact: true }).click();
  await page.evaluate((one) => window.marksService.put([one]), {
    ...suggestion(299),
    placed: false,
  } as Seed);
  await line(page, 299).evaluate((element) => element.scrollIntoView());
  const one = card(page, "第299条建议");
  await expect(one).toContainText("位置待确认");
  await expect(one).not.toContainText("表格里的字在这里不能改");
});

test("一处堆了很多条定位不上的，先摆几条，其余点了再看", async ({ page }) => {
  await open(
    page,
    Array.from({ length: 70 }, (_, nth) => ({
      ...comment(1, `堆着的第${nth}条。`),
      placed: false,
    })),
  );
  await expect(cards(page)).toHaveCount(5);
  await expect(list(page)).toContainText("还有 65 条位置待确认");
  await expect(line(page, 1).locator("[data-mark]")).toHaveCount(1);
  await press(page, "再看 50 条").click();
  await expect(cards(page)).toHaveCount(55);
  await expect(list(page)).toContainText("还有 15 条位置待确认");
  await press(page, "再看 15 条").click();
  await expect(cards(page)).toHaveCount(70);
  await expect(list(page)).not.toContainText("还有");
});

test("走查走到收着的那几条，接着摆出来", async ({ page }) => {
  await open(
    page,
    Array.from({ length: 8 }, (_, nth) => ({
      ...comment(1, `堆着的第${nth}条。`),
      placed: false,
    })),
  );
  await expect(cards(page)).toHaveCount(5);
  await list(page).focus();
  for (let nth = 0; nth < 6; nth += 1) await page.keyboard.press("ArrowDown");
  await expect(cards(page)).toHaveCount(8);
  await expect(card(page, "堆着的第5条。")).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

const heap = (count: number): Seed[] =>
  Array.from({ length: count }, (_, nth) => ({
    ...comment(1, `堆着的第${nth}条。`),
    placed: false,
  }));
const chosen = (page: Page, text: string) =>
  expect(card(page, text)).toHaveAttribute("aria-selected", "true");

test("往上走进收着的那几条，一条不漏", async ({ page }) => {
  await open(page, [...heap(12), comment(2)]);
  await expect(cards(page)).toHaveCount(6);
  await card(page, "第2条批注").click();
  await list(page).focus();
  for (let nth = 11; nth >= 0; nth -= 1) {
    await page.keyboard.press("ArrowUp");
    await chosen(page, `堆着的第${nth}条。`);
  }
  await expect(cards(page)).toHaveCount(13);
});

test("很大的一堆往上走，不漏也不一次全摆出来", async ({ page }) => {
  await open(page, [...heap(200), comment(2)]);
  await card(page, "第2条批注").click();
  await list(page).focus();
  for (const nth of [199, 198, 197]) {
    await page.keyboard.press("ArrowUp");
    await chosen(page, `堆着的第${nth}条。`);
  }
  expect(await cards(page).count()).toBeLessThan(70);
});

test("处置了摆出来的最后一条，接着是同一处补上来的", async ({ page }) => {
  await open(page, [...heap(8), comment(2)]);
  await card(page, "堆着的第4条。").click();
  await list(page).focus();
  await page.keyboard.press("a");
  await expect(card(page, "堆着的第4条。")).toHaveCount(0);
  await chosen(page, "堆着的第5条。");
});

for (const [where, other] of [
  ["看不见的", 250],
  ["也在眼前的", 2],
] as const) {
  test(`一组里${where}那条已经单独处理过，说清楚`, async ({ page }) => {
    await open(page, [
      paired(1, 1),
      { ...paired(other, 2), state: "rejected" },
    ]);
    await accept(page, "第1条建议").click();
    await expect(group(page)).toContainText("其中一条已经处理过了");
    await expect(
      group(page).getByRole("button", { name: /接受整组/ }),
    ).toBeDisabled();
    expect(await changes(page)).toHaveLength(0);
  });
}

test("打开稿件只读一次眼前的标记，计数答得晚也一样", async ({ page }) => {
  await page.addInitScript(() => {
    window.beforeOpen = (fake) => {
      const none = { marks: [], unplaced: 0, conflicts: 0, unreviewed: 0 };
      fake.on("marks.counts", () => none);
      fake.on("marks.page", () => ({ items: [], unreadable: [], next: null }));
      fake.hold("marks.counts");
    };
  });
  await page.goto("/tests/support/app.html");
  await expect(status(page)).toHaveText("已保存");
  const reads = () =>
    page.evaluate(() =>
      window.fake.calls.flatMap(({ op }) =>
        op.name.startsWith("marks.") ? [op.name] : [],
      ),
    );
  await expect.poll(reads).toContain("marks.counts");
  // 页面画过两帧，视野早就定了；这时候计数还没回来。
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );
  await page.evaluate(() => window.fake.release("marks.counts"));
  await expect.poll(reads).toContain("marks.page");
  // 再走一趟服务：前面要是欠着一次读，这时候一定已经发出去了。
  await page.getByRole("button", { name: "书库", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "渡口", exact: true }),
  ).toBeVisible();
  expect(await reads()).toEqual(["marks.counts", "marks.page"]);
});

for (const read of [false, true]) {
  test(`标记${read ? "读成了" : "没读成"}，切走又回来不重读`, async ({
    page,
  }) => {
    // 整套页面的假服务本来不认得标记的请求，读一次败一次。
    if (read) {
      await page.addInitScript(() => {
        window.beforeOpen = (fake) => {
          const none = { marks: [], unplaced: 0, conflicts: 0, unreviewed: 0 };
          fake.on("marks.counts", () => none);
          fake.on("marks.page", () => ({
            items: [],
            unreadable: [],
            next: null,
          }));
        };
      });
    }
    await page.goto("/tests/support/app.html");
    await expect(status(page)).toHaveText("已保存");
    const pages = () =>
      page.evaluate(
        () =>
          window.fake.calls.filter(({ op }) => op.name === "marks.page").length,
      );
    /** 画过两帧，稿件摆没摆出来页面已经知道了。 */
    const painted = () =>
      page.evaluate(
        () =>
          new Promise((done) =>
            requestAnimationFrame(() => requestAnimationFrame(done)),
          ),
      );
    await expect.poll(pages).toBe(1);
    const go = (name: string) =>
      page.getByRole("button", { name, exact: true }).click();
    for (let nth = 0; nth < 2; nth += 1) {
      await go("书库");
      await expect(
        page.getByRole("button", { name: "渡口", exact: true }),
      ).toBeVisible();
      await painted();
      await go("桂花巷");
      await expect(page.locator(".ai7-editor:visible")).toBeVisible();
      await painted();
    }
    await page.waitForTimeout(100);
    expect(await pages()).toBe(1);
  });
}

test("视野里的段变少不重读，露出没读过的才读", async ({ page }) => {
  await open(page, [comment(1), comment(280)]);
  await expect(card(page, "第1条批注")).toBeVisible();
  const reads = () =>
    page.evaluate(
      () =>
        window.marksService.calls.filter(({ op }) => op.name === "marks.page")
          .length,
    );
  const painted = () =>
    page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done)),
        ),
    );
  await painted();
  const before = await reads();
  // 段变高、窗口变矮，看得见的都是读过的。打开时字体晚换上就是这样。
  await page.setViewportSize({ width: 1280, height: 500 });
  await painted();
  await painted();
  expect(await reads()).toBe(before);
  await line(page, 280).scrollIntoViewIfNeeded();
  await expect(card(page, "第280条批注")).toBeAttached();
  expect(await reads()).toBeGreaterThan(before);
});

test.describe("办完以后，所在的那一段整段删掉了", () => {
  const done = (
    kind: Seed["kind"],
    state: Seed["state"] = "resolved",
  ): Seed => ({
    nth: 1,
    quote: "院子",
    body: "办完的那一条",
    gone: true,
    placed: false,
    kind,
    state,
  });
  /** 列全书、不挑状态，才看得到办完的。 */
  const all = async (page: Page, seed: Seed) => {
    await open(page, [comment(1), seed]);
    await press(page, "全书").click();
    await rail(page).getByLabel("状态").selectOption("");
    await expect(card(page, "办完的那一条")).toBeVisible();
    return card(page, "办完的那一条");
  };
  const did = async (page: Page) =>
    (await changes(page)).flatMap(({ changes }) =>
      changes.map(({ kind }) => kind),
    );

  for (const [kind, state] of [
    ["comment", "resolved"],
    ["comment", "rejected"],
    ["note", "resolved"],
    ["highlight", "resolved"],
    ["suggestion", "rejected"],
  ] as const) {
    test(`${kind} ${state}：重新打开做得成`, async ({ page }) => {
      const one = await all(page, done(kind, state));
      await one.getByRole("button", { name: "重新打开" }).click();
      await expect.poll(() => did(page)).toEqual(["decide"]);
      await expect(one).toContainText("位置待确认");
      await expect(page.getByRole("alert")).toBeHidden();
    });
  }

  for (const kind of ["note", "highlight"] as const) {
    test(`${kind}：删掉做得成`, async ({ page }) => {
      const one = await all(page, done(kind));
      await one.getByRole("button", { name: "删掉" }).click();
      await expect.poll(() => did(page)).toEqual(["remove"]);
      await expect(one).toHaveCount(0);
      await expect(page.getByRole("alert")).toBeHidden();
    });
  }

  test("真在别处改过的，照样不做", async ({ page }) => {
    const one = await all(page, done("comment"));
    // 改了马上就点：右栏还没有重读，摆着的是旧的。
    await one.getByRole("button", { name: "重新打开" }).evaluate((again) => {
      const { marks } = window.marksService;
      marks.find(({ body }) => body === "办完的那一条")!.state = "rejected";
      (again as HTMLButtonElement).click();
    });
    await expect(page.getByRole("alert")).toContainText("刚才在别处改过了");
    expect(await did(page)).toEqual([]);
  });
});

test("前一条还在等，再点别的：说一声没有做，等着的做完了自己收掉", async ({
  page,
}) => {
  await open(page, [comment(1), comment(2)]);
  await page.evaluate(() => window.marksService.hold("marks.change"));
  const first = card(page, "第1条批注").getByRole("button", { name: "已处理" });
  const second = card(page, "第2条批注").getByRole("button", {
    name: "已处理",
  });
  await first.click();
  await second.click();
  await expect(page.getByRole("alert")).toContainText("上一步还没有做完");
  await page.evaluate(() => window.marksService.release("marks.change"));
  await expect(card(page, "第1条批注")).toHaveCount(0);
  await expect(page.getByRole("alert")).toBeHidden();
  expect(await changes(page)).toHaveLength(1);
  await second.click();
  await expect(card(page, "第2条批注")).toHaveCount(0);
});

test("手抖点了两下，已经做完了的不打扰", async ({ page }) => {
  await open(page, [comment(1)]);
  await page.evaluate(() => {
    window.app.notice.subscribe((now) => {
      if (now) document.title = "说了一声";
    });
  });
  await press(page, "已处理").dblclick();
  await expect(card(page, "第1条批注")).toHaveCount(0);
  await page.waitForTimeout(500);
  await expect(page.getByRole("alert")).toBeHidden();
  expect(await page.title()).not.toBe("说了一声");
  expect(await changes(page)).toHaveLength(1);
});

test("连着点两张卡片的接受，两条都写进稿件", async ({ page }) => {
  await open(page, [suggestion(1), suggestion(2, "银桂"), suggestion(3)]);
  await expect(cards(page)).toHaveCount(3);
  // 两下之间一点也不等：头一条还在路上。
  await cards(page).evaluateAll((all) => {
    for (const one of all.slice(0, 2)) {
      one.querySelector<HTMLElement>("button.primary")!.click();
    }
  });
  await expect(line(page, 1)).toContainText("丹桂");
  await expect(line(page, 2)).toContainText("银桂");
  await expect(cards(page)).toHaveCount(1);
  await expect(page.getByRole("alert")).toBeHidden();
  expect(await changes(page)).toHaveLength(2);
  await expect(line(page, 3)).toContainText("桂花");
  // 都办完了，选中的是还在的那一张。
  await expect(cards(page).first()).toHaveAttribute("aria-selected", "true");
});

test("排着的几下照点的先后做；等得久的当场说清楚，不悄悄丢掉", async ({
  page,
}) => {
  await open(page, [comment(1), comment(2), comment(3)]);
  await expect(cards(page)).toHaveCount(3);
  const both = (nths: readonly number[]) =>
    cards(page).evaluateAll((all, nths) => {
      for (const nth of nths) {
        all[nth]!.querySelector<HTMLElement>("button.primary")!.click();
      }
    }, nths);
  await both([2, 0]);
  await expect(cards(page)).toHaveCount(1);
  const asked = (await changes(page)).flatMap((one) => one.changes);
  const ids = await page.evaluate(() =>
    window.marksService.marks.map(({ id }) => id),
  );
  expect(asked.map((one) => one.mark)).toEqual([ids[2], ids[0]]);

  // 头一下一直没有回音，又正好盖着别的提示：没做的那一下，盖着的收掉以后也看得到。
  await page.evaluate(() => {
    const { notice } = window.app;
    window.marksService.hold("marks.change");
    notice.set({
      text: "别的提示",
      buttons: [["收起来", () => notice.set(undefined)]],
    });
  });
  await press(page, "加备注").click();
  await line(page, 5).dblclick();
  await rail(page).getByRole("textbox", { name: "备注内容" }).fill("记一笔");
  await both([0]);
  await press(page, "记下").click();
  await page.waitForTimeout(500);
  await expect(page.getByRole("alert")).toContainText("别的提示");
  await page.getByRole("button", { name: "收起来" }).click();
  await expect(page.getByRole("alert")).toContainText("刚点的这一下没有做");
  await expect(
    rail(page).getByRole("textbox", { name: "备注内容" }),
  ).toHaveValue("记一笔");
  await page.evaluate(() => window.marksService.release("marks.change"));
});

test("刚说了没有做，前一下就做完了：话还摆着，看得到", async ({ page }) => {
  await open(page, [comment(1), comment(2)]);
  await expect(cards(page)).toHaveCount(2);
  await page.evaluate(() => {
    window.marksService.hold("marks.change");
    // 话一摆出来，前一下马上有了回音。
    window.app.notice.subscribe((now) => {
      if (now) window.marksService.release("marks.change");
    });
  });
  await cards(page).evaluateAll((all) => {
    for (const one of all) {
      one.querySelector<HTMLElement>("button.primary")!.click();
    }
  });
  await expect(cards(page)).toHaveCount(1);
  await page.waitForTimeout(1000);
  await expect(page.getByRole("alert")).toContainText("刚点的这一下没有做");
  expect(await changes(page)).toHaveLength(1);
  await expect(page.getByRole("alert")).toBeHidden();
});

test("同一张卡片先点接受、马上又点拒绝：接受做成了，后一下说得清", async ({
  page,
}) => {
  await open(page, [suggestion(1)]);
  await expect(cards(page)).toHaveCount(1);
  await cards(page).evaluateAll(([one]) => {
    const press = (name: string) =>
      [...one!.querySelectorAll("button")]
        .find(({ textContent }) => textContent === name)!
        .click();
    press("接受");
    press("拒绝");
  });
  await expect(line(page, 1)).toContainText("丹桂");
  await expect(page.getByRole("alert")).toContainText("改过");
  expect(await changes(page)).toHaveLength(1);
});

test("同一处连点两下高亮，只加一条", async ({ page }) => {
  await open(page);
  await line(page, 1).dblclick();
  await press(page, "高亮").evaluate((button: HTMLElement) => {
    button.click();
    button.click();
  });
  await expect(cards(page)).toHaveCount(1);
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => window.marksService.added.length)).toBe(1);
});

const unseen = (nth: number, why = "same_colour"): Seed => ({
  ...suggestion(nth, "桂花香𠮷了"),
  hidden: [
    { start: 2, end: 3, why: why as never },
    { start: 5, end: 6, why: "too_small" },
  ],
});

test("改上去的字里有原件里看不见的：标出是哪几个，不摆出接受", async ({
  page,
}) => {
  await open(page, [unseen(1), suggestion(2)]);
  const one = card(page, "第1条建议");
  await expect(one.locator("ins")).toHaveText("桂花香𠮷了");
  await expect(one.locator("ins .ai7-hidden")).toHaveText(["香", "了"]);
  await expect(one).toContainText("颜色和底色一样");
  await expect(one).toContainText("字小得看不见");
  await expect(one).toContainText("自己在稿件里改");
  await expect(one.getByRole("button", { name: /接受/ })).toHaveCount(0);
  await expect(one.getByRole("button", { name: "拒绝" })).toBeVisible();
  await expect(card(page, "第2条建议").locator(".ai7-hidden")).toHaveCount(0);
  await one.click();
  await list(page).press("a");
  await page.waitForTimeout(300);
  expect(await changes(page)).toHaveLength(0);

  await press(page, "全书").click();
  await press(page, "批量接受建议").click();
  const batch = rail(page).getByRole("region", { name: "批量处理" });
  await expect(batch).toContainText("下面这 1 条");
  await expect(batch).toContainText("另有 1 条不在里面");
  await expect(batch).toContainText("1 条换上去的字里有原件里看不见的");
  await press(page, "接受这 1 条").click();
  await expect(line(page, 2)).toContainText("丹桂");
  await expect(line(page, 1)).toContainText("桂花开了一半");
});

test("一组里有一条带着看不见的字，整组都不摆出接受；看不到那一条的，列出来时说清楚", async ({
  page,
}) => {
  const group = (place: number, size: number, id = "g") => ({
    bundle: { id: id as never, place, size, written: 0 },
  });
  await open(page, [
    { ...suggestion(1), ...group(1, 2) },
    { ...unseen(2), ...group(2, 2) },
    { ...suggestion(3), ...group(1, 2, "h") },
    { ...unseen(280), ...group(2, 2, "h") },
  ]);
  const near = card(page, "第1条建议");
  await expect(near).toContainText("同一组里");
  await expect(near.getByRole("button", { name: /接受/ })).toHaveCount(0);
  await card(page, "第3条建议")
    .getByRole("button", { name: "接受", exact: true })
    .click();
  const all = rail(page).getByRole("region", { name: "整组接受" });
  await expect(all).toContainText("有原件里看不见的");
  await expect(all.locator("ins .ai7-hidden").first()).toHaveText("香");
  await expect(all.getByRole("button", { name: /接受整组/ })).toBeDisabled();
});

test("只写进去了半组的：写明几条，说清能做什么，不说再接受一次", async ({
  page,
}) => {
  const bundle = { id: "g" as never, place: null, size: 3, written: 0 };
  const returned = { why: "accepted" as const, kept: "v" as never };
  await open(page, [
    { ...suggestion(1), bundle, state: "accepted" },
    { ...suggestion(2), bundle, returned },
    { ...suggestion(3), bundle, returned },
    { ...suggestion(4), returned },
  ]);
  const half = card(page, "第2条建议");
  await expect(half).toContainText("一组 3 条，1 条已经写进稿件");
  await expect(half).toContainText("恢复旧版时退回了");
  await expect(half).not.toContainText("再接受一次");
  await expect(half).toContainText("只办没写进去的");
  await expect(half.getByRole("button", { name: /接受/ })).toHaveCount(0);
  await expect(card(page, "第4条建议")).toContainText("要改就再接受一次");
  await half.getByRole("button", { name: "拒绝", exact: true }).click();
  await expect(cards(page)).toHaveCount(1);
  const states = () =>
    page.evaluate(() => window.marksService.marks.map(({ state }) => state));
  expect(await states()).toEqual(["accepted", "rejected", "rejected", "open"]);

  await rail(page)
    .getByRole("combobox", { name: "状态" })
    .selectOption("rejected");
  await expect(half).toContainText("1 条已经写进稿件");
  await expect(half).toContainText("只办没写进去的");
  await half.getByRole("button", { name: "重新打开" }).click();
  await expect(cards(page)).toHaveCount(0);
  expect(await states()).toEqual(["accepted", "open", "open", "open"]);
});

test("整组都写进了稿件的，不说只写进了几条", async ({ page }) => {
  await open(page, [
    { ...paired(1, 1), state: "accepted" },
    { ...paired(2, 2), state: "accepted" },
  ]);
  await rail(page)
    .getByRole("combobox", { name: "状态" })
    .selectOption("accepted");
  await expect(card(page, "第2条建议")).toContainText("一组 2 条，一起处理");
  await expect(card(page, "第2条建议")).not.toContainText("条已经写进稿件");
});

test("原文里有软回车的，改写框里也能换行；没有的照旧换成空格", async ({
  page,
}) => {
  await open(page, [
    { ...suggestion(1, "丹桂\n银桂"), body: "有换行的" },
    suggestion(2),
  ]);
  const box = rail(page).getByRole("textbox", { name: "改后的文字" });
  const one = card(page, "有换行的");
  await one.getByRole("button", { name: "改一改再接受" }).click();
  await expect(box).toHaveValue("丹桂\n银桂");
  await box.fill("丹桂\r\n金桂\u2028银桂");
  await expect(box).toHaveValue("丹桂\n金桂\n银桂");
  await one.getByRole("button", { name: "照这样接受" }).click();
  await expect(one).toHaveCount(0);
  const [asked] = await changes(page);
  expect(asked!.changes).toMatchObject([{ applied: "丹桂\n金桂\n银桂" }]);

  const other = card(page, "第2条建议");
  await other.getByRole("button", { name: "改一改再接受" }).click();
  await box.fill("金桂\u2028丹桂");
  await expect(box).toHaveValue("金桂 丹桂");
});
