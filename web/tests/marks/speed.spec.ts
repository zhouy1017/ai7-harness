import { expect, test } from "@playwright/test";

// 量法照 `tests/framework/`：比页面做事花的时间，两种条数轮着量，各取最少的一轮。
// 两边视野里的标记一样多，差别只在视野外。

test("5,000 条标记时按键耗时和 100 条相差不超过一成", async ({ page }) => {
  test.setTimeout(240_000);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const busy = async (): Promise<number> => {
    const { metrics } = await cdp.send("Performance.getMetrics");
    return metrics.find(({ name }) => name === "TaskDuration")!.value * 1000;
  };
  const measure = async (marks: number): Promise<number> => {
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
    await expect(page.locator(".ai7-editor [data-mark]")).toHaveCount(20);
    await page.locator(".ai7-editor p").nth(12).click();
    await page.keyboard.press("End");
    await page.waitForTimeout(500);
    const before = await busy();
    for (let nth = 0; nth < 60; nth += 1) await page.keyboard.press("x");
    const spent = (await busy()) - before;
    await expect(page.getByRole("status")).toHaveText("已保存");
    return spent;
  };
  const few: number[] = [];
  const many: number[] = [];
  for (let round = 0; round < 8; round += 1) {
    few.push(await measure(100));
    many.push(await measure(5000));
  }
  const ratio = Math.min(...many) / Math.min(...few);
  console.log(`按键耗时 5000 条 / 100 条 = ${ratio.toFixed(2)}`);
  expect(ratio).toBeLessThan(1.1);
});
