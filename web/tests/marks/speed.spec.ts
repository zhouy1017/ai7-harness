import { type CDPSession, expect, type Page, test } from "@playwright/test";

// 量法照 `tests/framework/`：比页面做事花的时间，两种条数轮着量，各取最少的一轮。
// 两边视野里的标记一样多，都在打字的那几段上，差别只在视野外。

async function busy(cdp: CDPSession): Promise<number> {
  const { metrics } = await cdp.send("Performance.getMetrics");
  return metrics.find(({ name }) => name === "TaskDuration")!.value * 1000;
}

type Spent = Awaited<ReturnType<typeof measure>>;

/** 按键、方向键、组字花的时间，和滚动花的时间。 */
async function measure(page: Page, cdp: CDPSession, marks: number) {
  await page.goto("/tests/marks/page.html");
  await expect(page.getByRole("status")).toHaveText("已保存");
  await page.getByRole("button", { name: "批注", exact: true }).click();
  await page.evaluate((count) => {
    const seeds = Array.from({ length: count }, (_, nth) => ({
      nth: nth < 20 ? nth % 10 : 100 + (nth % 200),
      quote: nth < 20 && nth >= 10 ? "院子" : "桂花",
    }));
    window.marksService.put(seeds);
  }, marks);
  const here = page.locator(".ai7-editor p").nth(8).locator("[data-mark]");
  await expect(here).toHaveCount(2);
  // 打字在带标记的段里。
  await page.locator(".ai7-editor p").nth(8).click();
  await page.keyboard.press("End");
  await page.waitForTimeout(500);

  let before = await busy(cdp);
  for (let nth = 0; nth < 40; nth += 1) await page.keyboard.press("x");
  for (let nth = 0; nth < 20; nth += 1) {
    await page.keyboard.press("ArrowLeft");
  }
  for (let nth = 1; nth <= 10; nth += 1) {
    await cdp.send("Input.imeSetComposition", {
      text: "q".repeat(nth),
      selectionStart: nth,
      selectionEnd: nth,
    });
  }
  await cdp.send("Input.insertText", { text: "秋" });
  await expect(page.getByRole("status")).toHaveText("已保存");
  await page.waitForTimeout(300);
  const keys = (await busy(cdp)) - before;
  await expect(here).toHaveCount(2);

  before = await busy(cdp);
  for (let nth = 0; nth < 90; nth += 1) {
    await page.evaluate(
      (by) =>
        new Promise((done) => {
          scrollBy(0, by);
          requestAnimationFrame(() => setTimeout(done, 20));
        }),
      nth % 30 < 15 ? 120 : -120,
    );
  }
  const scrolling = (await busy(cdp)) - before;
  return { keys, scrolling };
}

test("5,000 条标记时按键耗时和 100 条相差不超过一成", async ({ page }) => {
  test.setTimeout(300_000);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const few: Spent[] = [];
  const many: Spent[] = [];
  for (let round = 0; round < 8; round += 1) {
    // 轮流先量，先量后量的偏差两边摊平。
    for (const count of round % 2 ? [5000, 100] : [100, 5000]) {
      const spent = await measure(page, cdp, count);
      (count === 100 ? few : many).push(spent);
    }
  }
  const least = (all: Spent[], what: keyof Spent) =>
    Math.min(...all.map((one) => one[what]));
  // 一成是按键的要求。滚动一次花的时间短，全部测试一起跑时抖到过 1.12，这里只拦明显变慢。
  for (const [what, most] of [
    ["keys", 1.1],
    ["scrolling", 1.25],
  ] as const) {
    const ratio = least(many, what) / least(few, what);
    console.log(`${what} 耗时 5000 条 / 100 条 = ${ratio.toFixed(2)}`);
    expect(ratio, what).toBeLessThan(most);
  }
});
