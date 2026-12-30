import { type CDPSession, expect, type Page, test } from "@playwright/test";
import { LINE_START } from "../support/keys";

// 正式的页面、会话和编辑器，配假的服务。看的是界面框架会不会打搅编辑器。
// 组字用浏览器调试协议模拟，不等于真的输入法。

const paragraph = (page: Page, index: number) =>
  page.locator(".ai7-editor p").nth(index);
const editor = (page: Page) => page.locator(".ai7-editor");
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const status = (page: Page) => page.getByRole("status");

const calls = (page: Page) => page.evaluate(() => window.harness.calls);
const commits = async (page: Page) =>
  (await calls(page)).flatMap((call) =>
    call.mode === "write" && call.op.name === "manuscript.commit_edit"
      ? [call.op.params.changes.map((one) => one.kind === "text" && one.text)]
      : [],
  );
/** 打开时整份读的：状态、书目，两页正文，脚注和尾注各一页，标记的计数和眼前几段的标记。 */
const OPENING = [
  "system.status",
  "library.books",
  "manuscript.paragraphs",
  "manuscript.paragraphs",
  "manuscript.paragraphs",
  "manuscript.paragraphs",
  "marks.counts",
  "marks.page",
];
/** 读过什么：`loads` 是整份读的，`checks` 只核对版本。 */
const reads = async (page: Page) => {
  const all = (await calls(page)).filter((call) => call.mode === "read");
  return {
    loads: all
      .filter(({ known }) => known === undefined)
      .map(({ op }) => op.name),
    checks: all.filter(({ known }) => known !== undefined),
  };
};
const redraw = (page: Page) => page.evaluate(() => window.harness.redraw());

const selection = (page: Page) =>
  page.evaluate(() => window.harness.selection());

/** 光标在这一段的第几个字，编辑器认定的，不是浏览器里显示的。 */
const caret = async (page: Page, index = 1) => {
  const { from } = await selection(page);
  const before = await editor(page)
    .locator("p")
    .evaluateAll((all, index) => {
      return all.slice(0, index).map((one) => one.textContent!.length + 2);
    }, index);
  // 段落外面还包着一截，多占一格。
  return from - 2 - before.reduce((sum, one) => sum + one, 0);
};

const compose = (cdp: CDPSession, text: string) =>
  cdp.send("Input.imeSetComposition", {
    text,
    selectionStart: text.length,
    selectionEnd: text.length,
  });

test.beforeEach(async ({ page }) => {
  await page.goto("/tests/framework/page.html");
  await expect(status(page)).toHaveText("已保存");
  // 下面摆卡片会把正式的标记插件换掉。眼前的标记比“已保存”晚一点才读，等它发出去了再换。
  await expect
    .poll(async () => (await calls(page)).map(({ op }) => op.name))
    .toContain("marks.page");
  await page.evaluate(() => window.harness.setMarks(100));
  await expect(page.locator(".rail article")).toHaveCount(20);
  // 不用第一段：刚聚焦的 200 毫秒里光标跑到全文开头，编辑器会当成浏览器的毛病改回去。
  await paragraph(page, 1).click();
  await page.keyboard.press(LINE_START);
  await expect.poll(() => caret(page)).toBe(0);
});

test.describe("失焦", () => {
  test("旁边怎么重画，光标都不动", async ({ page }) => {
    await page.keyboard.type("一");
    await redraw(page);
    await page.keyboard.type("二");
    await expect(status(page)).toHaveText("已保存");
    await page.keyboard.type("三");
    await expect(editor(page)).toBeFocused();
    await expect(paragraph(page, 1)).toHaveText(/^一二三/);
  });

  test("点卡片上的按钮，按钮没了，焦点回到原处接着打", async ({ page }) => {
    await page.keyboard.type("甲");
    await button(page, "接受 3").click();
    await expect(button(page, "接受 3")).toHaveCount(0);
    await expect(page.locator(".rail article")).toHaveCount(19);
    await expect(editor(page)).toBeFocused();
    await page.keyboard.type("乙");
    await expect(paragraph(page, 1)).toHaveText(/^甲乙/);
    await expect(page.locator(".ai7-editor .mark[data-mark='3']")).toHaveCount(
      0,
    );
  });

  test("在卡片里打字时，稿件重画不抢焦点，也不丢字", async ({ page }) => {
    await page.keyboard.type("稿");
    const input = page.getByLabel("改成 5", { exact: true });
    await input.click();
    await page.keyboard.type("前");
    // 稿件里刚打的字这时才交出去、存好，状态和卡片都会重画。
    await expect.poll(() => commits(page)).toEqual([["稿"]]);
    await expect(status(page)).toHaveText("已保存");
    await redraw(page);
    await expect(input).toBeFocused();
    await page.keyboard.type("后");
    await expect(input).toHaveValue("前后");
    await expect(page.locator(".reply").nth(5)).toHaveText("前后");
  });
});

test.describe("组字", () => {
  test("组字途中状态和卡片重画，不打断", async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    await page.keyboard.type("甲");
    await compose(cdp, "q");
    // 前面打的这时交出去，回执回来，状态变两次。
    await expect.poll(() => commits(page)).toEqual([["甲"]]);
    await redraw(page);
    await compose(cdp, "qiu");
    await redraw(page);
    await compose(cdp, "qiuye");
    await expect(paragraph(page, 1)).toHaveText(/^甲qiuye/);
    await cdp.send("Input.insertText", { text: "秋夜" });
    await expect(paragraph(page, 1)).toHaveText(/^甲秋夜[^a-z]/);
    await expect.poll(() => commits(page)).toEqual([["甲"], ["秋夜"]]);
  });

  test("在标记上组字，标记和文字都对", async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    const mark = page.locator(".ai7-editor .mark").first();
    const before = await mark.textContent();
    // 光标放进第一条标记的中间。
    const inside = await page.evaluate(() => {
      const text = document.querySelector(".ai7-editor .mark")!.firstChild!;
      getSelection()!.collapse(text, 2);
      return new Promise<number>((done) =>
        setTimeout(() => done(window.harness.selection().from), 50),
      );
    });
    expect(inside).toBeGreaterThan(0);
    for (const text of ["z", "zi"]) await compose(cdp, text);
    await redraw(page);
    await cdp.send("Input.insertText", { text: "字" });
    const after = `${before!.slice(0, 2)}字${before!.slice(2)}`;
    await expect(mark).toHaveText(after);
    await expect(page.locator(".rail q").first()).toHaveText(after);
    await expect.poll(() => commits(page)).toEqual([["字"]]);
  });

  test("卡片的输入框里组字，重画不打断", async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    const input = page.getByLabel("改成 5", { exact: true });
    await input.click();
    await compose(cdp, "q");
    await redraw(page);
    await compose(cdp, "qiu");
    await redraw(page);
    await cdp.send("Input.insertText", { text: "秋" });
    await expect(input).toHaveValue("秋");
    await expect(input).toBeFocused();
    await expect(page.locator(".reply").nth(5)).toHaveText("秋");
  });
});

test.describe("切走再切回", () => {
  const scroll = (page: Page) =>
    page
      .locator(".view")
      .first()
      .evaluate((view) => view.scrollTop);

  test("编辑器还是那一个，选区和滚动都在，只核对一次", async ({ page }) => {
    const root = await editor(page).elementHandle();
    await page
      .locator(".view")
      .first()
      .evaluate((view) => {
        view.scrollTop = 3000;
      });
    await paragraph(page, 60).click();
    await page.keyboard.press(LINE_START);
    for (let n = 0; n < 3; n++) await page.keyboard.press("Shift+ArrowRight");
    await expect
      .poll(async () => {
        const { from, to } = await selection(page);
        return to - from;
      })
      .toBe(3);
    const before = await selection(page);
    const chosen = await page.evaluate(() => getSelection()!.toString());
    const top = await scroll(page);
    expect(top).toBeGreaterThan(1000);
    const asked = (await calls(page)).length;

    await button(page, "总览").click();
    await expect(editor(page)).toBeHidden();
    await page.getByLabel("查找").click();
    // 收起来的稿件不理键盘。
    await page.keyboard.type("找");
    await button(page, "回稿件").click();

    await expect(editor(page)).toBeFocused();
    expect(await root!.evaluate((one) => one.isConnected)).toBe(true);
    expect(await scroll(page)).toBe(top);
    expect(await selection(page)).toEqual(before);
    await page.waitForTimeout(1000);
    expect((await calls(page)).slice(asked)).toEqual([
      expect.objectContaining({ mode: "read", known: 1 }),
    ]);
    const text = (await paragraph(page, 60).textContent())!;
    await page.keyboard.type("换");
    await expect(paragraph(page, 60)).toHaveText(text.replace(chosen, "换"));
  });

  test("刚打的字还没交就切走，字还在，也交了", async ({ page }) => {
    await page.keyboard.type("没交的");
    await button(page, "总览").click();
    await button(page, "回稿件").click();
    await page.keyboard.type("接着打");
    await expect(paragraph(page, 1)).toHaveText(/^没交的接着打/);
    await expect(status(page)).toHaveText("已保存");
    await expect
      .poll(async () => (await commits(page)).flat().join(""))
      .toBe("没交的接着打");
    // 切回来时字交完了没有，两种都可能；交完了就要核对一次。
    const { loads, checks } = await reads(page);
    expect(loads).toEqual(OPENING);
    expect(checks.length).toBeLessThanOrEqual(1);
  });

  test("字交完了才切回，只核对一次，接着打的也都在", async ({ page }) => {
    await page.keyboard.type("交完的");
    await button(page, "总览").click();
    // 先等它交出去：刚打完字那一刻，状态可能还是上一次的“已保存”。
    await expect.poll(() => commits(page)).toEqual([["交完的"]]);
    await expect(page.getByRole("status", { includeHidden: true })).toHaveText(
      "已保存",
    );
    await button(page, "回稿件").click();
    await page.keyboard.type("接着打");
    await expect(paragraph(page, 1)).toHaveText(/^交完的接着打/);
    await expect.poll(() => commits(page)).toEqual([["交完的"], ["接着打"]]);
    await expect(status(page)).toHaveText("已保存");
    await expect(paragraph(page, 1)).toHaveText(/^交完的接着打/);
    const { loads, checks } = await reads(page);
    expect(loads).toEqual(OPENING);
    expect(checks).toEqual([expect.objectContaining({ known: 2 })]);
  });

  test("组字没结束就切走，字不丢不重", async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    const before = await paragraph(page, 1).textContent();
    await compose(cdp, "qiu");
    await button(page, "总览").click();
    await button(page, "回稿件").click();
    await page.keyboard.type("后");
    // 模拟的组字在失焦时原样留下拼音。
    await expect(paragraph(page, 1)).toHaveText(`qiu后${before}`);
    await expect
      .poll(async () => (await commits(page)).flat().join(""))
      .toBe("qiu后");
  });
});

// `@timing` 见 `marks/speed.spec.ts`。
test("按键和组字的耗时不随标记总数变", { tag: "@timing" }, async ({ page }) => {
  test.setTimeout(120_000);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  /** 页面主线程到现在一共忙了多久，毫秒。 */
  const busy = async () => {
    // 等到这一帧画完。
    await page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done)),
        ),
    );
    const { metrics } = await cdp.send("Performance.getMetrics");
    return metrics.find(({ name }) => name === "TaskDuration")!.value * 1000;
  };
  const keys = async () => {
    const before = await busy();
    for (let n = 0; n < 10; n++) {
      await page.keyboard.press("a");
      await busy();
    }
    return (await busy()) - before;
  };
  const composition = async () => {
    const before = await busy();
    for (let n = 0; n < 3; n++) {
      for (const text of ["q", "qiu", "qiuye"]) {
        await compose(cdp, text);
        await busy();
      }
      await cdp.send("Input.insertText", { text: "秋夜" });
      await busy();
    }
    return (await busy()) - before;
  };

  // 两种总数轮着量，各取最快的一次：机器忙只会让数字变大，不会变小。
  const best = new Map(
    [100, 5000].map((total) => [total, [Infinity, Infinity]]),
  );
  for (let round = 0; round < 6; round++) {
    for (const [total, [key, word]] of best) {
      await page.evaluate((total) => window.harness.setMarks(total), total);
      await expect(page.locator(".rail")).toContainText(`一共 ${total} 条`);
      best.set(total, [
        Math.min(key!, await keys()),
        Math.min(word!, await composition()),
      ]);
    }
  }
  const [few, many] = [best.get(100)!, best.get(5000)!];
  const ratios = many.map((one, index) => one / few[index]!);
  test.info().annotations.push({ type: "比值", description: ratios.join(" ") });
  // 要求是相差不超过一成（NFR-PERF-02），这里留出机器抖动的余地。
  // 视野外的标记也跟着画或者跟着算，比值会到两三倍以上。
  for (const ratio of ratios) expect(ratio).toBeLessThan(1.5);
});
