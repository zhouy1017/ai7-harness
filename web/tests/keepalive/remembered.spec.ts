import { expect, type Page, test } from "@playwright/test";
import {
  button,
  editor,
  line,
  open,
  openBook,
  painted,
  reopen,
  status,
  title,
} from "./support";

// 每本书记住上次的工作区、读到哪里、右栏和标记栏的筛选。记在这台电脑上，不进库。

const top = async (page: Page, nth: number) =>
  (await line(page, nth).boundingBox())!.y;
const readTo = async (page: Page, nth: number) => {
  await line(page, nth).evaluate((one) => {
    one.scrollIntoView();
    // 停在一段的中间，不是正好一段的开头。
    scrollBy(0, -90);
  });
  await painted(page);
};
/** 记下来要一小会儿。 */
const noted = (page: Page) => page.waitForTimeout(1300);

test("关了再打开，回到上次读的那一行，右栏和筛选也照旧", async ({ page }) => {
  await open(page);
  await button(page, "批注").click();
  const scope = page.getByRole("combobox").nth(1);
  await expect(scope).toBeVisible();
  const boxes = page.getByRole("complementary").getByRole("combobox");
  const values = () =>
    boxes.evaluateAll((all) =>
      all.map((one) => (one as HTMLSelectElement).value),
    );
  const usual = await values();
  for (const box of await boxes.all()) {
    await box.selectOption({ index: 1 });
  }
  const picked = await values();
  expect(picked).not.toEqual(usual);
  await readTo(page, 90);
  const before = await top(page, 90);
  await noted(page);

  await reopen(page);
  await expect(status(page)).toHaveText("已保存");
  await painted(page);
  expect(Math.abs((await top(page, 90)) - before)).toBeLessThanOrEqual(1);
  await expect(page.getByRole("complementary")).toHaveAccessibleName("批注");
  expect(await values()).toEqual(picked);
  // 光标在读的那一处，接着打字不会跳回开头。
  await expect(editor(page)).toBeFocused();
  const at = await page.evaluate(() => {
    const { bottom } = getSelection()!.getRangeAt(0).getBoundingClientRect();
    return bottom;
  });
  expect(at).toBeGreaterThan(80);
  expect(at).toBeLessThan(400);

  // 别的书不跟着变。
  await openBook(page, "乙书");
  await expect(page.getByRole("complementary")).toHaveCount(0);
  expect(await page.evaluate(() => scrollY)).toBe(0);
});

test("正文的字体来得慢，也回到同一行", async ({ page }) => {
  await open(page);
  await readTo(page, 100);
  const before = await top(page, 100);
  await noted(page);
  // 页面最多等三秒，超过就先摆出来、差几个像素。所以不按时长拖：字体扣住，稿件读完了就放行。
  let send = (): void => {};
  const late = new Promise<void>((resolve) => (send = resolve));
  let wanted = 0;
  await page.route("**/NotoSerifSC-*", async (route) => {
    wanted += 1;
    await late;
    await route.continue();
  });
  const here = page.url();
  await page.goto("about:blank");
  // 字体没到，“装好了”那一下也不会到。
  await page.goto(here, { waitUntil: "commit" });
  await page.waitForFunction(() =>
    window.library?.calls.some(({ op }) => op.name === "manuscript.paragraphs"),
  );
  expect(wanted).toBeGreaterThan(0);
  // 这本书一次就读完。答复按先后送，后问的这一句有了回话，稿件一定早到了。
  await page.evaluate(() => window.app.client.read({ name: "system.status" }));
  await painted(page);
  expect(await editor(page).locator("p").count()).toBe(0);
  send();
  await expect(status(page)).toHaveText("已保存");
  await page.evaluate(() => document.fonts.ready);
  await painted(page);
  expect(Math.abs((await top(page, 100)) - before)).toBeLessThanOrEqual(1);
});

test("上次停在交付，回来还在交付；从那里到稿件，还是读到的地方", async ({
  page,
}) => {
  await open(page);
  await readTo(page, 90);
  const before = await top(page, 90);
  await noted(page);
  await button(page, "交付").click();
  await reopen(page);
  await expect(title(page)).toHaveText("甲书");
  await expect(button(page, "交付")).toHaveAttribute("aria-current", "page");
  await expect(status(page)).toHaveText("已保存");
  await button(page, "稿件").click();
  await painted(page);
  await painted(page);
  expect(Math.abs((await top(page, 90)) - before)).toBeLessThanOrEqual(1);
  // 别的书各有各的。
  await openBook(page, "乙书");
  await expect(button(page, "稿件")).toHaveAttribute("aria-current", "page");
});

test("滚回最前面，就不记了", async ({ page }) => {
  await open(page);
  await readTo(page, 90);
  await noted(page);
  await page.evaluate(() => scrollTo(0, 0));
  await noted(page);
  await reopen(page);
  await expect(status(page)).toHaveText("已保存");
  await painted(page);
  expect(await page.evaluate(() => scrollY)).toBe(0);
});

test("记下的那一段没有了、记的东西读不懂，照样从头打开", async ({ page }) => {
  await open(page);
  for (const broken of [
    `{"format":1,"side":"marks","at":{"paragraph":"没有这一段","at":3,"top":200}}`,
    `{"format":1,"page":"没有这一页","side":"没有这一栏","at":5,"marks":7}`,
    `不是`,
    `{"format":99}`,
  ]) {
    await page.evaluate((broken) => {
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith("ai7-book")) localStorage.setItem(key, broken);
      }
      localStorage.setItem("ai7-book book-0", broken);
    }, broken);
    await reopen(page);
    await expect(status(page)).toHaveText("已保存");
    await expect(line(page, 0)).toBeInViewport();
  }
});

test("记的只有位置，没有稿件里的字", async ({ page }) => {
  await open(page);
  await button(page, "批注").click();
  await readTo(page, 90);
  await noted(page);
  const all = await page.evaluate(() =>
    Object.entries(localStorage)
      .filter(([key]) => key !== "service")
      .map(([key, value]) => key + String(value))
      .join("\n"),
  );
  expect(all).toContain("ai7-book book-0");
  expect(all).not.toMatch(/桂花|甲书|石阶/);
});
