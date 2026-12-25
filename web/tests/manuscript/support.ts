import { type CDPSession, expect, type Page } from "@playwright/test";
import type { LocalDraft } from "../../src/generated/LocalDraft";
import { LINE_END, LINE_START } from "../support/keys";

export const status = (page: Page) => page.getByRole("status");
export const notice = (page: Page) => page.getByRole("alert");
export const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
export const line = (page: Page, nth: number) =>
  page.locator(".ai7-editor p").nth(nth);

export async function open(page: Page, query = ""): Promise<void> {
  await page.goto(`/tests/manuscript/page.html${query}`);
  await expect(status(page)).toHaveText("已保存");
}

/** 光标放到这一段的开头或末尾。 */
export async function caret(
  page: Page,
  nth: number,
  where: "start" | "end",
): Promise<void> {
  // 刚聚焦的 200 毫秒里光标跑到全文开头，编辑器会当成浏览器的毛病改回去。
  await page.locator(".ai7-editor").focus();
  await page.waitForTimeout(220);
  const { width, height } = (await line(page, nth).boundingBox())!;
  // 一段有几行时，按键只到这一行的头尾，先点到对的那一行。
  const position =
    where === "start"
      ? { x: 3, y: 12 }
      : { x: width - 3, y: Math.max(12, height - 12) };
  await line(page, nth).click({ position });
  await page.keyboard.press(where === "start" ? LINE_START : LINE_END);
}

/** 机器慢这么多倍。 */
export async function slowDown(page: Page, rate: number): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate });
}

/**
 * 等整整一帧画完。量位置以前要等它：量一下就会当场折行，而编辑器把正在读的那一行放回去，是在画出来
 * 以前的那一刻。机器慢时几百毫秒没有一帧，抢在中间量到的，是谁也看不见的样子。
 */
export const painted = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      ),
  );

/** 改窗口宽窄，等页面照新的画出来。 */
export async function resize(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 720 });
  await page.waitForFunction((width) => innerWidth === width, width);
  await painted(page);
}

/** 光标往右走几个字。 */
export async function right(page: Page, times: number, shift = false) {
  for (let nth = 0; nth < times; nth += 1) {
    await page.keyboard.press(shift ? "Shift+ArrowRight" : "ArrowRight");
  }
  // 光标挪过去，编辑器过一小会儿才收到。真按键时它会先看一眼光标，不用等；测试里直接给的粘贴、
  // 组字没有按键，画在哪一边也要等它收到才看得准。走完马上打字的，另有用例，不用这里的等待。
  await page.waitForTimeout(50);
}

/** 编辑器里的和服务存下的，一段一段都一样。返回它们的文字。 */
export async function same(page: Page): Promise<string[]> {
  await expect(status(page)).toHaveText("已保存");
  await expect
    .poll(() => page.evaluate(() => window.app.current!.unsaved))
    .toBe(false);
  const { shown, saved } = await page.evaluate(() => ({
    shown: window.app.current!.editor!.paragraphs(),
    saved: window.service.kept.all,
  }));
  expect(shown).toEqual(saved);
  return saved.map(({ text }) => text);
}

/** 交过的改动，按先后。 */
export const commits = (page: Page) =>
  page.evaluate(() =>
    window.service.calls.flatMap((call) =>
      call.mode === "write" && call.op.name === "manuscript.commit_edit"
        ? [{ id: call.write_id, ...call.op.params }]
        : [],
    ),
  );

export const reads = (page: Page) =>
  page.evaluate(() =>
    window.service.calls
      .filter(({ mode }) => mode === "read")
      .map(({ op }) => op.name),
  );

/** 本机现在存着的草稿。 */
export const drafts = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<LocalDraft[]>((resolve) => {
        const asked = indexedDB.open("ai7-drafts", 1);
        asked.onsuccess = () => {
          const all = asked.result
            .transaction("drafts")
            .objectStore("drafts")
            .getAll();
          all.onsuccess = () => {
            asked.result.close();
            resolve(all.result as LocalDraft[]);
          };
        };
      }),
  );

/** 直接给编辑器一个粘贴事件，不碰这台机器的剪贴板。 */
export const paste = (page: Page, text: string) =>
  page.locator(".ai7-editor").evaluate((editor, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    editor.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData,
        bubbles: true,
        cancelable: true,
      }),
    );
  }, text);

/** 组字用浏览器调试协议模拟，不等于真的输入法。 */
export const compose = (cdp: CDPSession, text: string) =>
  cdp.send("Input.imeSetComposition", {
    text,
    selectionStart: text.length,
    selectionEnd: text.length,
  });

export const undo = (page: Page) => page.keyboard.press("ControlOrMeta+z");
export const redo = (page: Page) =>
  page.keyboard.press("ControlOrMeta+Shift+z");

/** 同一个种子总是同一串数。 */
export function numbers(seed: number): (end: number) => number {
  let state = seed;
  return (end) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) % end;
  };
}
