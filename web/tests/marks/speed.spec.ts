import { type CDPSession, expect, type Page, test } from "@playwright/test";

// 两种条数各开一页，只开一次，先热身，再轮着量，逐轮相比。只算页面线程自己用掉的时间，
// 机器上别的事抢得少。两边视野里的标记一样多，都在打字的那几段上，差别只在视野外。

const ROUNDS = 5;

async function busy(cdp: CDPSession): Promise<number> {
  const { metrics } = await cdp.send("Performance.getMetrics");
  return metrics.find(({ name }) => name === "TaskDuration")!.value * 1000;
}

interface Side {
  page: Page;
  cdp: CDPSession;
  /** 打字的那一段原来多长。 */
  length: number;
}

async function ready(page: Page, marks: number): Promise<Side> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable", { timeDomain: "threadTicks" });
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
  const length = await page.evaluate(
    () => window.app.current!.editor!.paragraphs()[8]!.text.length,
  );
  return { page, cdp, length };
}

type Spent = Awaited<ReturnType<typeof once>>;

/** 按键、方向键、组字花的时间，和滚动花的时间。 */
async function once({ page, cdp, length }: Side) {
  await page.bringToFront();
  // 打字在带标记的段里。
  await page.locator(".ai7-editor p").nth(8).click();
  await page.keyboard.press("End");
  await page.waitForTimeout(100);

  let before = await busy(cdp);
  for (let nth = 0; nth < 120; nth += 1) await page.keyboard.press("x");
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
  await page.waitForTimeout(150);
  const keys = (await busy(cdp)) - before;

  before = await busy(cdp);
  await page.evaluate(async () => {
    for (let nth = 0; nth < 20; nth += 1) {
      scrollBy(0, nth < 10 ? 120 : -120);
      // 一帧里多来几次滚动事件：挂在事件上的事每次多做一点，也显得出来。
      for (let more = 0; more < 20; more += 1) {
        dispatchEvent(new Event("scroll"));
      }
      await new Promise((done) =>
        requestAnimationFrame(() => setTimeout(done, 20)),
      );
    }
  });
  const scrolling = (await busy(cdp)) - before;

  // 打的字撤掉太慢，直接删回原样，下一轮从同样的长度开始。
  await page.evaluate((start) => {
    const { editor } = window.app.current!;
    const paragraph = editor!.paragraphs()[8]!;
    const end = paragraph.text.length;
    editor!.replace({ paragraph: paragraph.id, start, end }, "");
  }, length);
  await expect(page.getByRole("status")).toHaveText("已保存");
  await page.waitForTimeout(100);
  return { keys, scrolling };
}

test("5,000 条标记时按键耗时和 100 条相差不超过一成", async ({ context }) => {
  test.setTimeout(120_000);
  const [first, second] = [await context.newPage(), await context.newPage()];
  const sides = [await ready(first, 100), await ready(second, 5000)] as const;
  for (const side of sides) await once(side);
  const spent: [Spent[], Spent[]] = [[], []];
  for (let round = 0; round < ROUNDS; round += 1) {
    // 轮流先量，先量后量的偏差两边摊平。
    for (const which of round % 2 ? ([1, 0] as const) : ([0, 1] as const)) {
      spent[which].push(await once(sides[which]));
    }
  }
  // 每一轮里两边前后脚量的，先逐轮相比再取中间那个：机器一时忙一时闲，只坏掉一两轮。
  const middle = (what: keyof Spent) => {
    const [few, many] = spent;
    const ratios = many.map((one, round) => one[what] / few[round]![what]);
    return ratios.sort((a, b) => a - b)[ratios.length >> 1]!;
  };
  // 一成是按键的要求。滚动一次花的时间短，抖得大一些。
  for (const [what, most] of [
    ["keys", 1.1],
    ["scrolling", 1.2],
  ] as const) {
    const ratio = middle(what);
    console.log(`${what} 耗时 5000 条 / 100 条 = ${ratio.toFixed(2)}`);
    expect(ratio, what).toBeLessThan(most);
  }
});
