import {
  type BrowserContext,
  type CDPSession,
  expect,
  type Page,
  test,
} from "@playwright/test";

// 两种条数各开一页，先热身，再轮着量。只算页面线程自己用掉的时间。两边视野里的标记一样多，
// 都在打字的那几段上，差别只在视野外。
//
// 比的是两边的下限：各取最快的几轮。机器忙、即时编译没走完，只会让某几轮偏慢，不会更快；
// 真的随条数变慢，下限本身就高。超了不当场算数：也可能是哪一页从头到尾都偏慢（比如被系统排到
// 慢的核上），换一对新页面接着量。贴着线的也接着量：一对页面量出的数还会晃几个百分点。量过的
// 样本都留着一起算，多量压不掉真的变慢。

const ROUNDS = 6;
const FASTEST = 3;
const PAIRS = 4;
/** 比要求低出这么多才算看清了，不用再量。 */
const CLEAR = 0.05;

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

/** 开一对新页面量几轮，样本记到 `spent` 里。 */
async function sample(
  context: BrowserContext,
  spent: [Spent[], Spent[]],
  pair: number,
) {
  // 哪一种先开也轮着换。
  const order = pair % 2 ? ([1, 0] as const) : ([0, 1] as const);
  const sides: Side[] = [];
  for (const which of order) {
    sides[which] = await ready(await context.newPage(), [100, 5000][which]!);
  }
  for (const which of order) await once(sides[which]!);
  for (let round = 0; round < ROUNDS; round += 1) {
    // 轮流先量，先量后量的偏差两边摊平。
    for (const which of round % 2 ? ([1, 0] as const) : ([0, 1] as const)) {
      spent[which].push(await once(sides[which]!));
    }
  }
  for (const side of sides) await side.page.close();
}

/** 5,000 条那边最快几轮的和，比 100 条那边的。 */
function ratio([few, many]: [Spent[], Spent[]], what: keyof Spent): number {
  const floor = (all: Spent[]) =>
    all
      .map((one) => one[what])
      .sort((a, b) => a - b)
      .slice(0, FASTEST)
      .reduce((sum, one) => sum + one, 0);
  return floor(many) / floor(few);
}

// 一成是按键的要求。滚动一次花的时间短，抖得大一些。
const MOST = { keys: 1.1, scrolling: 1.2 } as const;

test("5,000 条标记时按键耗时和 100 条相差不超过一成", async ({ context }) => {
  test.setTimeout(600_000);
  const spent: [Spent[], Spent[]] = [[], []];
  const within = (spare: number) =>
    ratio(spent, "keys") < MOST.keys - spare &&
    ratio(spent, "scrolling") < MOST.scrolling - spare;
  for (let pair = 0; pair < PAIRS; pair += 1) {
    await sample(context, spent, pair);
    for (const what of ["keys", "scrolling"] as const) {
      const now = ratio(spent, what).toFixed(2);
      console.log(`第 ${pair + 1} 对页面后，${what} 5000 条 / 100 条 = ${now}`);
    }
    if (within(CLEAR)) break;
  }
  // 超了的时候要看得出是哪几轮、哪一边。
  if (!within(0)) console.log(JSON.stringify(spent));
  for (const what of ["keys", "scrolling"] as const) {
    expect(ratio(spent, what), what).toBeLessThan(MOST[what]);
  }
});
