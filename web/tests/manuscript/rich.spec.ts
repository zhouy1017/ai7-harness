import { expect, type Page, test } from "@playwright/test";
import { LINE_END, LINE_START } from "../support/keys";
import {
  button,
  caret,
  commits,
  compose,
  drafts,
  line,
  notice,
  numbers,
  paste,
  redo,
  open,
  right,
  same,
  undo,
} from "./support";

// 带脚注、表格和图的稿件。段的先后：0 标题，1 甲乙，2 带图的，3–5 表格里的，6 表格后面，7、8 注文。

test.beforeEach(async ({ page }) => {
  await open(page, "?rich");
});

const anchors = (nth: number) => window.service.kept.all[nth]!.anchors;

/** 存好以后这一段的字，注号写成 ¹，图写成 ▢，都在它们自己的位置上。 */
async function drawn(page: Page, nth: number): Promise<string> {
  const text = (await same(page))[nth]!;
  const all = await page.evaluate(anchors, nth);
  let done = "";
  for (let at = 0; at <= text.length; at += 1) {
    for (const one of all) {
      if (one.at === at) done += one.what === "note" ? "¹" : "▢";
    }
    done += text[at] ?? "";
  }
  return done;
}

/** 光标画在注号的哪一边。 */
const caretBeforeNote = (page: Page, nth: number) =>
  line(page, nth).evaluate((paragraph) => {
    const { focusNode, focusOffset } = getSelection()!;
    const note = document.createRange();
    note.setStartBefore(paragraph.querySelector("sup")!);
    note.collapse(true);
    return note.comparePoint(focusNode!, focusOffset) <= 0;
  });

test.describe("光标在注号哪一边，字就写在哪一边", () => {
  test("从左边走过来在前面，再走一步到后面，往回也一样", async ({ page }) => {
    await caret(page, 1, "start");
    await right(page, 1);
    expect(await caretBeforeNote(page, 1)).toBe(true);
    await page.keyboard.type("前");
    expect(await drawn(page, 1)).toBe("甲前¹乙");
    await right(page, 1);
    expect(await caretBeforeNote(page, 1)).toBe(false);
    await page.keyboard.type("后");
    expect(await drawn(page, 1)).toBe("甲前¹后乙");
    await page.keyboard.press(LINE_END);
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    expect(await caretBeforeNote(page, 1)).toBe(false);
    await page.keyboard.type("右");
    expect(await drawn(page, 1)).toBe("甲前¹右后乙");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    expect(await caretBeforeNote(page, 1)).toBe(true);
    await page.keyboard.type("左");
    expect(await drawn(page, 1)).toBe("甲前左¹右后乙");
  });

  for (const pause of [0, 900]) {
    test(`退格删到注号跟前再打，字在注号前面（停 ${pause} 毫秒）`, async ({
      page,
    }) => {
      await caret(page, 1, "start");
      await right(page, 1);
      await page.keyboard.press("Backspace");
      await page.waitForTimeout(pause);
      await page.keyboard.type("丙");
      expect(await drawn(page, 1)).toBe("丙¹乙");
      await undo(page);
      if (pause) await undo(page);
      await expect(line(page, 1)).toHaveText("甲1乙");
      expect(await drawn(page, 1)).toBe("甲¹乙");
    });
  }

  test("段尾有注号：按行末键，接着打的在后面；删掉前面的字再打，还在前面", async ({
    page,
  }) => {
    await caret(page, 2, "end");
    await page.keyboard.type("后面");
    expect(await drawn(page, 2)).toBe("图在这里▢和这里▢。¹后面");
    // 光标已经在行末、注号前面，再按一次行末键就到后面。
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.type("！");
    expect(await drawn(page, 2)).toBe("图在这里▢和这里▢。！¹");
    await page.keyboard.press(LINE_END);
    await page.keyboard.type("完");
    expect(await drawn(page, 2)).toBe("图在这里▢和这里▢。！¹完");
  });

  test("段首有注号：按行首键在前面", async ({ page }) => {
    await caret(page, 1, "end");
    await page.keyboard.press(LINE_START);
    await page.keyboard.press("Delete");
    await expect(line(page, 1)).toHaveText("1乙");
    await page.keyboard.press(LINE_END);
    await page.keyboard.press(LINE_START);
    await page.keyboard.type("前");
    expect(await drawn(page, 1)).toBe("前¹乙");
  });

  test("点在注号、图的左半边右半边", async ({ page }) => {
    const note = (await line(page, 1).locator("sup").boundingBox())!;
    const y = note.y + note.height;
    await page.mouse.click(note.x + note.width + 2, y);
    await page.keyboard.type("右");
    expect(await drawn(page, 1)).toBe("甲¹右乙");
    await page.waitForTimeout(700);
    await page.mouse.click(note.x - 2, y);
    await page.keyboard.type("左");
    expect(await drawn(page, 1)).toBe("甲左¹右乙");
    const picture = line(page, 2).locator(".ai7-image").last();
    for (const [part, letter] of [
      [0.9, "右"],
      [0.1, "左"],
    ] as const) {
      const { x, y, width, height } = (await picture.boundingBox())!;
      await page.mouse.click(x + width * part, y + height / 2);
      await page.keyboard.type(letter);
      await same(page);
    }
    expect(await drawn(page, 2)).toBe("图在这里▢和这里左▢右。¹");
  });

  test("在注号前面组字，不打断；选着字组字，注号留在后面", async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    await page.evaluate(() => {
      const ended = { times: 0 };
      Object.assign(window, { ended });
      document.addEventListener("compositionend", () => (ended.times += 1));
    });
    const ended = () =>
      page.evaluate(
        () => (window as never as { ended: { times: number } }).ended.times,
      );
    await caret(page, 1, "start");
    await right(page, 1);
    for (const text of ["q", "qi", "qiu", "qi", "qiu"]) {
      await compose(cdp, text);
      await page.waitForTimeout(60);
    }
    expect(await ended()).toBe(0);
    await expect(line(page, 1)).toHaveText("甲qiu1乙");
    await cdp.send("Input.insertText", { text: "秋" });
    expect(await drawn(page, 1)).toBe("甲秋¹乙");
    await page.keyboard.press("Shift+ArrowLeft");
    for (const text of ["d", "do", "dong"]) {
      await compose(cdp, text);
      await page.waitForTimeout(60);
    }
    expect(await ended()).toBe(1);
    await cdp.send("Input.insertText", { text: "冬" });
    expect(await drawn(page, 1)).toBe("甲冬¹乙");
    // 到注号后面再组。
    await right(page, 1);
    await compose(cdp, "xia");
    await cdp.send("Input.insertText", { text: "夏" });
    expect(await drawn(page, 1)).toBe("甲冬¹夏乙");
    const sent = (await commits(page)).flatMap(({ changes }) => changes);
    expect(JSON.stringify(sent)).not.toMatch(/"text":"[a-z]/);
  });

  test("两边都有注号、图，选着中间的字组字，两边都不动", async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    // 并成一段：甲¹乙，后面接着有图的那一段。
    await caret(page, 1, "end");
    await page.keyboard.press("Delete");
    const whole = await drawn(page, 1);
    const [, front, middle, rear] = /^(.*¹)(.+?)(▢.*)$/.exec(whole)!;
    await caret(page, 1, "start");
    // 走到注号后面，再把到图为止的字都选上。
    await right(page, 2);
    for (const _ of middle!) await page.keyboard.press("Shift+ArrowRight");
    // 输入法会在已经组着的字前面加字。
    for (const text of ["b", "ab", "cab", "ab"]) {
      await compose(cdp, text);
      await page.waitForTimeout(60);
    }
    await cdp.send("Input.insertText", { text: "丙" });
    expect(await drawn(page, 1)).toBe(`${front}丙${rear}`);
  });

  test("粘贴照光标的那一边；替换不带走旁边的注号", async ({ page }) => {
    await caret(page, 1, "start");
    await right(page, 1);
    await paste(page, "粘");
    expect(await drawn(page, 1)).toBe("甲粘¹乙");
    await right(page, 1);
    await paste(page, "贴");
    expect(await drawn(page, 1)).toBe("甲粘¹贴乙");
    for (const [find, text] of [
      ["粘", "换一"],
      ["贴", "换二"],
    ] as const) {
      await page.evaluate(
        ([find, text]) => {
          const { editor } = window.app.current!;
          const one = editor!.paragraphs()[1]!;
          const start = one.text.indexOf(find);
          editor!.replace({ paragraph: one.id, start, end: start + 1 }, text);
        },
        [find, text] as const,
      );
    }
    expect(await drawn(page, 1)).toBe("甲换一¹换二乙");
  });

  /** 种子。每次按的键都一样。 */
  for (const seed of [201_008, 201_009, 201_010]) {
    test(`在注号和图旁边随便按，编辑器和服务总是一样（${seed}）`, async ({
      page,
    }) => {
      const random = numbers(seed);
      const cdp = await page.context().newCDPSession(page);
      const press = (key: string) => page.keyboard.press(key);
      const back = async (which: typeof undo) => {
        await which(page);
        await page.waitForFunction(() => !window.app.current!.unsaved);
      };
      const keys: (() => Promise<unknown>)[] = [
        () => page.keyboard.type("春"),
        () => page.keyboard.type("风𠮷"),
        async () => {
          await compose(cdp, "pin");
          await compose(cdp, "pinyin");
          await cdp.send("Input.insertText", { text: "字" });
        },
        () => press("Backspace"),
        () => press("Backspace"),
        () => press("Delete"),
        () => press("ArrowLeft"),
        () => press("ArrowLeft"),
        () => press("ArrowRight"),
        () => press("ArrowRight"),
        () => press("Shift+ArrowLeft"),
        () => press("Shift+ArrowRight"),
        () => press(LINE_START),
        () => press(LINE_END),
        () => press("Enter"),
        () => paste(page, "贴"),
        () => back(undo),
        () => back(redo),
        () => page.waitForTimeout(random(600)),
      ];
      await caret(page, 1, "end");
      for (let nth = 0; nth < 120; nth += 1) await keys[random(keys.length)]!();
      await page.keyboard.type("完");
      const texts = await same(page);
      expect(await drafts(page)).toEqual([]);
      const steps = await page.evaluate(() => window.service.kept.done.length);
      for (let nth = 0; nth < steps; nth += 1) await back(undo);
      expect(await drawn(page, 1)).toBe("甲¹乙");
      expect(await drawn(page, 2)).toBe("图在这里▢和这里▢。¹");
      for (let nth = 0; nth < steps; nth += 1) await back(redo);
      expect(await same(page)).toEqual(texts);
    });
  }
});

test.describe("删掉的字带走了注号", () => {
  /** 从标题末尾选到第 6 段开头以前的一段，删掉中间两段。 */
  const cross = async (page: Page) => {
    await caret(page, 0, "end");
    await page.evaluate(() => {
      const [from, to] = [0, 2].map(
        (nth) => document.querySelectorAll(".ai7-editor p")[nth]!,
      );
      getSelection()!.setBaseAndExtent(from!, 1, to!, 0);
    });
    await page.waitForTimeout(50);
    await page.keyboard.press("Delete");
  };

  test("照样删掉，问一声注文留不留，不挡打字；两步都撤得回", async ({
    page,
  }) => {
    // 头一条注有两段。
    await caret(page, 7, "end");
    await page.keyboard.press("Enter");
    await page.keyboard.type("注的第二段");
    const before = await same(page);
    await cross(page);
    const kept = await same(page);
    expect(kept[0]).toBe("头一章图在这里和这里。");
    expect(kept.slice(5)).toEqual(["头一条注。", "注的第二段", "第二条注。"]);
    await expect(notice(page)).toContainText("1 条注的号码");
    await page.keyboard.type("接着打");
    expect((await same(page))[0]).toBe("头一章接着打图在这里和这里。");
    await expect(notice(page)).toBeVisible();
    await button(page, "注文也删掉").click();
    await expect(notice(page)).toBeHidden();
    expect((await same(page)).slice(5)).toEqual(["第二条注。"]);
    await expect(page.locator(".ai7-notes p")).toHaveText(["1第二条注。"]);

    for (let nth = 0; nth < 3; nth += 1) await undo(page);
    await expect(line(page, 1)).toHaveText("甲1乙");
    expect(await same(page)).toEqual(before);
    expect(await drawn(page, 1)).toBe("甲¹乙");
  });

  test("留着注文就不动；撤销把号码放回来，提示自己收起", async ({ page }) => {
    const before = await same(page);
    await cross(page);
    await button(page, "留着注文").click();
    await expect(notice(page)).toBeHidden();
    expect((await same(page)).slice(5)).toEqual(["头一条注。", "第二条注。"]);
    await undo(page);
    await expect(line(page, 1)).toHaveText("甲1乙");
    await cross(page);
    await expect(notice(page)).toContainText("1 条注的号码");
    await undo(page);
    await expect(notice(page)).toBeHidden();
    expect(await same(page)).toEqual(before);
    // 没有注号的段，删掉不问。
    await caret(page, 6, "end");
    await page.keyboard.press("Enter");
    await page.keyboard.type("空段");
    await page.keyboard.press("Enter");
    await page.keyboard.type("后");
    await page.keyboard.press("Shift+ArrowUp");
    await page.keyboard.press("Shift+ArrowUp");
    await page.keyboard.press("Delete");
    await same(page);
    await expect(notice(page)).toBeHidden();
  });
});

test("删掉注两边的字再撤销，注还在两个字中间", async ({ page }) => {
  await caret(page, 1, "end");
  // 号码夹在中间，退格删的还是字。
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  expect((await same(page))[1]).toBe("");
  expect(await page.evaluate(anchors, 1)).toEqual([
    expect.objectContaining({ at: 0 }),
  ]);
  await expect(line(page, 1).locator("sup")).toHaveText("1");
  await undo(page);
  await expect.poll(async () => (await same(page))[1]).toBe("甲乙");
  expect(await page.evaluate(anchors, 1)).toEqual([
    expect.objectContaining({ at: 1 }),
  ]);
});

test("脚注看得见，改得了，号码点得过去", async ({ page }) => {
  await expect(page.locator(".ai7-notes p")).toHaveText([
    "1头一条注。",
    "2第二条注。",
  ]);
  await line(page, 2).locator("sup").click();
  await page.keyboard.type("改过，");
  expect((await same(page)).at(-1)).toBe("改过，第二条注。");
  // 两条注不能并成一条，头一条也不能并到正文里。
  for (const nth of [7, 8]) {
    // 段首是号码，点上去就跳走了。
    await caret(page, nth, "end");
    await page.keyboard.press(LINE_START);
    await page.keyboard.press("Backspace");
    await expect(notice(page)).toContainText("不能并");
    await button(page, "知道了").click();
  }
  await caret(page, 7, "end");
  await page.keyboard.press("Enter");
  await page.keyboard.type("注的第二段");
  expect((await same(page)).slice(7)).toEqual([
    "头一条注。",
    "注的第二段",
    "改过，第二条注。",
  ]);
});

test("表格只能看：改不了，也不会被一起删掉", async ({ page }) => {
  await expect(page.locator(".ai7-table td")).toHaveText([
    "格一",
    "格二",
    "",
    "格四",
  ]);
  const before = await same(page);
  await line(page, 3).click();
  await page.keyboard.type("字");
  await caret(page, 6, "start");
  await page.keyboard.press("Backspace");
  await expect(notice(page)).toContainText("表格在这里只能看");
  await button(page, "知道了").click();
  await line(page, 2).click();
  await page.keyboard.press(LINE_START);
  await page.evaluate(() => {
    const [from, to] = [1, 6].map(
      (nth) => document.querySelectorAll(".ai7-editor p")[nth]!,
    );
    getSelection()!.setBaseAndExtent(from!, 0, to!, 0);
  });
  await page.waitForTimeout(50);
  await page.keyboard.press("Delete");
  await expect(notice(page)).toContainText("稿件没有变");
  await page.waitForTimeout(500);
  expect(await commits(page)).toEqual([]);
  expect(await same(page)).toEqual(before);
});

test("图显示出来；显示不了的留着位置，写明为什么", async ({ page }) => {
  await expect(line(page, 2).getByRole("img")).toHaveAttribute(
    "src",
    /^data:image\/gif;base64,/,
  );
  await expect(line(page, 2).locator(".ai7-image").last()).toHaveText(
    "〔图太大，这里不显示，导出时原样保留〕",
  );
  // 图后面打字，图不重新取。
  const asked = () =>
    page.evaluate(
      () =>
        window.service.calls.filter(({ op }) => op.name === "manuscript.image")
          .length,
    );
  const before = await asked();
  await caret(page, 2, "start");
  await right(page, 4);
  await page.keyboard.type("字");
  expect((await same(page))[2]).toMatch(/字/);
  expect(await asked()).toBe(before);
});
