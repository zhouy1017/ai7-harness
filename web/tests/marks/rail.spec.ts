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
    { ...suggestion(1), bundle: { id: "g" as never, place: 1, size: 2 } },
    { ...suggestion(2), bundle: { id: "g" as never, place: 2, size: 2 } },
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
  const preview = rail(page).getByRole("region", { name: "批量接受" });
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
  await line(page, 1).click();
  await page.evaluate(() => {
    const [first, second] = [1, 2].map(
      (nth) => document.querySelectorAll(".ai7-editor p")[nth]!.firstChild!,
    );
    getSelection()!.setBaseAndExtent(first!, 4, second!, 3);
  });
  await page.waitForTimeout(100);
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
  await line(page, 0).hover();
  await line(page, 150).evaluate((element) =>
    element.scrollIntoView({ block: "start" }),
  );
  await page.mouse.wheel(0, -120);
  await expect(card(page, "第150条批注")).toBeInViewport();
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
