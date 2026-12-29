import { expect, type Locator, type Page, test } from "@playwright/test";
import { LINE_END, LINE_START } from "../support/keys";

const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: true });
const editor = (page: Page) => page.locator(".ProseMirror:visible");
const old = (page: Page) => page.getByRole("article", { name: /^看旧版/ });
const panel = (page: Page) => page.getByRole("complementary");
const asked = (page: Page) => page.getByRole("dialog");
const calls = (page: Page, name: string) =>
  page.evaluate(
    (name) =>
      window.book.calls.flatMap(({ op }) =>
        op.name === name && "params" in op ? [op.params as never] : [],
      ) as Record<string, never>[],
    name,
  );
/** 前面发出去的都到了：这一问是后发的。 */
const sent = (page: Page) =>
  page.evaluate(() =>
    window.app.client.read({ name: "system.status" } as never),
  );
const saved = (page: Page) =>
  expect(page.locator(".ai7-bar").getByRole("status")).toHaveText("已保存");

/** 写在头一段的末尾。 */
async function type(page: Page, text: string): Promise<void> {
  await editor(page).locator("p").nth(1).click();
  await page.keyboard.press(LINE_END);
  await page.keyboard.type(text);
}

async function open(page: Page, search = ""): Promise<void> {
  await page.goto(`/tests/versions/page.html${search}`);
  await saved(page);
  // 上一次开着的话，这次打开就已经开着了，再点反而关上。
  const side = button(page, "稿次与版本");
  if ((await side.getAttribute("aria-pressed")) !== "true") await side.click();
  await expect(button(page, /^收到第 2 稿/)).toBeVisible();
}

/** 存一版“送作者前”，再在头一段加几个字。 */
async function savedThenTyped(page: Page): Promise<void> {
  await page.getByLabel("版本的名字").fill("送作者前");
  await button(page, "存为版本").click();
  await expect(button(page, /^送作者前/)).toBeVisible();
  await type(page, "后来加的字");
  await saved(page);
}

test.beforeEach(({ page }) => open(page));

test("起名存一版：先把手头的字交上去，存下的就是看到的，存过的名字清掉", async ({
  page,
}) => {
  await type(page, "刚打的字");
  await page.getByLabel("版本的名字").fill("  送作者前 ");
  await button(page, "存为版本").click();
  await expect(button(page, /^送作者前/)).toBeVisible();
  await expect(page.getByLabel("版本的名字")).toHaveValue("");
  const kept = await page.evaluate(
    () => window.book.versions.at(-1)!.paragraphs[1]!.text,
  );
  expect(kept).toMatch(/刚打的字$/);
  // 没有名字的不存。
  await button(page, "存为版本").click();
  expect(await calls(page, "versions.save")).toHaveLength(1);
});

test("版本按稿次分组，新的在前，自动留的折成一行", async ({ page }) => {
  await page.evaluate(() => {
    for (let nth = 0; nth < 7; nth += 1) {
      window.book.keep("before_accept", "批量接受以前");
    }
    window.book.change("versions", "first");
  });
  const groups = panel(page).getByRole("region", { name: /^第 \d 稿/ });
  await expect(groups).toHaveCount(2);
  await expect(groups.first()).toHaveAccessibleName(/第 2 稿.*现在这一稿/);
  await expect(groups.last()).toHaveAccessibleName(/第 1 稿.*只读/);
  // 一页放不下的也数全了。
  const fold = groups.first().getByRole("button", { name: "自动留的 7 个" });
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  await expect(button(page, /^批量接受以前/)).toHaveCount(0);
  await fold.click();
  await expect(button(page, /^批量接受以前/)).toHaveCount(7);
});

test("看旧版只读，落在正读着的那一段；回到现在，位置、右栏和查找都还在", async ({
  page,
}) => {
  await savedThenTyped(page);
  await button(page, "查找替换").click();
  const search = page.getByRole("search");
  const looked = search.getByRole("textbox", { name: "查找内容" });
  await looked.fill("比去年浅");
  await expect(search).toContainText("一共 299 处");
  await search.getByRole("button", { name: "下一处" }).click();
  await search.getByRole("button", { name: "下一处" }).click();
  await search.getByRole("textbox", { name: "替换成" }).fill("比前年浅");
  const nth = await search.locator("span[aria-live]").textContent();
  expect(nth).toMatch(/^第 \d+ 处，一共 299 处$/);
  await editor(page).locator("p").nth(150).click();
  await page.evaluate(() => scrollBy(0, 137));
  const top = await page.evaluate(() => Math.round(scrollY));
  const reading = await page.evaluate(() => {
    const all = [...document.querySelectorAll("main .ProseMirror p")];
    return all.find((one) => one.getBoundingClientRect().bottom > 160)!
      .textContent!;
  });

  await button(page, /^送作者前/).click();
  await expect(old(page)).toBeVisible();
  await expect(editor(page)).toHaveCount(0);
  await expect(old(page).getByText(reading)).toBeInViewport();
  await expect(old(page).getByText("后来加的字")).toHaveCount(0);
  // 会改稿件的都点不动，查找栏收起来。
  for (const name of ["撤销", "重做", "查找替换"]) {
    await expect(button(page, name)).toBeDisabled();
  }
  await expect(page.getByLabel("标题层级")).toBeDisabled();
  await expect(search).toHaveCount(0);
  await page.keyboard.type("不该进去");
  await expect(old(page).getByText("不该进去")).toHaveCount(0);
  await expect(button(page, /^送作者前/)).toHaveAttribute(
    "aria-current",
    "true",
  );

  await button(page, "回到现在").click();
  await expect(old(page)).toHaveCount(0);
  await expect(editor(page)).toBeVisible();
  expect(await page.evaluate(() => Math.round(scrollY))).toBe(top);
  await expect(panel(page)).toHaveAccessibleName("稿次与版本");
  // 找的字、换成什么、看到第几处，都和看旧版以前一样，光标也还在稿件里。
  await expect(looked).toHaveValue("比去年浅");
  await expect(search.getByLabel("替换成")).toHaveValue("比前年浅");
  await expect(search.locator("span[aria-live]")).toHaveText(nth!);
  for (const name of ["撤销", "重做", "查找替换"]) {
    await expect(button(page, name)).toBeEnabled();
  }
  await page.keyboard.type("接着写");
  await expect(editor(page).locator("p").nth(150)).toContainText("接着写");
});

test("看旧版时连按撤销、重做，都改不到盖在下面的稿件", async ({ page }) => {
  await savedThenTyped(page);
  const typed = await editor(page).locator("p").nth(1).textContent();
  await button(page, /^送作者前/).click();
  await expect(old(page)).toBeVisible();
  const name = page.getByLabel("版本的名字");
  await name.click();
  await page.keyboard.type("二");
  for (const key of ["z", "z", "z", "z", "z", "z", "Shift+z", "y", "y"]) {
    await page.keyboard.press(`ControlOrMeta+${key}`);
  }
  await sent(page);
  // 撤销要先问一声能撤什么；一句都没有问，就是没有做。
  expect(await calls(page, "manuscript.history")).toEqual([]);
  expect(await calls(page, "manuscript.undo")).toEqual([]);
  await button(page, "回到现在").click();
  await expect(editor(page).locator("p").nth(1)).toHaveText(typed!);
  // 回来以后照样能撤。
  await page.keyboard.press("ControlOrMeta+z");
  await expect
    .poll(() => calls(page, "manuscript.history"))
    .not.toHaveLength(0);
});

test("在书库的输入框里连按撤销，改不到收起来的稿件", async ({ page }) => {
  await type(page, "后来加的字");
  await saved(page);
  await button(page, "书库").click();
  await page.locator("input:visible").first().click();
  await page.keyboard.type("二");
  for (let nth = 0; nth < 6; nth += 1) {
    await page.keyboard.press("ControlOrMeta+z");
  }
  await sent(page);
  expect(await calls(page, "manuscript.history")).toEqual([]);
});

test("看旧版时，提示条里会改稿件的点不动，别的照常；回到现在再选", async ({
  page,
}) => {
  await open(page, "?notes");
  await editor(page).locator("p").nth(2).click();
  await page.keyboard.press(LINE_START);
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Backspace");
  await saved(page);
  const also = button(page, "注文也删掉");
  await expect(also).toBeEnabled();
  const before = (await calls(page, "manuscript.commit_edit")).length;

  await button(page, /^收到第 2 稿/).click();
  await expect(old(page)).toBeVisible();
  await expect(also).toBeDisabled();
  await expect(button(page, "留着注文")).toBeEnabled();
  await expect(page.locator(".ai7-notice")).toContainText("先回到现在");
  await button(page, "回到现在").click();
  expect(await calls(page, "manuscript.commit_edit")).toHaveLength(before);
  await also.click();
  await expect
    .poll(() => calls(page, "manuscript.commit_edit"))
    .toHaveLength(before + 1);
});

test("没有存进去的草稿：看旧版时只能比较和另存，回到现在再定留哪份", async ({
  page,
}) => {
  await page.evaluate(() => window.book.hold("manuscript.commit_edit"));
  await type(page, "我写的");
  await page.evaluate(() => {
    window.book.elsewhere(1, "别处改成了这样。");
    window.book.release("manuscript.commit_edit");
  });
  const choose = button(page, "一处一处选");
  await expect(choose).toBeEnabled();
  await button(page, /^收到第 2 稿/).click();
  await expect(old(page)).toBeVisible();
  await expect(choose).toBeDisabled();
  await expect(button(page, "丢掉草稿，用已保存的")).toBeDisabled();
  await expect(button(page, "把文字另存成文件")).toBeEnabled();
  await button(page, "比较两边").click();
  await expect(page.locator(".ai7-notice")).toContainText("别处改成了这样。");
  await expect(choose).toBeDisabled();
  await button(page, "回到现在").click();
  await choose.click();
  await expect(button(page, "用我的草稿")).toBeEnabled();
});

test("看旧版时，右栏的标记只能看，处置不到盖在下面的稿件", async ({ page }) => {
  await open(page, "?marks");
  await button(page, "批注").click();
  const list = page.getByRole("listbox", { name: "标记" });
  const card = list.getByRole("option");
  await expect(card).toContainText("江水");
  await card.locator("del").click();
  await button(page, "稿次与版本").click();
  await button(page, /^收到第 2 稿/).click();
  await expect(old(page)).toBeVisible();
  await button(page, "批注").click();
  await expect(card).toContainText("江水");
  const accept = card.locator("button", { hasText: /^接受$/ });
  await accept.click({ force: true });
  await list.focus();
  for (const key of ["a", "r", "ControlOrMeta+z"]) {
    await page.keyboard.press(key);
  }
  // 要是做了，得来回好几趟才写下：等它忙完再看。
  await expect(list).toHaveAttribute("aria-busy", "false");
  expect(await calls(page, "marks.change")).toEqual([]);
  await expect(panel(page)).toContainText("先回到现在");
  expect(await calls(page, "manuscript.history")).toEqual([]);

  await button(page, "回到现在").click();
  await expect(panel(page)).not.toContainText("先回到现在");
  await accept.click();
  await expect.poll(() => calls(page, "marks.change")).toHaveLength(1);
});

test("书名旁的“版本”在哪一页都点得开稿次与版本", async ({ page }) => {
  await button(page, "稿次与版本").click();
  await expect(panel(page)).toHaveCount(0);
  const entry = button(page, "版本");
  await entry.click();
  await expect(panel(page)).toHaveAccessibleName("稿次与版本");
  await button(page, "交付").click();
  await expect(editor(page)).toHaveCount(0);
  await entry.click();
  await expect(editor(page)).toBeVisible();
  await expect(panel(page)).toHaveAccessibleName("稿次与版本");
});

test("旧版里的注号、图和表格都在原来的地方，几页接着读", async ({ page }) => {
  await page.evaluate(() => {
    const id = (nth: number) =>
      `00000000-0000-4000-8000-${`${nth}`.padStart(12, "0")}` as never;
    const all = window.book.versions[1]!.paragraphs;
    // 图在头一页，注文在最后一页。
    all[1]!.anchors = [
      { at: 4, what: "image", source: "x", original: id(99) },
      { at: 5, what: "note", note: id(9001) },
    ];
    const cell = (row: number, column: number) => ({
      ...{ table: 0, rows: 2, columns: 2, row_span: 1, column_span: 1 },
      ...{ row, column },
    });
    all[2]!.cell = cell(0, 0);
    all[3]!.cell = cell(1, 1);
    const note = { id: id(9001), text: "头一条注。", anchors: [] };
    all.push({ ...all[4]!, ...note });
  });
  await button(page, /^收到第 2 稿/).click();
  const first = old(page).locator("[data-id]").nth(1);
  await expect(first).toHaveText(
    "第1段。〔图〕河1水比去年浅，船要绕到对岸才能靠。",
  );
  await expect(old(page).locator("td")).toHaveText([
    /^第2段/,
    "",
    "",
    /^第3段/,
  ]);
  await old(page).locator("[data-id]").last().scrollIntoViewIfNeeded();
  const note = old(page).locator("[data-id]").last();
  await expect(note).toHaveText("1头一条注。");
  await expect(old(page).getByRole("heading", { name: "注" })).toBeVisible();
});

test("按 Esc 回到现在，光标还在原处；换到别的页再回来，旧版已经退出", async ({
  page,
}) => {
  await savedThenTyped(page);
  await button(page, /^送作者前/).click();
  await expect(old(page)).toBeVisible();
  // 看着旧版点目录，不挪动盖在下面的光标。
  await button(page, "目录").click();
  await panel(page)
    .getByRole("button", { name: /^第二章/ })
    .click();
  await button(page, "稿次与版本").click();
  await page.keyboard.press("Escape");
  await expect(old(page)).toHaveCount(0);
  // 光标还在原来的地方，接着打就是接着写。
  await page.keyboard.type("，接着写");
  await expect(editor(page)).toContainText("后来加的字，接着写");
  await saved(page);

  await button(page, /^送作者前/).click();
  await expect(old(page)).toBeVisible();
  await button(page, "书库").click();
  await button(page, "渡口").click();
  await expect(editor(page)).toContainText("渡口的灯还亮着。");
  await button(page, "书库").click();
  await button(page, "桂花巷").click();
  await expect(editor(page)).toContainText("后来加的字，接着写");
  await expect(old(page)).toHaveCount(0);
});

test("恢复：说清会怎样，确认以后换成旧的样子，还能返回", async ({ page }) => {
  await savedThenTyped(page);
  await page.evaluate(() => {
    window.book.counts = { reopened: 3, edited: 2, unplaced: 1 };
  });
  await button(page, /^送作者前/).click();
  await button(page, "恢复到这一版").click();
  await expect(asked(page)).toContainText("有 1 段和现在不一样");
  await expect(asked(page)).toContainText("现在的整本会先存成一版");
  await expect(asked(page)).toContainText("叫“恢复以前”");
  await expect(asked(page)).toContainText("以前的步骤就不能再撤了");
  await expect(asked(page)).toContainText(
    "收过新的一稿、合并过备份以后就不能返回了",
  );
  await expect(asked(page)).toContainText("3 条");
  await expect(asked(page)).toContainText("要重新确认");
  await expect(asked(page)).toContainText("2 条");
  await expect(asked(page)).toContainText("1 条");
  await expect(asked(page)).toContainText("位置待确认");
  await asked(page).getByRole("button", { name: "恢复到这一版" }).click();

  await expect(old(page)).toHaveCount(0);
  await expect(editor(page)).not.toContainText("后来加的字");
  await expect(page.locator(".ai7-notice")).toContainText("恢复到“送作者前”");

  // 恢复以后写的字不丢，返回时说清哪一段要换回去。
  await type(page, "恢复以后写的");
  await saved(page);
  await page.evaluate(() => {
    window.book.conflicts = [1, 5].map((nth) => ({
      what: "text",
      paragraph: window.book.now[nth]!.id,
    }));
  });
  await button(page, "返回到恢复以前").click();
  await expect(asked(page)).toContainText("恢复以后写的");
  await expect(asked(page)).toContainText("第5段。河水比去年浅");
  await expect(asked(page)).toContainText("可能会少一句，或者重一句");
  await expect(asked(page)).toContainText(
    "现在的整本会先存成一版，在右栏“自动留的”里，叫“恢复以前”",
  );
  await asked(page).getByRole("button", { name: "返回到恢复以前" }).click();
  await expect(editor(page)).toContainText("后来加的字");
  await expect(button(page, "返回到恢复以前")).toHaveCount(0);
});

test("只在页面里、还没存好的字：先存好才恢复；存不上就不恢复，也说出来", async ({
  page,
}) => {
  await savedThenTyped(page);
  await type(page, "刚打的");
  await button(page, /^送作者前/).click();
  await button(page, "恢复到这一版").click();
  await asked(page).getByRole("button", { name: "恢复到这一版" }).click();
  await expect(editor(page)).not.toContainText("刚打的");
  const kept = await page.evaluate(
    () => window.book.versions.at(-1)!.paragraphs[1]!.text,
  );
  expect(kept).toContain("刚打的");

  await page.evaluate(() => window.book.hold("manuscript.commit_edit"));
  await type(page, "存不上的");
  await button(page, /^送作者前/).click();
  await button(page, "恢复到这一版").click();
  await expect(panel(page)).toContainText("没有存好", { timeout: 15_000 });
  await expect(asked(page)).toHaveCount(0);
  expect(await calls(page, "versions.restore")).toHaveLength(1);
  await page.evaluate(() => window.book.release("manuscript.commit_edit"));
  await saved(page);
  await button(page, "回到现在").click();
  await expect(editor(page)).toContainText("存不上的");
});

test("预览以后稿件又变了：不恢复，重新算一遍再请编辑确认", async ({ page }) => {
  await savedThenTyped(page);
  await button(page, /^送作者前/).click();
  await button(page, "恢复到这一版").click();
  await expect(asked(page)).toContainText("有 1 段和现在不一样");
  await page.evaluate(() => window.book.elsewhere(5, "别处改的。"));
  await asked(page).getByRole("button", { name: "恢复到这一版" }).click();
  await expect(asked(page)).toContainText("没有恢复");
  await expect(asked(page)).toContainText("有 2 段和现在不一样");
  const texts = () =>
    page.evaluate(() => window.book.now.slice(0, 6).map(({ text }) => text));
  expect(await texts()).toContain("别处改的。");
  await asked(page).getByRole("button", { name: "恢复到这一版" }).click();
  await expect(asked(page)).toHaveCount(0);
  expect(await texts()).not.toContain("别处改的。");
});

test("连点两下只恢复一次；断线重发也只有一次", async ({ page }) => {
  await savedThenTyped(page);
  await button(page, /^送作者前/).click();
  await button(page, "恢复到这一版").click();
  await page.evaluate(() =>
    window.book.hold("versions.restore", { answered: true }),
  );
  const sure = asked(page).getByRole("button", { name: /恢复/ });
  await sure.dblclick();
  await expect(sure).toBeDisabled();
  await expect.poll(() => calls(page, "versions.restore")).toHaveLength(1);
  await page.evaluate(() => {
    window.book.disconnect();
    window.book.release("versions.restore");
  });
  await expect(asked(page)).toHaveCount(0);
  await expect(editor(page)).not.toContainText("后来加的字");
  const ids = (await calls(page, "versions.restore")).map(
    ({ restore }) => restore,
  );
  expect(new Set(ids).size).toBe(1);
  expect(await page.evaluate(() => window.book.restores.length)).toBe(1);
});

test("恢复的途中打的字留着", async ({ page }) => {
  await savedThenTyped(page);
  await button(page, /^送作者前/).click();
  await button(page, "恢复到这一版").click();
  await button(page, "回到现在").click();
  await page.evaluate(() => window.book.hold("versions.restore"));
  await asked(page).getByRole("button", { name: "恢复到这一版" }).click();
  await editor(page).locator("p").nth(9).click();
  await page.keyboard.press(LINE_END);
  await page.keyboard.type("途中打的");
  await page.evaluate(() => window.book.release("versions.restore"));
  await expect(asked(page)).toHaveCount(0);
  await saved(page);
  await expect(editor(page)).toContainText("途中打的");
  await expect(editor(page)).not.toContainText("后来加的字");
  const now = await page.evaluate(() => window.book.now[9]!.text);
  expect(now).toMatch(/途中打的$/);
});

test("恢复过两次：从最后一次开始返回，逐条说清留着谁", async ({ page }) => {
  await savedThenTyped(page);
  await page.evaluate(() => {
    const { book: service } = window;
    const [version] = service.versions.map(({ shown }) => shown.id);
    for (const nth of [1, 2]) {
      service.restores.push({
        restore: `00000000-0000-4000-8000-00000000000${nth}` as never,
        version: version!,
        kept: service.versions[1]!.shown.id,
        at: 1_760_009_000,
      });
    }
    service.change("versions", "first");
    const mark = "00000000-0000-4000-8000-0000000000aa";
    service.conflicts = [{ what: "decision", mark: mark as never }];
    service.on("marks.page", () => ({
      items: [
        {
          ...{ id: mark, quote: "河水比去年浅", state: "rejected" },
          position: { paragraph: service.now[7]!.id, start: 4, end: 10 },
        } as never,
      ],
      unreadable: [],
      next: null,
    }));
  });
  await expect(panel(page)).toContainText("恢复过 2 次");
  await button(page, "返回到恢复以前").click();
  await expect(asked(page)).toContainText("河水比去年浅");
  await expect(asked(page)).toContainText("后来定的是拒绝");
  await expect(asked(page)).toContainText("不会写回稿件");
  await expect(asked(page)).toContainText("在这一段：第7段。");
  await asked(page).getByRole("button", { name: "返回到恢复以前" }).click();
  await expect(panel(page)).toContainText("恢复过一次");
  const [first] = await calls(page, "versions.return");
  expect(first!.returns).toMatch(/2$/);
});

test("比较：勾两版，旧的在左，只摆出有变化的章和段", async ({ page }) => {
  await savedThenTyped(page);
  await page.getByRole("checkbox", { name: /现在的稿子/ }).check();
  await expect(button(page, "比较勾上的两版")).toBeDisabled();
  await page.getByRole("checkbox", { name: /送作者前/ }).check();
  await button(page, "比较勾上的两版").click();
  const view = page.getByRole("article", { name: /^比较/ });
  await expect(view).toContainText("从“送作者前”到“现在的稿子”");
  await expect(view).toContainText("头一章");
  await expect(view).toContainText("改了 1 段");
  await expect(view).not.toContainText("第二章");
  await expect(view.locator("del")).toHaveCount(1);
  await expect(view.locator("ins")).toContainText("后来加的字");
  await expect(view).toContainText("没有变");
  const [asked] = await calls(page, "versions.compare");
  expect(asked!.new).toEqual({ at: "now" });

  // 和现在一样的两版。
  await button(page, "回到现在").click();
  await page.getByRole("checkbox", { name: /现在的稿子/ }).uncheck();
  await page.getByRole("checkbox", { name: /收到第 2 稿/ }).check();
  await button(page, "比较勾上的两版").click();
  await expect(view).toContainText("一模一样");
});

test("比较：只改章名、只新分一章的，不说成段落先后变了", async ({ page }) => {
  await page.evaluate(() => {
    const none = { added: 0, removed: 0, changed: 0 };
    const chapter = (nth: number, title: string, change: string) => ({
      ...{ chapter: `00000000-0000-4000-8000-00000000000${nth}`, title },
      ...{ change, ...none },
    });
    window.book.on("versions.compare", () => ({
      items: [
        chapter(1, "改过名的", "changed"),
        chapter(2, "新分的", "added"),
        chapter(3, "并掉的", "removed"),
        chapter(4, "挪过的", "moved"),
      ] as never,
      unreadable: [],
      next: null,
    }));
  });
  await page.getByRole("checkbox", { name: /现在的稿子/ }).check();
  await page.getByRole("checkbox", { name: /收到第 2 稿/ }).check();
  await button(page, "比较勾上的两版").click();
  const row = (title: string) =>
    page
      .getByRole("article", { name: /^比较/ })
      .getByRole("button", { name: title });
  await expect(row("改过名的")).toHaveText(
    "改过名的 章名、分章或者段落的先后变了",
  );
  await expect(row("新分的")).toHaveText("新分的 新分出来的一章，段落原来就有");
  await expect(row("并掉的")).toHaveText("并掉的 不再是一章，段落并到了别的章");
  await expect(row("挪过的")).toHaveText("挪过的 整章挪了地方");
});

test("旧稿次只能看和比较", async ({ page }) => {
  await button(page, /^收到第 1 稿/).click();
  await expect(old(page)).toContainText("旧稿的一段。");
  await expect(button(page, "和现在比较")).toBeVisible();
  await expect(button(page, "恢复到这一版")).toHaveCount(0);
});

test("删掉导错的一稿：说清带走什么、找不找得回，确认才删", async ({ page }) => {
  await expect(button(page, "这一稿导错了")).toHaveCount(1);
  await button(page, "这一稿导错了").click();
  await expect(asked(page)).toContainText("收到第 1 稿");
  await expect(asked(page)).toContainText("4 条批注");
  await expect(asked(page)).toContainText("不能撤销");
  await asked(page).getByRole("button", { name: "先不删" }).click();
  expect(await calls(page, "versions.remove_round")).toHaveLength(0);
  await button(page, "这一稿导错了").click();
  await asked(page).getByRole("button", { name: "删掉第 2 稿" }).click();
  await expect(editor(page)).toContainText("旧稿的一段。");
  await expect(panel(page)).not.toContainText("第 2 稿");
  await expect(button(page, "这一稿导错了")).toHaveCount(0);
});

test("不能删的说清为什么", async ({ page }) => {
  await page.evaluate(() =>
    window.book.on("versions.round_removal", () => {
      throw window.failure({
        code: "VERSION_REFUSED",
        reason: { kind: "round_in_use" },
      });
    }),
  );
  await button(page, "这一稿导错了").click();
  await expect(asked(page)).toContainText("这一稿还有别的内容要用到");
  await expect(
    asked(page).getByRole("button", { name: "删掉第 2 稿" }),
  ).toHaveCount(0);
});

test("书名旁写现在是第几稿，删掉导错的一稿跟着改", async ({ page }) => {
  await expect(button(page, "版本")).toBeVisible();
  await page.evaluate(() => {
    const session = window.app.current!;
    session.book.set({ ...session.book.value, round: 2 });
  });
  await expect(button(page, "第 2 稿 · 版本")).toBeVisible();
  await button(page, "这一稿导错了").click();
  await button(page, "删掉第 2 稿").click();
  await expect(button(page, "第 1 稿 · 版本")).toBeVisible();
});

test("合并过备份、服务重启以后，先前的恢复不再给返回", async ({ page }) => {
  await savedThenTyped(page);
  await button(page, /^送作者前/).click();
  await button(page, "恢复到这一版").click();
  await asked(page).getByRole("button", { name: "恢复到这一版" }).click();
  await expect(button(page, "返回到恢复以前")).toBeVisible();
  await page.evaluate(() => {
    window.book.restores.length = 0;
    window.book.disconnect();
  });
  await expect(button(page, "返回到恢复以前")).toHaveCount(0);
});

test("版本清单读不成的，和别的读不成一样说，不说还没做好", async ({ page }) => {
  const asked = async () => (await calls(page, "versions.list")).length;
  const before = await asked();
  await page.evaluate(() => {
    window.book.on("versions.list", () => {
      throw window.failure({
        code: "NOT_IMPLEMENTED",
        reason: { kind: "stub" },
      });
    });
    window.app.cache.missed();
    window.book.change("versions", "first");
  });
  // 等重读回来再看：`not` 的断言头一下就过了，那时还什么都没画。
  await expect.poll(asked).toBeGreaterThan(before);
  await sent(page);
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => done(null))),
  );
  await expect(panel(page)).not.toContainText("这一部分还没有做好");
  await expect(page.getByLabel("版本的名字")).toBeVisible();
});

/** 换到还没看过的《渡口》，版本清单还没有读过。 */
async function openOther(page: Page): Promise<Locator> {
  await button(page, "书库").click();
  await button(page, "渡口").click();
  await expect(page.locator(".ai7-bar h1")).toHaveText("渡口");
  const side = button(page, "稿次与版本");
  if ((await side.getAttribute("aria-pressed")) !== "true") await side.click();
  // 头一本的右栏收着没拆，按名字找要认看得见的。
  return page.getByRole("textbox", { name: "版本的名字" });
}

test("清单还没读回来，“存为版本”按不动，读回来就能按", async ({ page }) => {
  await page.evaluate(() => window.book.hold("versions.list"));
  const name = await openOther(page);
  await name.fill("送作者前");
  await expect(button(page, "存为版本")).toBeDisabled();
  await name.press("Enter");
  await sent(page);
  expect(await calls(page, "versions.save")).toEqual([]);
  await page.evaluate(() => window.book.release("versions.list"));
  await button(page, "存为版本").click();
  await expect.poll(() => calls(page, "versions.save")).toHaveLength(1);
  await expect(name).toHaveValue("");
});

test("清单读不回来，说原因、给重试；读回来了能存", async ({ page }) => {
  await page.evaluate(() => {
    const { book, failure } = window;
    let failing = true;
    book.on("versions.list", ({ round }) => {
      // 只让存版要看的那一份读不成。
      if (round === null && failing) {
        failing = false;
        throw failure(
          {
            code: "TIMED_OUT",
            reason: { kind: "nothing_written", limit_ms: 10_000 },
          },
          { next: "retry", retryable: true },
        );
      }
      return { items: [], unreadable: [], next: null };
    });
  });
  const name = await openOther(page);
  await name.fill("送作者前");
  await expect(button(page, "存为版本")).toBeDisabled();
  const failed = panel(page).locator(".ai7-failed");
  await expect(failed).toContainText(/\S/);
  await failed.getByRole("button", { name: "再试一次" }).click();
  await expect(failed).toHaveCount(0);
  await button(page, "存为版本").click();
  await expect.poll(() => calls(page, "versions.save")).toHaveLength(1);
});

const closing = async (page: Page, words: string) => {
  await page.evaluate(() => window.book.askToClose());
  await expect(page.getByRole("alert")).toContainText(words, {
    timeout: 9000,
  });
};

test("正在存版本时点关闭：说得出是哪一步，做完了改口", async ({ page }) => {
  await page.evaluate(() => window.book.hold("versions.save"));
  await page.getByLabel("版本的名字").fill("送作者前");
  await button(page, "存为版本").click();
  await expect.poll(() => calls(page, "versions.save")).toHaveLength(1);
  await closing(page, "刚才点的“存版本”那一步还没有做完");
  // 存版本不改稿件的字，页面没了也不算丢字。
  const steps = () => page.evaluate(() => window.app.current!.unsettled.steps);
  expect(await steps()).toMatchObject([{ name: "存版本", rewrites: false }]);
  await page.evaluate(() => window.book.release("versions.save"));
  await expect(page.getByRole("alert")).toContainText("都存好了");
  expect(await steps()).toEqual([]);
});

test("正在恢复版本时点关闭：说得出是哪一步，算改稿", async ({ page }) => {
  await savedThenTyped(page);
  await button(page, /^送作者前/).click();
  await button(page, "恢复到这一版").click();
  await page.evaluate(() => window.book.hold("versions.restore"));
  await asked(page).getByRole("button", { name: "恢复到这一版" }).click();
  await expect.poll(() => calls(page, "versions.restore")).toHaveLength(1);
  await closing(page, "刚才点的“恢复版本”那一步还没有做完");
  expect(
    await page.evaluate(() => window.app.current!.unsettled.steps),
  ).toMatchObject([{ name: "恢复版本", rewrites: true }]);
  await page.evaluate(() => window.book.release("versions.restore"));
  await expect(page.getByRole("alert")).toContainText("都存好了");
});

/** 每次读一稿的版本清单，问的是从哪里往后。 */
const pagesAsked = async (page: Page) =>
  (await calls(page, "versions.list"))
    .filter(({ round }) => round !== null)
    .map(({ after }) => after as unknown);

test("版本清单重读没读成：手里的照旧摆着，也说没读成；重试成了收走", async ({
  page,
}) => {
  await page.evaluate(() => {
    const { book, failure } = window;
    const list = book.versions.map(({ shown }) => shown).reverse();
    let failing = true;
    book.on("versions.list", ({ round }) => {
      if (failing && round !== null) {
        throw failure({
          code: "STORAGE_FAILED",
          reason: { kind: "nothing_written" },
        });
      }
      const items = list.filter((one) => !round || one.round === round);
      return { items, unreadable: [], next: null };
    });
    book.change("versions", "first");
    (window as { fixed?: () => void }).fixed = () => (failing = false);
  });
  const failed = panel(page).locator(".ai7-failed");
  await expect(failed).toHaveCount(2);
  await expect(button(page, /^收到第 2 稿/)).toBeVisible();
  await page.evaluate(() => (window as { fixed?: () => void }).fixed!());
  await failed.first().getByRole("button", { name: "再试一次" }).click();
  await expect(failed).toHaveCount(1);
  await failed.getByRole("button", { name: "再试一次" }).click();
  await expect(failed).toHaveCount(0);
  await expect(button(page, /^收到第 2 稿/)).toBeVisible();
});

test("版本清单有两页：读后一页时清单变了、通知没有到，自己从头读齐", async ({
  page,
}) => {
  await page.evaluate(() => {
    const { book } = window;
    const [one, two] = book.versions.map(({ shown }) => shown);
    const state = { name: "变以前的", turned: false };
    book.on("versions.list", ({ round, after }) => {
      const page = (items: unknown[], next: string | null) =>
        ({ items, unreadable: [], next }) as never;
      if (round !== two!.round) return page(round ? [] : [two, one], null);
      if (!after) return page([two], "后面");
      // 后一页算好以前，清单刚好变了一次，这一次不通知。
      if (!state.turned) {
        state.turned = true;
        state.name = "变以后的";
        book.change("versions", "first", false);
      }
      const id = "00000000-0000-4000-8000-0000000000aa";
      return page([{ ...two, id, name: state.name }], null);
    });
    book.change("versions", "first");
  });
  await expect(button(page, /^变以后的/)).toBeVisible();
  await expect(button(page, /^收到第 2 稿/)).toBeVisible();
  await expect(panel(page).locator(".ai7-failed")).toHaveCount(0);
});

test("版本清单有两页：重读时不先变空；后一页没读成，重试只读那一页", async ({
  page,
}) => {
  await page.evaluate(() => {
    const { book, failure } = window;
    const [one, two] = book.versions.map(({ shown }) => shown);
    const state = { fails: false };
    (window as { state?: typeof state }).state = state;
    book.on("versions.list", ({ round, after }) => {
      const page = (items: unknown[], next: string | null) =>
        ({ items, unreadable: [], next }) as never;
      if (round !== two!.round) return page(round ? [] : [two, one], null);
      if (!after) return page([two], "后面");
      if (state.fails) {
        throw failure({
          code: "STORAGE_FAILED",
          reason: { kind: "nothing_written" },
        });
      }
      return page(
        [
          {
            ...two,
            id: "00000000-0000-4000-8000-0000000000aa",
            name: "后一页的",
          },
        ],
        null,
      );
    });
    book.change("versions", "first");
  });
  const first = button(page, /^收到第 2 稿/);
  const later = button(page, /^后一页的/);
  await expect(later).toBeVisible();

  // 重读的途中一刻也不许变空。
  await page.evaluate(() => {
    const gone = new MutationObserver(() => {
      if (!document.body.innerText.includes("后一页的"))
        document.title = "空过";
    });
    gone.observe(document.body, { childList: true, subtree: true });
    window.book.change("versions", "first");
  });
  const before = (await pagesAsked(page)).length;
  await expect
    .poll(async () => (await pagesAsked(page)).slice(before))
    .toContain("后面");
  await sent(page);
  await expect(first).toBeVisible();
  await expect(later).toBeVisible();
  await expect(page).not.toHaveTitle("空过");

  // 后一页没读成。
  await page.evaluate(() => {
    (window as unknown as { state: { fails: boolean } }).state.fails = true;
    window.book.change("versions", "first");
  });
  const failed = panel(page).locator(".ai7-failed");
  await expect(failed).toHaveCount(1);
  await expect(first).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as { state: { fails: boolean } }).state.fails = false;
  });
  const asked = (await pagesAsked(page)).length;
  await failed.getByRole("button", { name: "再试一次" }).click();
  await expect(failed).toHaveCount(0);
  await expect(later).toBeVisible();
  await expect
    .poll(async () => (await pagesAsked(page)).slice(asked))
    .toEqual(["后面"]);
  await sent(page);
  expect((await pagesAsked(page)).slice(asked)).toEqual(["后面"]);
});

test("空书的版本清单没读成：同一句原因只说一遍", async ({ page }) => {
  await page.evaluate(() => {
    const { book, failure } = window;
    book.on("versions.rounds", () => ({
      items: [],
      unreadable: [],
      next: null,
    }));
    let failing = true;
    book.on("versions.list", () => {
      if (failing) {
        throw failure({
          code: "STORAGE_FAILED",
          reason: { kind: "nothing_written" },
        });
      }
      return { items: [], unreadable: [], next: null };
    });
    (window as { fixed?: () => void }).fixed = () => (failing = false);
  });
  await openOther(page);
  const failed = page.locator(".ai7-versions:visible .ai7-failed");
  await expect(failed).toHaveCount(1);
  await sent(page);
  await expect(failed).toHaveCount(1);
  await page.evaluate(() => (window as { fixed?: () => void }).fixed!());
  await failed.getByRole("button", { name: "再试一次" }).click();
  await expect(failed).toHaveCount(0);
});
