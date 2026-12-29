import { randomUUID } from "node:crypto";
import {
  test as base,
  type CDPSession,
  expect,
  type Page,
} from "@playwright/test";
import type { DataVersion } from "../../src/generated/DataVersion";
import type { IntentId } from "../../src/generated/IntentId";
import type { ParagraphId } from "../../src/generated/ParagraphId";
import { LINE_END, LINE_START } from "../support/keys";
import { buildShell, DataDir, Shell } from "../support/shell";

// 正式的页面和编辑器、正式的壳逻辑、真的服务进程，一起跑。没有的只是 Tauri 的窗口和它那一层传话。

const test = base.extend<{ data: DataDir; shell: Shell }>({
  data: async ({}, use) => {
    const data = new DataDir();
    await use(data);
    data.remove();
  },
  // 起步单独计时：慢机器上头一次要现编页面、现起服务。出错也要关掉，不然数据目录删不掉。
  shell: [
    async ({ data, page }, use) => {
      const shell = new Shell(data);
      try {
        await shell.open(page);
        await expect(status(page)).toHaveText("已保存", { timeout: 30_000 });
        await use(shell);
      } finally {
        await shell.close();
      }
    },
    { timeout: 60_000 },
  ],
});

test.beforeAll(() => {
  test.setTimeout(600_000);
  buildShell();
});

const status = (page: Page) => page.getByRole("status");
const notice = (page: Page) => page.getByRole("alert");
const paragraph = (page: Page, index: number) =>
  page.locator(".ai7-editor p").nth(index);
const button = (page: Page, name: string) => page.getByRole("button", { name });

/**
 * 等手头的字都存好。
 *
 * 刚按完键的几毫秒里，编辑器还没收到这次改动，状态栏留着上一次的“已保存”。先在页面里排一次队，
 * 排在编辑器收改动的后面，再看状态。软件自己关窗口时也是这样等的，见 `Editor.settle`。
 */
async function allSaved(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise((done) => requestAnimationFrame(() => setTimeout(done, 50))),
  );
  await expect(status(page)).toHaveText("已保存");
}

/** 点到这一段的末尾。第 0 段是书名“朝花夕拾”。 */
async function toEnd(page: Page, index = 0): Promise<void> {
  await paragraph(page, index).click();
  await page.keyboard.press(LINE_END);
}

/** 关掉这个壳和服务，另开一套，看存下来的到底是什么。 */
async function savedParagraphs(
  data: DataDir,
  page: Page,
  shell: Shell,
): Promise<string[]> {
  await shell.close();
  const fresh = new Shell(data);
  const other = await page.context().newPage();
  try {
    await fresh.open(other);
    await expect(status(other)).toHaveText("已保存");
    return await other.locator(".ai7-editor p").allTextContents();
  } finally {
    await other.close();
    await fresh.close();
  }
}

test("打开公开样书，编辑，保存，重开后一致", async ({ data, page, shell }) => {
  await expect(page.getByRole("heading")).toHaveText("luxun-zhaohua-xishi");
  await expect(page.locator(".ai7-editor p")).toHaveCount(372);
  const before = await page.locator(".ai7-editor p").allTextContents();

  await toEnd(page);
  await page.keyboard.type("，𠮷 👨‍👩‍👧");
  await allSaved(page);
  await toEnd(page, 1);
  await page.keyboard.press("Backspace");
  await allSaved(page);

  const expected = [...before];
  expected[0] += "，𠮷 👨‍👩‍👧";
  expected[1] = expected[1]!.slice(0, -1);
  expect(await savedParagraphs(data, page, shell)).toEqual(expected);
});

test("连着打字是一次编辑，换个地方是另一次", async ({ page, shell }) => {
  await toEnd(page);
  await page.keyboard.type("甲乙丙");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("丁");
  await toEnd(page, 1);
  await page.keyboard.type("戊");
  await allSaved(page);
  expect(shell.commits.map(({ changes }) => changes)).toEqual([
    [expect.objectContaining({ start: 4, end: 4, text: "甲乙丁" })],
    [expect.objectContaining({ text: "戊" })],
  ]);
});

test("没有编辑就不去打扰服务", async ({ page, shell }) => {
  // 打开时要读的里面，眼前的标记最晚：比“已保存”晚一点。等它发出去了才开始数。
  await expect
    .poll(() =>
      shell.sent.some(
        (message) =>
          message.type === "request" && message.call.op.name === "marks.page",
      ),
    )
    .toBe(true);
  const sent = shell.sent.length;
  await page.waitForTimeout(1500);
  expect(shell.sent.length).toBe(sent);
});

test.describe("组字", () => {
  const compose = (cdp: CDPSession, text: string) =>
    cdp.send("Input.imeSetComposition", {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });

  test("没结束时不提交，结束后只交最后的字", async ({ data, page, shell }) => {
    const cdp = await page.context().newCDPSession(page);
    await toEnd(page);
    for (const text of ["q", "qi", "qiu", "qiuye"]) await compose(cdp, text);
    await expect(paragraph(page, 0)).toHaveText("朝花夕拾qiuye");
    // 比“一直不停手最多攒多久”还长。
    await page.waitForTimeout(3500);
    expect(shell.commits).toEqual([]);

    await cdp.send("Input.insertText", { text: "秋夜" });
    await allSaved(page);
    expect(shell.commits.map(({ changes }) => changes)).toEqual([
      [expect.objectContaining({ start: 4, end: 4, text: "秋夜" })],
    ]);
    const saved = await savedParagraphs(data, page, shell);
    expect(saved[0]).toBe("朝花夕拾秋夜");
  });

  test("取消了就当没有这回事", async ({ page, shell }) => {
    const cdp = await page.context().newCDPSession(page);
    await toEnd(page);
    await compose(cdp, "qiu");
    await compose(cdp, "");
    await expect(paragraph(page, 0)).toHaveText("朝花夕拾");
    await allSaved(page);
    expect(shell.commits).toEqual([]);
  });

  test("组字途中前一次的回执到了，组字不受影响", async ({
    data,
    page,
    shell,
  }) => {
    const cdp = await page.context().newCDPSession(page);
    await toEnd(page);
    await page.keyboard.type("甲");
    await compose(cdp, "qiu");
    // 开始组字时，前面打的就交出去了。
    await expect.poll(() => shell.commits.length).toBe(1);
    await page.waitForTimeout(300);
    await compose(cdp, "qiuye");
    await expect(paragraph(page, 0)).toHaveText("朝花夕拾甲qiuye");
    await cdp.send("Input.insertText", { text: "秋夜" });
    await expect.poll(() => shell.commits.length).toBe(2);
    await allSaved(page);
    const saved = await savedParagraphs(data, page, shell);
    expect(saved[0]).toBe("朝花夕拾甲秋夜");
  });
});

test.describe("服务出毛病", () => {
  test("没了就自动重启，打到一半的字一个不少", async ({
    data,
    page,
    shell,
  }) => {
    await toEnd(page);
    await page.keyboard.type("断开前");
    await allSaved(page);
    shell.order("die");
    await page.keyboard.type("断开中", { delay: 100 });
    await expect.poll(() => shell.waiting).toBe(false);
    await page.keyboard.type("断开后");
    await expect(paragraph(page, 0)).toHaveText("朝花夕拾断开前断开中断开后");
    await allSaved(page);
    await expect(notice(page)).toBeHidden();
    const saved = await savedParagraphs(data, page, shell);
    expect(saved[0]).toBe("朝花夕拾断开前断开中断开后");
  });

  test("应答丢了，用原写号取回，只写一次", async ({ data, page, shell }) => {
    shell.order("swallow");
    await toEnd(page);
    // 一下子放进去，慢机器上也只交一次。
    await page.keyboard.insertText("只此一次");
    // 要等服务重新起来：几份测试同时跑时，光这一步就到过 5 秒。验的是只写一次，不是多快。
    await expect.poll(() => shell.commits.length, { timeout: 20_000 }).toBe(2);
    await allSaved(page);
    const [first, second] = shell.commits;
    expect(second).toEqual(first);
    // 接着编辑，依据的版本也是对的。
    await page.keyboard.type("。");
    await expect.poll(() => shell.commits.length).toBe(3);
    await allSaved(page);
    const saved = await savedParagraphs(data, page, shell);
    expect(saved[0]).toBe("朝花夕拾只此一次。");
  });

  test("接连没了就停下，没保存的字能另存", async ({ page, shell }) => {
    shell.order("die");
    await expect.poll(() => shell.waiting).toBe(false);
    await allSaved(page);
    shell.order("die");
    await expect(status(page)).toHaveText("后台服务已停下");
    await expect(notice(page)).toContainText("不再自动重新打开");

    await toEnd(page);
    await page.keyboard.type("没存上的");
    await page.waitForTimeout(600);
    await expect(paragraph(page, 0)).toHaveText("朝花夕拾没存上的");
    await expect(status(page)).toHaveText("后台服务已停下");
    await button(page, "把文字另存成文件").click();
    await expect(status(page)).toHaveText("已另存成文件");
    expect(shell.copies[0]!.name).toBe("luxun-zhaohua-xishi.txt");
    expect(shell.copies[0]!.text.split("\n")[0]).toBe("朝花夕拾没存上的");
    expect(shell.copies[0]!.text.split("\n")).toHaveLength(373);

    // 关窗口也不会不声不响地丢掉。
    shell.askToClose();
    await expect(notice(page)).toContainText("还有文字没有保存");
    expect(shell.closeAnswers).toEqual([false]);
    await button(page, "不保存，直接关").click();
    await expect.poll(() => shell.closeAnswers).toEqual([false, true]);
  });
});

test.describe("别处也在改", () => {
  const elsewhere = async (page: Page, shell: Shell) => {
    const [id] = await page
      .locator(".ai7-editor p")
      .evaluateAll((all) => all.map((one) => (one as HTMLElement).dataset.id));
    const read = shell.sent.find(
      (message) =>
        message.type === "request" &&
        message.call.mode === "read" &&
        message.call.op.name === "manuscript.paragraphs",
    ) as { call: { op: { params: { manuscript: string } } } };
    return (base: number) =>
      shell.editElsewhere({
        manuscript: read.call.op.params.manuscript as never,
        base: base as DataVersion,
        intent: randomUUID() as IntentId,
        changes: [
          {
            kind: "text",
            paragraph: id as ParagraphId,
            start: 0,
            end: 0,
            text: "别处",
            before_anchors: false,
          },
        ],
      });
  };

  test("手里没有草稿，就换成新的", async ({ page, shell }) => {
    await (
      await elsewhere(page, shell)
    )(1);
    await expect(paragraph(page, 0)).toHaveText("别处朝花夕拾");
  });

  test("手里有草稿，就留着草稿并说清楚", async ({ data, page, shell }) => {
    const edit = await elsewhere(page, shell);
    await toEnd(page);
    await page.keyboard.type("我的");
    await edit(1);
    await expect(notice(page)).toContainText("这段文字在别处已经改过了");
    await expect(paragraph(page, 0)).toHaveText("朝花夕拾我的");
    const tried = shell.commits.length;

    // 接着打的也留着，但不再自己去试。
    await page.keyboard.type("接着写");
    await page.waitForTimeout(800);
    expect(shell.commits.length).toBe(tried);
    await expect(paragraph(page, 0)).toHaveText("朝花夕拾我的接着写");

    await button(page, "比较两边").click();
    await expect(notice(page).locator("dd")).toHaveText([
      "别处朝花夕拾",
      "朝花夕拾我的接着写",
    ]);
    await button(page, "丢掉草稿，用已保存的").click();
    await expect(paragraph(page, 0)).toHaveText("别处朝花夕拾");
    await expect(notice(page)).toBeHidden();

    // 从新的内容接着编辑，照常保存。
    await toEnd(page);
    await page.keyboard.type("。");
    await expect.poll(() => shell.commits.length).toBe(tried + 1);
    await allSaved(page);
    const saved = await savedParagraphs(data, page, shell);
    expect(saved[0]).toBe("别处朝花夕拾。");
  });
});

test.describe("动段落的和粘贴", () => {
  test("分段、并段、跨段删、粘贴几段，存下来的和看到的一样", async ({
    data,
    page,
    shell,
  }) => {
    const all = page.locator(".ai7-editor p");
    const expected = await all.allTextContents();
    const looks = async () => {
      expect(await all.allTextContents()).toEqual(expected);
      await allSaved(page);
      await expect(notice(page)).toBeHidden();
    };

    await toEnd(page);
    await page.keyboard.press("Enter");
    await page.keyboard.type("新起一段");
    expected.splice(1, 0, "新起一段");
    await looks();

    await page.keyboard.press(LINE_START);
    await page.keyboard.press("Backspace");
    expected.splice(0, 2, "朝花夕拾新起一段");
    await looks();

    // 从这一段末尾选到下一段的头两个字。
    await toEnd(page);
    for (let i = 0; i < 3; i += 1)
      await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("Delete");
    expected.splice(0, 2, expected[0]! + expected[1]!.slice(2));
    await looks();

    // 落款只有一行，行末就是段末。
    await toEnd(page, 6);
    // 真按粘贴键时，编辑器先看一眼光标在哪；这里没有按键，等光标的消息到了再贴。
    await allSaved(page);
    await paste(page, "第一段\n第二段");
    expected.splice(6, 1, `${expected[6]}第一段`, "第二段");
    await looks();

    expect(shell.commits.length).toBeGreaterThanOrEqual(4);
    expect(await savedParagraphs(data, page, shell)).toEqual(expected);
  });

  test("撤销经服务做，不走编辑器自己的，存下的是撤过以后的", async ({
    data,
    page,
    shell,
  }) => {
    const all = page.locator(".ai7-editor p");
    const before = await all.allTextContents();
    await toEnd(page);
    await page.keyboard.type("甲乙");
    await allSaved(page);
    const typed = [`${before[0]}甲乙`, ...before.slice(1)];
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => all.allTextContents()).toEqual(before);
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(() => all.allTextContents()).toEqual(typed);
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => all.allTextContents()).toEqual(before);
    await page.keyboard.press("ControlOrMeta+z");
    await expect(status(page)).toHaveText("没有可以撤销的了");
    await expect(notice(page)).toHaveCount(0);
    // 撤销不当成又打了一遍字交上去。
    expect(shell.commits).toHaveLength(1);
    expect(await savedParagraphs(data, page, shell)).toEqual(before);
  });

  test("粘贴一段是单独的一次编辑，只要文字", async ({ page, shell }) => {
    await toEnd(page);
    await page.keyboard.type("甲");
    await paste(page, "粘贴的\r\n");
    await page.keyboard.type("乙");
    await expect(paragraph(page, 0)).toHaveText("朝花夕拾甲粘贴的乙");
    await allSaved(page);
    expect(
      shell.commits.map(({ changes }) =>
        changes.map((one) => one.kind === "text" && one.text),
      ),
    ).toEqual([["甲"], ["粘贴的"], ["乙"]]);
  });

  /** 直接给编辑器一个粘贴事件，不碰这台机器的剪贴板。 */
  const paste = (page: Page, text: string) =>
    page.locator(".ai7-editor").evaluate((editor, text) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", text);
      clipboardData.setData("text/html", `<b>${text}</b>`);
      editor.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData,
          bubbles: true,
          cancelable: true,
        }),
      );
    }, text);
});

test("关窗口前先把没交的交出去", async ({ data, page, shell }) => {
  await toEnd(page);
  await page.keyboard.type("刚打完");
  shell.askToClose();
  await expect.poll(() => shell.closeAnswers).toEqual([true]);
  const saved = await savedParagraphs(data, page, shell);
  expect(saved[0]).toBe("朝花夕拾刚打完");
});
