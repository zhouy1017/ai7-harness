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

  test("上下左右走过来，一点不等就打字，也在走过来的那一边", async ({
    page,
  }) => {
    const cdp = await page.context().newCDPSession(page);
    const type = (text: string) => cdp.send("Input.insertText", { text });
    // 上一段的光标在第 3 个字后面，这一段的在第 1 个：位置要从全书算，不能只看段内第几个字。
    await caret(page, 1, "end");
    await page.keyboard.press("Backspace");
    await caret(page, 0, "end");
    await page.keyboard.press("ArrowDown");
    await type("下");
    expect(await drawn(page, 1)).toBe("甲下¹");
    await page.keyboard.press("ArrowRight");
    await type("右");
    expect(await drawn(page, 1)).toBe("甲下¹右");
    await page.keyboard.press("ArrowLeft");
    await type("左");
    expect(await drawn(page, 1)).toBe("甲下¹左右");
  });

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

  const halves = async (page: Page) => [
    await drawn(page, 1),
    await drawn(page, 2),
  ];

  test("回车：在注号前面按的，注号跟到下一段；在后面按的，留在前一段", async ({
    page,
  }) => {
    const before = await same(page);
    await caret(page, 1, "start");
    await right(page, 1);
    await page.keyboard.press("Enter");
    expect(await halves(page)).toEqual(["甲", "¹乙"]);
    // 光标在后一段的最前面，注号的前面。
    await page.keyboard.type("前");
    expect(await halves(page)).toEqual(["甲", "前¹乙"]);
    await undo(page);
    await undo(page);
    await expect(line(page, 1)).toHaveText("甲1乙");
    expect(await same(page)).toEqual(before);
    expect(await drawn(page, 1)).toBe("甲¹乙");

    await caret(page, 1, "start");
    await right(page, 2);
    await page.keyboard.press("Enter");
    expect(await halves(page)).toEqual(["甲¹", "乙"]);
  });

  test("注号在段首段尾：回车也看光标在哪一边", async ({ page }) => {
    // 删掉“甲”，注号就在段首了。
    await caret(page, 1, "start");
    await page.keyboard.press("Delete");
    await page.keyboard.press(LINE_END);
    await page.keyboard.press("ArrowLeft");
    // 从右边走过来的，在后面。
    await page.waitForTimeout(50);
    expect(await caretBeforeNote(page, 1)).toBe(false);
    await page.keyboard.press("Enter");
    expect(await halves(page)).toEqual(["¹", "乙"]);
    await undo(page);
    await expect(line(page, 1)).toHaveText("1乙");
    // 段首是号码，点上去就跳走了。
    await caret(page, 1, "end");
    await page.keyboard.press(LINE_START);
    await page.keyboard.press("Enter");
    expect(await halves(page)).toEqual(["", "¹乙"]);
  });

  test("粘贴带回车的几行，注号照光标的那一边；选着字的，两头的都不动", async ({
    page,
  }) => {
    const back = async () => {
      await undo(page);
      await expect(line(page, 1)).toHaveText("甲1乙");
      expect(await drawn(page, 1)).toBe("甲¹乙");
    };
    for (const [steps, words, done] of [
      [1, "一\n\n", ["甲一", "¹乙"]],
      [2, "一\n\n", ["甲¹一", "乙"]],
      [1, "一\n二", ["甲一", "二¹乙"]],
      [2, "一\n二", ["甲¹一", "二乙"]],
      [1, "\n二", ["甲", "二¹乙"]],
      [2, "\n二", ["甲¹", "二乙"]],
    ] as const) {
      await caret(page, 1, "start");
      await right(page, steps);
      await paste(page, words);
      expect(await halves(page)).toEqual(done);
      await back();
    }
    // 选着注号右边的字按回车，注号留在前面；选着左边的，跟着后面的字走。
    await caret(page, 1, "start");
    await right(page, 2);
    await right(page, 1, true);
    await page.keyboard.press("Enter");
    expect(await halves(page)).toEqual(["甲¹", ""]);
    await back();
    await caret(page, 1, "start");
    await right(page, 1, true);
    await page.keyboard.press("Enter");
    expect(await halves(page)).toEqual(["", "¹乙"]);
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
        () => paste(page, "两\n行"),
        () => paste(page, "行\n\n"),
        () => back(undo),
        () => back(redo),
        () => page.waitForTimeout(random(600)),
      ];
      await caret(page, 1, "end");
      for (let nth = 0; nth < 120; nth += 1) await keys[random(keys.length)]!();
      // 光标可能走进了表格，那里打不了字。
      await caret(page, 0, "end");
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
  /** 从第 `from` 段末尾选到第 `to` 段开头，删掉。 */
  const cross = async (page: Page, from = 0, to = 2) => {
    await caret(page, from, "end");
    await page.evaluate(
      ([from, to]) => {
        const all = document.querySelectorAll(".ai7-editor p");
        getSelection()!.setBaseAndExtent(
          all[from]!,
          all[from]!.childNodes.length,
          all[to]!,
          0,
        );
      },
      [from, to] as const,
    );
    await page.waitForTimeout(50);
    await page.keyboard.press("Delete");
  };
  const notes = async (page: Page) => {
    await same(page);
    return page.evaluate(() =>
      window.service.kept.all
        .filter(({ part }) => part !== "body")
        .map(({ text }) => text),
    );
  };
  /** 在“甲乙”后面加两段：一段没有注的，一段带新注的。新注的注文放在最前面。 */
  const addNote = async (page: Page) => {
    await page.evaluate(() => {
      const { kept } = window.service;
      const added = (id: string, text: string) => ({
        ...kept.all[1]!,
        id: id as never,
        text,
        anchors: [],
      });
      const anchor = { at: 1, what: "note" as const, note: "new" as never };
      const first = kept.all.findIndex(({ part }) => part !== "body");
      kept.all = [
        ...kept.all.slice(0, 2),
        added("apart", "隔开的段"),
        { ...added("noted", "带新注的段"), anchors: [anchor] },
        ...kept.all.slice(2, first),
        { ...added("new", "新的注文。"), part: "footnote" as const },
        ...kept.all.slice(first),
      ];
      window.service.elsewhere([], true);
    });
    await expect(line(page, 3)).toHaveText("带2新注的段");
  };

  test("照样删掉，问一声注文留不留，不挡打字；两步都撤得回", async ({
    page,
  }) => {
    const before = await same(page);
    await cross(page);
    const kept = await same(page);
    expect(kept[0]).toBe("头一章图在这里和这里。");
    expect(kept.slice(5)).toEqual(["头一条注。", "第二条注。"]);
    await expect(notice(page)).toContainText("1 条注的号码");
    await expect(notice(page)).not.toContainText("分不清");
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

  test("先留着一条，再删紧挨在它前面的一条，留着的还在", async ({ page }) => {
    // 注文的先后：新注、头一条、第二条。
    await addNote(page);
    // 删掉头一条的号码，注文留着。
    await cross(page);
    await button(page, "留着注文").click();
    await cross(page);
    // 说清楚后面那一段不会一起删。
    await expect(notice(page)).toContainText("1 条注的号码");
    await expect(notice(page)).toContainText("后面还有 1 段没有号码");
    await expect(notice(page)).toContainText("头一条注。");
    await button(page, "注文也删掉").click();
    expect(await notes(page)).toEqual(["头一条注。", "第二条注。"]);
    await expect(page.locator(".ai7-notes p")).toHaveCount(2);
  });

  test("几条的号码一起删掉，注文一起删，不算分不清", async ({ page }) => {
    await addNote(page);
    await cross(page, 0, 4);
    await expect(notice(page)).toContainText("2 条注的号码");
    await expect(notice(page)).not.toContainText("没有号码");
    await button(page, "注文也删掉").click();
    expect(await notes(page)).toEqual(["第二条注。"]);
  });

  test("一条注有几段，后面的段分不清，不删，说清楚", async ({ page }) => {
    await caret(page, 7, "end");
    await page.keyboard.press("Enter");
    await page.keyboard.type("注的第二段");
    await cross(page);
    await expect(notice(page)).toContainText("后面还有 1 段没有号码");
    await expect(notice(page)).toContainText("注的第二段");
    await button(page, "注文也删掉").click();
    expect(await notes(page)).toEqual(["注的第二段", "第二条注。"]);
  });

  /** 整部稿件只剩头一条注，号码也删掉。 */
  const lastNote = async (page: Page) => {
    await page.evaluate(() => {
      const { kept } = window.service;
      kept.all = kept.all
        .slice(0, -1)
        .map((one, nth) => (nth === 2 ? { ...one, anchors: [] } : one));
      window.service.elsewhere([], true);
    });
    await expect(page.locator(".ai7-notes p")).toHaveText(["1头一条注。"]);
    await cross(page);
    await expect(notice(page)).toContainText("1 条注的号码");
    expect(await notes(page)).toEqual(["头一条注。"]);
  };

  /** 别处改了，又说不出改了哪几段，整本重读。 */
  const readAgain = async (page: Page) => {
    await page.evaluate(() => {
      window.service.on("manuscript.changes", () => ({
        kind: "everything" as const,
      }));
      const { id } = window.service.kept.all.at(-2)!;
      const text = { paragraph: id, start: 0, end: 0, text: "别处的" };
      window.service.elsewhere(
        [{ kind: "text", ...text, before_anchors: false }],
        true,
      );
    });
    await expect(page.locator(".ai7-editor")).toContainText("别处的");
  };

  test("最后一条注的号码删掉了，整本重读过，注文还看得见，也删得掉", async ({
    page,
  }) => {
    await lastNote(page);
    await readAgain(page);
    await expect(page.locator(".ai7-notes p")).toHaveText(["头一条注。"]);
    await button(page, "注文也删掉").click();
    await expect(notice(page)).toBeHidden();
    expect(await notes(page)).toEqual([]);
  });

  test("最后一条注的号码删掉了，留着注文，重开还在", async ({ page }) => {
    await lastNote(page);
    await button(page, "留着注文").click();
    await same(page);
    await page.reload();
    await expect(page.locator(".ai7-notes p")).toHaveText(["头一条注。"]);
    expect(await notes(page)).toEqual(["头一条注。"]);
  });

  test("注文在别处已经删了，说一声，不悄悄收起", async ({ page }) => {
    await cross(page);
    await expect(notice(page)).toContainText("1 条注的号码");
    await same(page);
    await page.evaluate(() => {
      const { id } = window.service.kept.all.at(-2)!;
      window.service.elsewhere([{ kind: "remove", paragraph: id }], true);
    });
    await expect(page.locator(".ai7-notes p")).toHaveCount(1);
    await button(page, "注文也删掉").click();
    await expect(notice(page)).toContainText("1 条注文没有删");
    expect(await notes(page)).toEqual(["第二条注。"]);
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
