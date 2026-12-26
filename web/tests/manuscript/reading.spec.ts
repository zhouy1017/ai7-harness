import { expect, type Page, test } from "@playwright/test";
import {
  button,
  caret,
  line,
  notice,
  open,
  painted,
  resize,
  same,
  slowDown,
  status,
  undo,
} from "./support";

// 查找替换、目录，和“正在读的那一行不动”。

const search = (page: Page) => page.getByRole("search");
const count = (page: Page) => search(page).locator("[aria-live]");

test.beforeEach(async ({ page }) => {
  await open(page);
  await page.evaluate(() => document.fonts.ready);
  // Chromium 自己会留住一部分，Mac 的窗口不会。产品里关掉了，这里过了，两边就都过。
  const anchored = await page.evaluate(
    () =>
      CSS.supports("overflow-anchor", "none") &&
      getComputedStyle(document.documentElement).overflowAnchor !== "none",
  );
  expect(anchored).toBe(false);
});

test("查找：先说一共几处，从光标往后一处一处看", ({ page }) => looked(page));
test("机器慢八倍，查找照样一处一处看", async ({ page }) => {
  await slowDown(page, 8);
  await looked(page);
});

async function looked(page: Page): Promise<void> {
  await caret(page, 8, "start");
  await button(page, "查找替换").click();
  await page.getByLabel("查找内容").fill("河水");
  await expect(count(page)).toHaveText("一共 150 处");
  await page.keyboard.press("Enter");
  // 第 5、6、7 段各有 1、2、3 处，第 8 段从第 7 处起。
  await expect(count(page)).toHaveText("第 7 处，一共 150 处");
  await expect(page.locator(".ai7-found")).toHaveText("河水");
  await expect(page.locator(".ai7-found")).toBeInViewport();
  await expect(page.getByLabel("查找内容")).toBeFocused();
  for (let nth = 0; nth < 30; nth += 1) await button(page, "下一处").click();
  await expect(count(page)).toHaveText("第 37 处，一共 150 处");
  await expect(page.locator(".ai7-found")).toBeInViewport();
  await button(page, "上一处").click();
  await expect(count(page)).toHaveText("第 36 处，一共 150 处");
  await page.keyboard.press("Escape");
  await expect(search(page)).toHaveCount(0);
  await expect(page.locator(".ai7-found")).toHaveCount(0);
  await expect(page.locator(".ai7-editor")).toBeFocused();
}

test("查找栏一出来就能打字，不会打到稿件里", async ({ page }) => {
  const focused = await page.evaluate(async () => {
    window.app.current!.finding.set(true);
    // 栏一画上就看，页面别的事都还没有轮到。
    await new Promise<void>((done) => {
      const seen = new MutationObserver(() => {
        if (!document.querySelector("[role=search]")) return;
        seen.disconnect();
        done();
      });
      seen.observe(document.body, { subtree: true, childList: true });
    });
    return document.activeElement?.getAttribute("aria-label");
  });
  expect(focused).toBe("查找内容");
});

test("处数刚显示出来就按下一处，按的算数", async ({ page }) => {
  await caret(page, 8, "start");
  await button(page, "查找替换").click();
  await page.evaluate(() => {
    const bar = document.querySelector<HTMLFormElement>("[role=search]")!;
    // 字一换上就按，页面别的事都还没有轮到。
    const seen = new MutationObserver(() => {
      if (!bar.textContent!.includes("一共 150 处")) return;
      seen.disconnect();
      bar.requestSubmit();
    });
    seen.observe(bar, { subtree: true, childList: true, characterData: true });
  });
  await page.getByLabel("查找内容").fill("河水");
  await expect(count(page)).toHaveText("第 7 处，一共 150 处");
  await expect(page.locator(".ai7-found")).toHaveText("河水");
});

test("还没找完就按回车，找到以后跳过去；换了词的不去旧的", async ({ page }) => {
  await caret(page, 8, "start");
  await button(page, "查找替换").click();
  const field = page.getByLabel("查找内容");
  await field.fill("河水");
  await field.press("Enter");
  await expect(count(page)).toHaveText("第 7 处，一共 150 处");
  await expect(page.locator(".ai7-found")).toHaveText("河水");
  // 第 1 段里只有一处，光标在它后面，绕回去。
  await field.fill("桂花");
  await field.press("Enter");
  await expect(count(page)).toHaveText("第 1 处，一共 1 处");
  await expect(page.locator(".ai7-found")).toHaveText("桂花");
  // 按过又改了词的，那一次不算。
  await field.fill("钟");
  await field.press("Enter");
  await field.fill("灯灭");
  await expect(count(page)).toHaveText("一共 150 处");
  await expect(page.locator(".ai7-found")).toHaveCount(0);
});

test("标出来的那一处跟着前面的改动挪；改到它就不标", async ({ page }) => {
  // 存好以后会重新找一遍、标记也就没了，所以在一口气里看完。
  const marked = await page.evaluate(() => {
    const editor = window.app.current!.editor!;
    const paragraph = editor.paragraphs()[1]!.id;
    const shown = () => document.querySelector(".ai7-found")?.textContent;
    editor.highlight({ paragraph, start: 4, end: 6 });
    const seen = [shown()];
    editor.replace({ paragraph, start: 0, end: 0 }, "在");
    seen.push(shown());
    editor.replace({ paragraph, start: 6, end: 6 }, "金");
    return [...seen, shown() ?? "没有了"];
  });
  expect(marked).toEqual(["桂花", "桂花", "没有了"]);
});

test("光标在很后面，下一处从光标往后找，后面没有了回到第一处", async ({
  page,
}) => {
  await button(page, "查找替换").click();
  await page.getByLabel("查找内容").fill("河水");
  await expect(count(page)).toHaveText("一共 150 处");
  // 最后一段有 4 处，光标在它开头，前面有 146 处。
  await caret(page, 64, "start");
  await button(page, "下一处").click();
  await expect(count(page)).toHaveText("第 147 处，一共 150 处");
  await button(page, "上一处").click();
  await expect(count(page)).toHaveText("第 146 处，一共 150 处");

  await page.getByLabel("查找内容").fill("桂花");
  await expect(count(page)).toHaveText("一共 1 处");
  await caret(page, 64, "start");
  await button(page, "下一处").click();
  await expect(count(page)).toHaveText("第 1 处，一共 1 处");
  await expect(page.locator(".ai7-found")).toBeInViewport();
});

test("后面几页还没读到就连着按，按几下走几处，处数不乱", async ({ page }) => {
  await button(page, "查找替换").click();
  await page.getByLabel("查找内容").fill("河水");
  await expect(count(page)).toHaveText("一共 150 处");
  await caret(page, 64, "start");
  await page.evaluate(() => {
    const bar = document.querySelector<HTMLFormElement>("[role=search]")!;
    for (let nth = 0; nth < 3; nth += 1) bar.requestSubmit();
  });
  await expect(count(page)).toHaveText("第 149 处，一共 150 处");
  await expect(page.locator(".ai7-found")).toBeInViewport();
});

test("替换一处；全部替换先说处数，一步撤得回", async ({ page }) => {
  await caret(page, 0, "start");
  await button(page, "查找替换").click();
  await page.getByLabel("查找内容").fill("桂花");
  await page.getByLabel("替换成").fill("海棠");
  await button(page, "下一处").click();
  await button(page, "替换这一处").click();
  expect((await same(page))[1]).toBe("院子里的海棠开了一半。");

  const before = await same(page);
  await page.getByLabel("查找内容").fill("河水");
  await expect(count(page)).toHaveText("一共 150 处");
  await button(page, "全部替换").click();
  await expect(search(page)).toContainText("找到 150 处，都换成“海棠”");
  await button(page, "先不换").click();
  expect(await same(page)).toEqual(before);
  await button(page, "全部替换").click();
  await button(page, "换掉这 150 处").click();
  await expect(line(page, 5)).toContainText("海棠比去年浅");
  await expect(status(page)).toContainText("一步撤销");
  await caret(page, 5, "end");
  await undo(page);
  await expect(line(page, 5)).toContainText("河水比去年浅");
  expect(await same(page)).toEqual(before);
});

test("看过处数以后稿件又变了，不照旧的换", async ({ page }) => {
  await button(page, "查找替换").click();
  await page.getByLabel("查找内容").fill("河水");
  await expect(count(page)).toHaveText("一共 150 处");
  await button(page, "全部替换").click();
  await page.evaluate(() => {
    const { id } = window.service.kept.all[1]!;
    const change = {
      kind: "text",
      paragraph: id,
      start: 0,
      end: 0,
      before_anchors: false,
    } as const;
    window.service.elsewhere([{ ...change, text: "河水" }]);
  });
  await button(page, "换掉这 150 处").click();
  await expect(notice(page)).toContainText("没有替换");
  expect(await page.evaluate(() => window.service.kept.all[1]!.text)).toMatch(
    /^河水/,
  );
});

test("目录：点了跳过去，放在最上面，不再跳回来", async ({ page }) => {
  await button(page, "目录").click();
  const outline = page.getByRole("navigation", { name: "目录" });
  await expect(outline.getByRole("button")).toHaveCount(8);
  await outline.getByRole("button").nth(5).click();
  // 第 6 行是第 4 个二级标题，稿件里的第 44 段。
  const place = async () => (await line(page, 44).boundingBox())!.y;
  const y = await place();
  expect(y).toBeGreaterThan(90);
  expect(y).toBeLessThan(160);
  await expect(page.locator(".ai7-editor")).toBeFocused();
  // 刚跳过去就改宽窄，也不会回到原来读的地方。
  await resize(page, 1024);
  expect(Math.abs((await place()) - y)).toBeLessThan(35);
});

test("跳过去和改宽窄赶在同一帧，也不跳走", async ({ page }) => {
  const top = await page.evaluate(async () => {
    const { id } = window.service.kept.all[44]!;
    window.app.current!.jump(id);
    // 滚动的通知这时还没有到，等它到了，页面已经折过行。
    const place = document.querySelector<HTMLElement>(".ai7-editor")!;
    place.style.width = `${place.offsetWidth * 0.6}px`;
    await new Promise((done) => setTimeout(done, 200));
    return place.querySelectorAll("p")[44]!.getBoundingClientRect().top;
  });
  expect(top).toBeGreaterThan(90);
  expect(top).toBeLessThan(160);
});

test("改窗口宽窄会重新折行，正在读的那一行不动", ({ page }) => narrowed(page));
test("机器慢八倍、画面又跟不上，改宽窄也不动", async ({ page }) => {
  await slowDown(page, 8);
  // 每一帧都另有一大堆事要做。
  await page.evaluate(() => {
    const busy = (): void => {
      const until = performance.now() + 120;
      while (performance.now() < until);
      requestAnimationFrame(busy);
    };
    busy();
  });
  await narrowed(page);
});

async function narrowed(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await line(page, 40).evaluate((one) => one.scrollIntoView());
  await page.evaluate(() => scrollBy(0, 37));
  await painted(page);
  /** 标题栏下面第一行是哪一段的第几个字。 */
  const reading = () =>
    page.evaluate(() => {
      const { left } = document
        .querySelector(".ai7-editor")!
        .getBoundingClientRect();
      const at = document.caretRangeFromPoint(left + 2, 110)!;
      const rect = at.getBoundingClientRect();
      Object.assign(window, { at });
      return rect.top;
    });
  const now = () =>
    page.evaluate(
      () => (window as never as { at: Range }).at.getBoundingClientRect().top,
    );
  const before = await reading();
  for (const width of [1024, 1280, 1024]) {
    await resize(page, width);
    // 头一次画出来就是对的，再过一帧也没有又挪走。
    for (const when of ["头一帧", "下一帧"]) {
      const by = Math.abs((await now()) - before);
      expect(by, `${width} ${when}`).toBeLessThan(35);
      await painted(page);
    }
  }
}

test("提示和查找栏冒出来、收起来，正在读的那一行不动", async ({ page }) => {
  await line(page, 40).evaluate((one) => one.scrollIntoView());
  await painted(page);
  const place = async () => {
    await painted(page);
    return (await line(page, 42).boundingBox())!.y;
  };
  const before = await place();
  const stays = async () => {
    expect(Math.abs((await place()) - before)).toBeLessThan(2);
  };
  await page.evaluate(() => window.app.current!.say("说一句"));
  await expect(notice(page)).toBeVisible();
  await stays();
  await button(page, "知道了").click();
  await expect(notice(page)).toBeHidden();
  await stays();
  await button(page, "查找替换").click();
  await expect(search(page)).toBeVisible();
  await stays();
  await page.keyboard.press("Escape");
  await expect(search(page)).toHaveCount(0);
  await stays();
});

test("上面的段落在别处变长了，正在读的那一行不动", async ({ page }) => {
  await line(page, 40).evaluate((one) => one.scrollIntoView());
  await painted(page);
  const place = async () => (await line(page, 42).boundingBox())!.y;
  const before = await place();
  await page.evaluate(() => {
    const { id } = window.service.kept.all[1]!;
    const change = {
      kind: "text",
      paragraph: id,
      start: 0,
      end: 0,
      before_anchors: false,
    } as const;
    const text = "别处加了很多字。".repeat(60);
    window.service.elsewhere([{ ...change, text }], true);
  });
  await expect(line(page, 1)).toContainText("别处加了很多字");
  await painted(page);
  expect(Math.abs((await place()) - before)).toBeLessThan(35);
  // 只取了变了的那一段，没有整本重读。
  const asked = await page.evaluate(
    () =>
      window.service.calls.filter(({ op }) => op.name === "manuscript.changes")
        .length,
  );
  expect(asked).toBe(1);
});

test("1024×720 的窗口里，工具栏一行放得下", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  const tops = await page
    .getByRole("toolbar")
    .locator("button, select")
    .evaluateAll((all) =>
      all.map((one) => Math.round(one.getBoundingClientRect().top)),
    );
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(6);
});
