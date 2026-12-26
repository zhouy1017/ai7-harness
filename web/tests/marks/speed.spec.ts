import {
  type BrowserContext,
  type CDPSession,
  expect,
  type Page,
  test,
} from "@playwright/test";
import { LINE_END } from "../support/keys";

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

/** 到现在为止的累计数。量一段事就是前后两次相减。 */
type Meter = (cdp: CDPSession) => Promise<number>;

async function busy(cdp: CDPSession): Promise<number> {
  const { metrics } = await cdp.send("Performance.getMetrics");
  return metrics.find(({ name }) => name === "TaskDuration")!.value * 1000;
}

interface Side {
  page: Page;
  cdp: CDPSession;
  /** 打字的那一段原来多长。 */
  length: number;
  meter: Meter;
}

async function ready(
  page: Page,
  marks: number,
  meter: Meter = busy,
  arm: (cdp: CDPSession) => Promise<unknown> = (cdp) =>
    cdp.send("Performance.enable", { timeDomain: "threadTicks" }),
): Promise<Side> {
  const cdp = await page.context().newCDPSession(page);
  await arm(cdp);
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
  return { page, cdp, length, meter };
}

type Spent = Awaited<ReturnType<typeof once>>;

/** 按键、方向键、组字花了多少，和滚动花了多少。 */
async function once({ page, cdp, length, meter }: Side) {
  await page.bringToFront();
  // 打字在带标记的段里。
  await page.locator(".ai7-editor p").nth(8).click();
  await page.keyboard.press(LINE_END);
  // 打在段末：删回原样靠的就是这个。
  await expect
    .poll(() =>
      page.evaluate(() => {
        const at = getSelection()!;
        const paragraph = at.anchorNode!.parentElement!.closest("p")!;
        const after = document.createRange();
        after.setStart(at.anchorNode!, at.anchorOffset);
        after.setEnd(paragraph, paragraph.childNodes.length);
        return after.toString();
      }),
    )
    .toBe("");
  await page.waitForTimeout(100);

  let before = await meter(cdp);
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
  const keys = (await meter(cdp)) - before;

  before = await meter(cdp);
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
  const scrolling = (await meter(cdp)) - before;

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
  // 托管 Mac 上只打印不卡线，那里靠下面数执行次数的一条把关。定这条例外时量到的忽快忽慢（同样
  // 100 条标记按键一轮 153 到 505 毫秒），是这里当时直接按 End、在 Mac 上打错了地方时量的；改对以
  // 后在自己的 Mac 上很稳，托管机上还没重量过。
  if (process.env.CI && process.platform === "darwin") return;
  for (const what of ["keys", "scrolling"] as const) {
    expect(ratio(spent, what), what).toBeLessThan(MOST[what]);
  }
});

// 不看时间，数页面做同样的事执行了多少次代码块，机器快慢不相干。只数产品和依赖库的脚本：假服务
// 随标记条数干活，不算。
//
// 数不到的：引擎自带的查找、排序、拷贝（`includes`、`indexOf`、展开、`new Set(数组)`、
// `JSON.stringify` 之类，带回调的回调数得到），和浏览器自己的排版、绘制。所以另外比排版次数、重算
// 样式次数和页面上的元素个数；引擎里头的循环只有上面计时那条看得见。
// 做的事没多、只是白耗时间的（忙等、同样的次数做得更慢）也数不准，同样归计时那条。
async function arm(cdp: CDPSession): Promise<void> {
  await cdp.send("Performance.enable");
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.startPreciseCoverage", {
    callCount: true,
    detailed: true,
  });
}

/** 每页一本账：取一次，引擎里的计数就清零，这里接着累加。 */
function counter(): Meter {
  let total = 0;
  return async (cdp) => {
    const { result } = await cdp.send("Profiler.takePreciseCoverage");
    for (const { url, functions } of result) {
      if (!url.startsWith("http") || url.includes("/tests/")) continue;
      for (const { ranges } of functions) {
        for (const range of ranges) total += range.count;
      }
    }
    return total;
  };
}

/** 浏览器替页面做的事里数得出次数的几样。 */
async function drawn(cdp: CDPSession) {
  const { metrics } = await cdp.send("Performance.getMetrics");
  const of = (wanted: string) =>
    metrics.find(({ name }) => name === wanted)!.value;
  return { layouts: of("LayoutCount"), styles: of("RecalcStyleCount") };
}

/**
 * 原地挪一个像素：不换段、不重读，每一帧本来没什么可做，多做的事显得出来。按时间量太碎量不准，
 * 只数次数。
 */
async function still({ page, cdp, meter }: Side): Promise<number> {
  const before = await meter(cdp);
  await page.evaluate(async () => {
    for (let nth = 0; nth < 30; nth += 1) {
      scrollBy(0, nth % 2 ? -1 : 1);
      await new Promise((done) =>
        requestAnimationFrame(() => setTimeout(done)),
      );
    }
  });
  return (await meter(cdp)) - before;
}

test("5,000 条标记时执行次数和 100 条相差不超过一成", async ({ context }) => {
  test.setTimeout(300_000);
  const measure = async (marks: number) => {
    const page = await context.newPage();
    const side = await ready(page, marks, counter(), arm);
    await once(side);
    const before = await drawn(side.cdp);
    const total = { keys: 0, scrolling: 0, frames: 0 };
    for (let round = 0; round < 3; round += 1) {
      const spent = await once(side);
      total.keys += spent.keys;
      total.scrolling += spent.scrolling;
      total.frames += await still(side);
    }
    const after = await drawn(side.cdp);
    const elements = await page.evaluate(
      () => document.getElementsByTagName("*").length,
    );
    await page.close();
    return {
      ...total,
      layouts: after.layouts - before.layouts,
      styles: after.styles - before.styles,
      // 页面上实际摆着几个元素。引擎的节点数还算着没回收的，一次一个样，不用。
      elements,
    };
  };
  const few = await measure(100);
  const many = await measure(5000);
  const most = {
    ...MOST,
    frames: MOST.scrolling,
    layouts: 1.1,
    styles: 1.1,
    elements: 1.1,
  };
  for (const what of Object.keys(most) as (keyof typeof most)[]) {
    const ratio = many[what] / few[what];
    console.log(
      `${what} 次数 5000 条 / 100 条 = ${ratio.toFixed(3)}（${many[what]} / ${few[what]}）`,
    );
    expect.soft(ratio, what).toBeLessThan(most[what]);
  }
});
