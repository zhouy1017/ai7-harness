import { expect, type Page } from "@playwright/test";
import { LINE_END } from "../support/keys";
import { type App, test } from "./support/app";
import { bookIds, query } from "./support/database";

// 撤销、查找、整书替换、恢复旧版，经真的服务从头走到尾。每走一步看三处：
// 界面上是什么，库里存的是什么，关掉重开以后还是不是。

const SAMPLE = "luxun-zhaohua-xishi.docx";

// 一条要装书、改几遍、关掉重开好几次，平常就要十几秒。电脑忙时 30 秒不够，每一步自己的等待不放宽。
test.describe.configure({ timeout: 60_000 });

const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: true });
const status = (page: Page) => page.locator(".ai7-bar").getByRole("status");
const lines = (page: Page) => page.locator(".ai7-editor p");
const found = (page: Page) => page.locator(".ai7-found");

/** 直接从这本书的库里取。 */
function stored(app: App, sql: string): Record<string, unknown>[] {
  const [book] = bookIds(app.data);
  return query(app.data, { book: book! }, sql);
}
const texts = (app: App) =>
  stored(
    app,
    "SELECT text FROM paragraphs WHERE part = 'body' ORDER BY place",
  ).map(({ text }) => text as string);
const edits = (app: App) =>
  stored(app, "SELECT undoes IS NOT NULL AS undo FROM edits ORDER BY seq").map(
    ({ undo }) => (undo ? "撤销" : "改稿"),
  );

/** 界面上和库里，都正好是这些段。 */
async function isEverywhere(app: App, expected: string[]): Promise<void> {
  await expect
    .poll(() => lines(app.page).allTextContents(), { timeout: 10_000 })
    .toEqual(expected);
  await expect.poll(() => texts(app)).toEqual(expected);
}

/** 关掉再开，界面和库都还是这些。 */
async function staysAfterReopening(
  app: App,
  expected: string[],
): Promise<void> {
  await app.restart(SAMPLE);
  await isEverywhere(app, expected);
}

/** 点到这一段的末尾。 */
async function toEnd(page: Page, index: number): Promise<void> {
  await lines(page).nth(index).click();
  await page.keyboard.press(LINE_END);
}

const times = (all: string[], word: string) =>
  all.reduce((sum, text) => sum + text.split(word).length - 1, 0);

/** 样书里原来的各段。 */
let original: string[];

test.beforeEach(async ({ app }) => {
  await app.restart(SAMPLE);
  await expect(status(app.page)).toHaveText("已保存");
  original = texts(app);
  expect(original).toHaveLength(372);
});

test("一步一步撤销，再重做回来，重开以后还能接着撤", async ({ app }) => {
  /** 改到第几步时稿件是什么样子。 */
  const after = [original];
  const did = async (change: (all: string[]) => void) => {
    const next = [...after.at(-1)!];
    change(next);
    after.push(next);
    await isEverywhere(app, next);
  };

  await toEnd(app.page, 0);
  await app.page.keyboard.type("新添的字");
  await did((all) => (all[0] += "新添的字"));
  // 从这一篇的题目后面选到下一段的头两个字，删掉：两段并成一段。
  await toEnd(app.page, 1);
  for (let i = 0; i < 3; i += 1) {
    await app.page.keyboard.press("Shift+ArrowRight");
  }
  await app.page.keyboard.press("Delete");
  await did((all) => all.splice(1, 2, all[1]! + all[2]!.slice(2)));
  await toEnd(app.page, 0);
  await app.page.keyboard.press("Enter");
  await did((all) => all.splice(1, 0, ""));

  await app.page.keyboard.press("ControlOrMeta+z");
  await isEverywhere(app, after[2]!);
  await app.page.keyboard.press("ControlOrMeta+z");
  await isEverywhere(app, after[1]!);
  await app.page.keyboard.press("ControlOrMeta+Shift+z");
  await isEverywhere(app, after[2]!);
  await staysAfterReopening(app, after[2]!);

  // 重开以后，前面几步都还认得。
  for (const nth of [1, 0]) {
    await button(app.page, "撤销").click();
    await isEverywhere(app, after[nth]!);
  }
  await button(app.page, "撤销").click();
  await expect(status(app.page)).toHaveText("没有可以撤销的了");
  for (const nth of [1, 2, 3]) {
    await button(app.page, "重做").click();
    await isEverywhere(app, after[nth]!);
  }
  await button(app.page, "重做").click();
  await expect(status(app.page)).toHaveText("没有可以重做的了");
  await staysAfterReopening(app, after[3]!);
  // 三次改稿都只写过一遍，后面八次全是撤销和重做，记在日志的后面。
  expect(edits(app)).toEqual([
    ...Array(3).fill("改稿"),
    ...Array(8).fill("撤销"),
  ]);
});

test("查找：处数对得上，一处一处看，换一处就少一处", async ({ app }) => {
  const open = async (text: string) => {
    await button(app.page, "查找替换").click();
    await app.page.getByLabel("查找内容").fill(text);
  };
  const counted = (text: string) =>
    expect(app.page.getByRole("search")).toContainText(text);
  /** 正看着的那一处在第几段。 */
  const at = async () => {
    await expect(found(app.page)).toBeInViewport();
    const text = await lines(app.page)
      .filter({ has: found(app.page) })
      .textContent();
    return original.indexOf(text!);
  };
  const all = times(original, "无常");
  const first = original.findIndex((text) => text.includes("无常"));

  await open("无常");
  await counted(`一共 ${all} 处`);
  await button(app.page, "下一处").click();
  await counted(`第 1 处，一共 ${all} 处`);
  await expect(found(app.page)).toHaveText("无常");
  expect(await at()).toBe(first);
  // 往前就是绕到最后一处。
  await button(app.page, "上一处").click();
  await counted(`第 ${all} 处，一共 ${all} 处`);
  expect(await at()).toBe(
    original.findLastIndex((text) => text.includes("无常")),
  );

  // 一页装不下的：最后一处要翻过好几页才读得到。
  const many = times(original, "的");
  expect(many).toBeGreaterThan(1000);
  await app.page.getByLabel("查找内容").fill("的");
  await counted(`一共 ${many} 处`);
  await toEnd(app.page, 0);
  await button(app.page, "下一处").click();
  await button(app.page, "上一处").click();
  await counted(`第 ${many} 处，一共 ${many} 处`);
  expect(await at()).toBe(
    original.findLastIndex((text) => text.includes("的")),
  );

  // 分不分大小写。
  await app.page.getByLabel("查找内容").fill("A");
  const lower = original.map((text) => text.toLowerCase());
  await counted(`一共 ${times(lower, "a")} 处`);
  await app.page.getByLabel("分大小写").check();
  await counted(`一共 ${times(original, "A")} 处`);

  // 查找不动稿件。换掉一处，处数跟着少，重开以后也是。
  expect(edits(app)).toEqual([]);
  await isEverywhere(app, original);
  await app.page.getByLabel("查找内容").fill("无常");
  await app.page.getByLabel("替换成").fill("活无常君");
  await counted(`一共 ${all} 处`);
  await button(app.page, "下一处").click();
  await counted("第 ");
  const chosen = await at();
  await button(app.page, "替换这一处").click();
  await expect
    .poll(() => times(texts(app), "活无常君"))
    .toBe(times(original, "活无常君") + 1);
  // 换在正看着的那一处，别的段一个字没动。
  const changed = texts(app);
  expect(
    changed.flatMap((text, nth) => (text === original[nth] ? [] : [nth])),
  ).toEqual([chosen]);
  await staysAfterReopening(app, changed);
  await open("活无常君");
  await counted("一共 1 处");
});

test("整书替换：一处不落，一步撤得回来；没改过的不另存一版，改过的先留一版", async ({
  app,
}) => {
  const total = times(original, "父亲");
  expect(total).toBeGreaterThan(1);
  /** 稿件现在是 `before`，把“父亲”全换掉，交回换好的样子。 */
  const replaceAll = async (before: string[]) => {
    await button(app.page, "查找替换").click();
    await app.page.getByLabel("查找内容").fill("父亲");
    await app.page.getByLabel("替换成").fill("爹爹");
    const search = app.page.getByRole("search");
    await expect(search).toContainText(`一共 ${total} 处`);
    await button(app.page, "全部替换").click();
    await isEverywhere(app, before);
    await button(app.page, `换掉这 ${total} 处`).click();
    await expect(status(app.page)).toHaveText("全部换好了，可以一步撤销");
    const replaced = before.map((text) => text.replaceAll("父亲", "爹爹"));
    await isEverywhere(app, replaced);
    await expect(search).toContainText("没有找到");
    return replaced;
  };
  const versions = () =>
    stored(app, "SELECT kind, name FROM versions ORDER BY seq");

  // 刚导入、一字没改：能退回的就是第 1 稿，不另存一样的。
  const replaced = await replaceAll(original);
  expect(edits(app)).toEqual(["改稿"]);
  const received = { kind: "received", name: "第 1 稿" };
  expect(versions()).toEqual([received]);
  await staysAfterReopening(app, replaced);

  // 改了几十段，也只撤一步。
  await button(app.page, "撤销").click();
  await isEverywhere(app, original);
  await staysAfterReopening(app, original);
  expect(edits(app)).toEqual(["改稿", "撤销"]);

  // 改过一个字，和第 1 稿不一样了：再全部替换，先把替换以前的样子留下来。
  await toEnd(app.page, 0);
  await app.page.keyboard.type("改");
  const typed = [...original];
  typed[0] += "改";
  await isEverywhere(app, typed);
  await replaceAll(typed);
  expect(versions()).toEqual([
    received,
    { kind: "before_replace", name: "全部替换以前" },
  ]);
});

test("存一版，改了再比较，恢复过去，又返回来", async ({ app }) => {
  const openVersions = async () => {
    const side = button(app.page, "稿次与版本");
    if ((await side.getAttribute("aria-pressed")) !== "true") {
      await side.click();
    }
  };
  await openVersions();
  await app.page.getByLabel("版本的名字").fill("送作者前");
  await button(app.page, "存为版本").click();
  await expect(button(app.page, /^送作者前/)).toBeVisible();
  await toEnd(app.page, 1);
  await app.page.keyboard.type("后来加的字");
  const typed = [...original];
  typed[1] += "后来加的字";
  await isEverywhere(app, typed);

  await button(app.page, /^送作者前/).click();
  await button(app.page, "和现在比较").click();
  await expect(app.page.locator("main:visible")).toContainText("后来加的字");
  await button(app.page, /^送作者前/).click();
  await button(app.page, "恢复到这一版").click();
  const asked = app.page.getByRole("dialog");
  await expect(asked).toContainText("有 1 段和现在不一样");
  await asked.getByRole("button", { name: "恢复到这一版" }).click();
  await isEverywhere(app, original);
  // 恢复以前的步骤不能再撤，稿件不动。
  await button(app.page, "撤销").click();
  await expect(status(app.page)).toHaveText("没有可以撤销的了");
  await staysAfterReopening(app, original);

  await openVersions();
  await button(app.page, "返回到恢复以前").click();
  await app.page
    .getByRole("dialog")
    .getByRole("button", { name: "返回到恢复以前" })
    .click();
  await isEverywhere(app, typed);
  await staysAfterReopening(app, typed);
  expect(stored(app, "SELECT kind FROM restores ORDER BY seq")).toEqual([
    { kind: "restore" },
    { kind: "return" },
  ]);
});

test("定下的标题进目录，点了跳过去，跟着改动和撤销走", async ({ app }) => {
  const outline = () => app.page.getByRole("navigation", { name: "目录" });
  const headings = () =>
    stored(
      app,
      "SELECT text, level FROM paragraphs WHERE level > 0 ORDER BY place",
    ).map(({ text, level }) => `${level} ${text}`);
  /** 目录里是这些标题，各是几级；库里带层级的也是这些。 */
  const lists = async (expected: string[]) => {
    await expect
      .poll(() =>
        outline()
          .locator("button")
          .evaluateAll((all) =>
            all.map(
              (one) =>
                `${(one as HTMLElement).dataset.level} ${one.firstElementChild?.textContent}`,
            ),
          ),
      )
      .toEqual(expected);
    expect(headings()).toEqual(expected);
  };
  const level = async (index: number, value: string) => {
    await toEnd(app.page, index);
    await app.page.getByLabel("标题层级").selectOption(value);
  };
  // 导入时认出来的十二章都是一级标题，最后两章是范爱农和后记。
  const imported = headings();
  expect(imported).toHaveLength(12);
  const before = imported.slice(0, 10);
  const last = imported[11]!;
  // 藤野先生里的一段，本来不是标题。
  const near = original.indexOf("十月十二日。");
  const far = original.indexOf("范爱农");
  expect(near).toBeGreaterThan(200);

  await button(app.page, "目录").click();
  await lists(imported);
  await level(near, "3");
  await level(far, "2");
  await lists([...before, "3 十月十二日。", "2 范爱农", last]);
  await toEnd(app.page, 1);
  await expect(lines(app.page).nth(far)).not.toBeInViewport();
  await button(app.page, /^范爱农/).click();
  await expect(lines(app.page).nth(far)).toBeInViewport();

  await toEnd(app.page, far);
  await app.page.keyboard.type("（改过）");
  await lists([...before, "3 十月十二日。", "2 范爱农（改过）", last]);
  await button(app.page, "撤销").click();
  await lists([...before, "3 十月十二日。", "2 范爱农", last]);
  await button(app.page, "撤销").click();
  await lists([...before, "3 十月十二日。", "1 范爱农", last]);

  await app.restart(SAMPLE);
  // 上一次开着的话，这次打开就已经开着了，再点反而关上。
  const side = button(app.page, "目录");
  if ((await side.getAttribute("aria-pressed")) !== "true") await side.click();
  await lists([...before, "3 十月十二日。", "1 范爱农", last]);
});
