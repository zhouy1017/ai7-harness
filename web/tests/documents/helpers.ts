// 文档页几份用例共用的：找界面上的东西，和假服务（`page.ts`）说话。

import { expect, type Page } from "@playwright/test";
import { LINE_END } from "../support/keys";

export const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
export const list = (page: Page) =>
  page.getByRole("complementary", { name: "这本书的文档" });
export const row = (page: Page, title: string) =>
  list(page).getByRole("button", { name: new RegExp(`^${title}\\s*第`) });
export const openDoc = (page: Page, title: string) => row(page, title).click();
export const main = (page: Page) => page.locator(".ai7-documents > main");
export const para = (page: Page) =>
  page.getByRole("textbox", { name: "导语的一段" });
export const saved = (page: Page) => page.locator(".ai7-doc-saved");
export const chat = (page: Page) =>
  page.getByRole("textbox", { name: "和 AI 改这一篇" });
/** 框旁边写着的。 */
export const aim = (page: Page) =>
  page.getByRole("group", { name: "这句话会做什么" });
export const talk = (page: Page) =>
  page.getByRole("list", { name: "和 AI 说过的" });
export const versionRow = (page: Page, number: number) =>
  page
    .getByRole("list", { name: "全部版本" })
    .getByRole("button", { name: new RegExp(`第 ${number} 版 ·`) });

/** 用输入法打着字，还没有上屏。 */
export async function compose(page: Page, typed: string) {
  const ime = await page.context().newCDPSession(page);
  const set = (text: string) =>
    ime.send("Input.imeSetComposition", {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
  await set(typed);
  return {
    commit: (text: string) => ime.send("Input.insertText", { text }),
    /** 打的都删掉，不要了。 */
    cancel: () => set(""),
  };
}

/** 收到过的某种请求。 */
export const calls = (page: Page, name: string) =>
  page.evaluate(
    (name) =>
      window.fake.calls.flatMap((call) =>
        call.op.name === name
          ? [
              {
                id: call.mode === "write" ? call.write_id : undefined,
                params: (call.op as { params: unknown }).params as Record<
                  string,
                  never
                >,
              },
            ]
          : [],
      ),
    name,
  );
export const writes = (page: Page) =>
  page.evaluate(() =>
    window.fake.calls.flatMap((call) =>
      call.mode === "write" ? [call.op.name] : [],
    ),
  );
/** 等到开了 `count` 个任务，返回最后一个要做的事。 */
export async function started(
  page: Page,
  count = 1,
): Promise<Record<string, unknown>> {
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(count);
  const all = await calls(page, "tasks.start");
  return all.at(-1)!.params["request"] as unknown as Record<string, unknown>;
}

/** 外壳的出口说的：哪几篇还有没存上的字，这台电脑上记下了没有。 */
export const left = (page: Page) =>
  page.evaluate(async () => {
    const path = "/src/pages/documents/unsaved.ts";
    const { unsavedEdits } = (await import(
      /* @vite-ignore */ path
    )) as typeof import("../../src/pages/documents/unsaved");
    return unsavedEdits(window.app).value;
  });

/** 到文档页。`before` 在进去以前改假服务里的东西。 */
export async function open(
  page: Page,
  before: () => void = () => {},
): Promise<void> {
  await page.goto("/tests/documents/page.html");
  await expect(page.getByRole("status").first()).toHaveText("已保存");
  await page.evaluate(before);
  await page.evaluate(() => window.app.showsUnfinished.set(true));
  await button(page, "文档").click();
}

export async function type(page: Page, text: string): Promise<void> {
  await para(page).click();
  await para(page).press(LINE_END);
  await page.keyboard.type(text);
}

export const say = async (page: Page, text: string): Promise<void> => {
  await chat(page).fill(text);
  await chat(page).press("Enter");
};
