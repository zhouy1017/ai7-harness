import { expect, type Page, test } from "@playwright/test";
import {
  away,
  begin,
  beginReply,
  box,
  button,
  caret,
  composing,
  disk,
  gone,
  line,
  linked,
  notice,
  open,
  order,
  rail,
  reply,
  settledAs,
  status,
  written,
} from "./support";

// 关窗口的问话摆在眼前时，字又存好了、又没写成：这句话跟着改口，不另弹一条。

const SAFE = "这台电脑上记着";
const STORING = "这台电脑上正在记，还没有记完";
const LOST = "没有记下来";
const ASKED = "窗口先没有关";

const close = (page: Page) => page.evaluate(() => window.library.askToClose());
const answers = (page: Page) =>
  page.evaluate(() => window.library.closeAnswers);

/** 从现在起提示条说过的每一句。正在记只有一小会儿，机器慢时去看已经过了，所以看说过没有。 */
async function listen(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const said: string[] = [];
    (window as unknown as { said: string[] }).said = said;
    const look = (): void => {
      const all = [...document.querySelectorAll("[role=alert]")];
      const now = all.map((one) => one.textContent).join("｜");
      if (now && now !== said.at(-1)) said.push(now);
    };
    new MutationObserver(look).observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  });
  return () =>
    page.evaluate(() => (window as unknown as { said: string[] }).said);
}

/** 服务停着，打几个字就关窗口。 */
async function stoppedTyping(page: Page, words: string): Promise<void> {
  await caret(page, 1);
  await order(page, "stop");
  await expect(status(page)).toHaveText("后台服务已停下");
  // 打完当场就关，中间不隔着来回，本机还没有来得及记完。
  await page.evaluate((words) => {
    document.execCommand("insertText", false, words);
    window.library.askToClose();
  }, words);
  await expect(notice(page)).toContainText(ASKED);
}

/** 问着关不关窗口时说过这句话没有。 */
const everAsked = (said: () => Promise<string[]>, words: string) =>
  expect
    .poll(async () =>
      (await said()).some((one) => one.includes(ASKED) && one.includes(words)),
    )
    .toBe(true);

test.beforeEach(async ({ page }) => {
  await open(page);
});

test("正文，服务停着：还在写的说正在记，写成了改口说记着", async ({ page }) => {
  const said = await listen(page);
  await disk(page, { ms: 700 });
  await stoppedTyping(page, "慢慢存的字");
  await expect(notice(page)).toContainText(SAFE);
  await expect(notice(page)).toContainText(ASKED);
  await expect(notice(page)).toHaveCount(1);
  const all = (await said()).filter((one) => one.includes(ASKED));
  expect(all[0]).toContain(STORING);
  expect(all[0]).not.toContain(SAFE);
  // 一直是关窗口的那几个按钮，按哪个都算数。
  await button(page, "先不关").click();
  await expect(notice(page)).not.toContainText(ASKED);
  expect(await answers(page)).toEqual([false]);
});

test("正文，服务停着：写不成的改口说没有记下来", async ({ page }) => {
  const said = await listen(page);
  await disk(page, { ms: 700, fail: "" });
  await stoppedTyping(page, "记不下的字");
  await everAsked(said, STORING);
  await expect(notice(page)).toContainText(LOST);
  await expect(notice(page)).toContainText(ASKED);
});

test("正文，服务停着：过了 1 秒才写成的，也改口说记着", async ({ page }) => {
  await disk(page, { held: true });
  await stoppedTyping(page, "很慢的字");
  await expect(notice(page)).toContainText(LOST);
  await disk(page, {});
  await expect(notice(page)).toContainText(SAFE, { timeout: 15_000 });
  await expect(notice(page)).toContainText(ASKED);
});

test("正文：问着的时候又接着打，没写成的不能还说记着", async ({ page }) => {
  await stoppedTyping(page, "头一句");
  await expect(notice(page)).toContainText(SAFE);
  await disk(page, { fail: "后一句" });
  await caret(page, 3);
  await page.keyboard.insertText("后一句");
  await expect(notice(page)).toContainText(LOST);
  await expect(notice(page)).toContainText("有 2 段还没保存");
  await expect(notice(page)).toContainText(ASKED);
});

test("正文：问着的时候服务停了，什么时候存进去跟着改口", async ({ page }) => {
  await caret(page, 1);
  await away(page);
  await page.keyboard.insertText("断开时的字");
  await close(page);
  await expect(notice(page)).toContainText(ASKED);
  await expect(notice(page)).toContainText("接上以后自己存进去");
  await order(page, "stop");
  await order(page, "comeBack");
  await expect(notice(page)).toContainText("重新打开本软件以后接着存");
  await expect(notice(page)).toContainText(ASKED);
});

test("正文：问着的时候都存进去了，不再说没有保存，能直接关", async ({
  page,
}) => {
  await page.evaluate(() => window.library.hold("manuscript.commit_edit"));
  await caret(page, 1);
  await page.keyboard.insertText("等着存的字");
  await close(page);
  await expect(notice(page)).toContainText("还有文字没有保存");
  await page.evaluate(() => window.library.release("manuscript.commit_edit"));
  await expect(notice(page)).toContainText("都存好了");
  await expect(notice(page)).not.toContainText("没有保存");
  await button(page, "关闭窗口").click();
  expect(await answers(page)).toEqual([false, true]);
});

test("批注：过了 1 秒才写成的，改口说记着，也给先关", async ({ page }) => {
  await disk(page, { held: true });
  await begin(page, "写到一半");
  await close(page);
  await expect(notice(page)).toContainText(LOST);
  await expect(button(page, "先关，下次接着写")).toBeHidden();
  await disk(page, {});
  await expect(notice(page)).toContainText(SAFE, { timeout: 15_000 });
  await expect(notice(page)).toContainText(ASKED);
  await button(page, "先关，下次接着写").click();
  expect(await answers(page)).toEqual([false, true]);
});

test("批注：问着的时候又接着写，没写成的不能还说记着，也不给先关", async ({
  page,
}) => {
  await begin(page, "头一遍");
  await close(page);
  await expect(notice(page)).toContainText(SAFE);
  const said = await listen(page);
  await disk(page, { ms: 700, fail: "接着写的" });
  await box(page).fill("头一遍，接着写的");
  await everAsked(said, STORING);
  await expect(notice(page)).toContainText(LOST);
  // 按钮的字也在这条提示里。
  for (const one of await said()) {
    if (/正在记|没有记下来/.test(one)) expect(one).not.toContain("先关，");
  }
  await expect(notice(page)).toContainText("头一遍，接着写的");
  await expect(notice(page)).toContainText(ASKED);
});

test("批注，服务停着：和没保存的字一起问，写成了一起改口", async ({ page }) => {
  await disk(page, { held: true });
  await begin(page, "写到一半");
  await stoppedTyping(page, "没存的字");
  await expect(notice(page)).toContainText("写到一半");
  await expect(notice(page)).toContainText(LOST);
  await disk(page, {});
  await expect(notice(page)).toContainText("另存后关闭的，下次打开还在", {
    timeout: 15_000,
  });
  await expect(notice(page)).not.toContainText(LOST, { timeout: 15_000 });
  await expect(notice(page)).toContainText("重新打开本软件以后接着存");
  await expect(notice(page)).toContainText(ASKED);
});

test.describe("问着的时候又写了批注，马上点“另存后关闭”", () => {
  test.beforeEach(async ({ page }) => {
    await stoppedTyping(page, "没存的字");
    await expect(notice(page)).toContainText(SAFE);
  });

  test("本机写得慢：等它记下来才关，下次还在", async ({ page }) => {
    await disk(page, { ms: 400 });
    await begin(page, "后写的批注");
    const next = await gone(page, () => button(page, "另存后关闭").click());
    await expect(box(next)).toHaveValue("后写的批注");
  });

  test("本机写不成：文字存成了文件，窗口不关，说清楚为什么", async ({
    page,
  }) => {
    await disk(page, { ms: 300, fail: "后写的批注" });
    await begin(page, "后写的批注");
    await button(page, "另存后关闭").click();
    await expect(notice(page)).toContainText("文字已经另存成文件了");
    await expect(notice(page)).toContainText(LOST);
    await expect(notice(page)).toContainText(ASKED);
    expect(await answers(page)).toEqual([false]);
    // 写得进去了，再点就关，不用把同样的文字再存一遍。
    await disk(page, {});
    await box(page).fill("后写的批注，又补了几个字");
    await expect(notice(page)).not.toContainText(LOST);
    const next = await gone(page, () => button(page, "另存后关闭").click());
    await expect(box(next)).toHaveValue("后写的批注，又补了几个字");
  });

  test("另存的时候又打了字，本机写不成：那几个字不在文件里，不关", async ({
    page,
  }) => {
    await disk(page, { fail: "" });
    await page.evaluate(() => {
      const { library } = window;
      const real = library.saveCopy.bind(library);
      library.saveCopy = async (name, text) => {
        const saved = await real(name, text);
        document.querySelector<HTMLElement>(".ai7-editor")!.focus();
        document.execCommand("insertText", false, "后打的字");
        return saved;
      };
    });
    await button(page, "另存后关闭").click();
    await expect(line(page, 1)).toContainText("后打的字");
    await expect(notice(page)).toContainText(LOST);
    await expect(notice(page)).toContainText("还有文字没有保存");
    expect(await answers(page)).toEqual([false]);
  });
});

test("另存的时候又打了字，本机记下了：答应关的当刻没了，再开还在", async ({
  page,
}) => {
  await stoppedTyping(page, "没存的字");
  await expect(notice(page)).toContainText(SAFE);
  await page.evaluate(() => {
    const { library } = window;
    const real = library.saveCopy.bind(library);
    library.saveCopy = async (name, text) => {
      const saved = await real(name, text);
      document.querySelector<HTMLElement>(".ai7-editor")!.focus();
      document.execCommand("insertText", false, "后打的字");
      return saved;
    };
  });
  const next = await gone(page, () => button(page, "另存后关闭").click());
  await expect(line(next, 1)).toContainText("没存的字");
  await expect(line(next, 1)).toContainText("后打的字");
  await expect(status(next)).toHaveText("已保存");
});

test.describe("等着的时候改了主意，点“先不关”：只答一次不关，窗口接着用", () => {
  /** 等的都有了结果以后，还是只答过一次不关，也没有再弹出来问。 */
  const stays = async (page: Page) => {
    await page.waitForTimeout(500);
    expect(await answers(page)).toEqual([false]);
    await expect(notice(page)).not.toContainText(ASKED);
  };

  test("另存后关闭，正等批注记下来", async ({ page }) => {
    await stoppedTyping(page, "没存的字");
    await expect(notice(page)).toContainText(SAFE);
    await disk(page, { held: true });
    await begin(page, "后写的批注");
    await button(page, "另存后关闭").click();
    await expect
      .poll(() => page.evaluate(() => window.library.saved.length))
      .toBe(1);
    await button(page, "先不关").click();
    await disk(page, {});
    await settledAs(page, "stored");
    await stays(page);
    // 接着写、再关，照平常的来。
    await box(page).fill("后写的批注，接着写");
    await written(page, "接着写");
    await close(page);
    await expect(notice(page)).toContainText(ASKED);
  });

  test("另存后关闭，存文件的那一步还没有完", async ({ page }) => {
    await stoppedTyping(page, "没存的字");
    await page.evaluate(() => {
      const { library } = window;
      const real = library.saveCopy.bind(library);
      library.saveCopy = async (name, text) => {
        await new Promise<void>((go) => (window.go = go));
        return real(name, text);
      };
    });
    await button(page, "另存后关闭").click();
    await expect.poll(() => page.evaluate(() => !!window.go)).toBe(true);
    await button(page, "先不关").click();
    await page.evaluate(() => window.go!());
    await stays(page);
  });

  test("又点了一次关闭，正等着存", async ({ page }) => {
    await page.evaluate(() => window.library.hold("manuscript.commit_edit"));
    await caret(page, 1);
    await page.keyboard.insertText("等着存的字");
    await close(page);
    await expect(notice(page)).toContainText(ASKED);
    await close(page);
    await button(page, "先不关").click();
    await page.evaluate(() => window.library.release("manuscript.commit_edit"));
    await expect(status(page)).toHaveText("已保存");
    // 又点的那一次也要有个答复，答的也是不关。
    await expect.poll(() => answers(page)).toEqual([false, false]);
    await page.waitForTimeout(500);
    expect(await answers(page)).toEqual([false, false]);
    await expect(notice(page)).toBeHidden();
  });
});

test("问着的时候服务接上了：问话还在，存好了改口，能直接关", async ({
  page,
}) => {
  await caret(page, 1);
  await away(page);
  await page.keyboard.insertText("断开时的字");
  await close(page);
  await expect(notice(page)).toContainText(ASKED);
  await order(page, "comeBack");
  await linked(page);
  await expect(notice(page)).toContainText("都存好了");
  await button(page, "关闭窗口").click();
  expect(await answers(page)).toEqual([false, true]);
});

test.describe("另存时、另存后又改了稿件，书顶不能还说已另存", () => {
  const COPIED = "已另存成文件";
  const paste = (page: Page, words: string) =>
    page.evaluate((words) => {
      const data = new DataTransfer();
      data.setData("text/plain", words);
      document.querySelector(".ai7-editor")!.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        }),
      );
    }, words);

  for (const [what, act] of Object.entries({
    打字: (page: Page) => page.keyboard.insertText("后来的"),
    粘贴: (page: Page) => paste(page, "后来的"),
    分段: (page: Page) => page.keyboard.press("Enter"),
  })) {
    test(`另存好以后又${what}`, async ({ page }) => {
      await stoppedTyping(page, "没存的字");
      await button(page, "把文字另存成文件").click();
      await expect(status(page)).toHaveText(COPIED);
      await disk(page, { fail: "" });
      await caret(page, 1);
      await act(page);
      await expect(status(page)).toHaveText("另存以后又改过，后改的不在文件里");
      await button(page, "把文字另存成文件").click();
      await expect(status(page)).toHaveText(COPIED);
    });
  }

  test("正另存着又打了字", async ({ page }) => {
    await stoppedTyping(page, "没存的字");
    await disk(page, { fail: "" });
    await page.evaluate(() => {
      const { library } = window;
      const real = library.saveCopy.bind(library);
      library.saveCopy = async (name, text) => {
        document.querySelector<HTMLElement>(".ai7-editor")!.focus();
        document.execCommand("insertText", false, "后打的字");
        return real(name, text);
      };
    });
    await button(page, "把文字另存成文件").click();
    await expect(status(page)).toHaveText("另存以后又改过，后改的不在文件里");
  });

  test("服务连着、存不进去：又改了就说还没存好", async ({ page }) => {
    await page.evaluate(() => window.library.hold("manuscript.commit_edit"));
    await caret(page, 1);
    await page.keyboard.insertText("等着存的字");
    await close(page);
    await button(page, "把文字另存成文件").click();
    await expect(status(page)).toHaveText(COPIED);
    await caret(page, 1);
    await paste(page, "后来的");
    await expect(status(page)).toHaveText("正在保存…");
  });
});

test("没有记下来的字另存过了：说文件里有，不再叫人另存；又打了字就照旧说", async ({
  page,
}) => {
  await disk(page, { fail: "" });
  await stoppedTyping(page, "记不下的字");
  await expect(notice(page)).toContainText("请现在就另存");
  await button(page, "把文字另存成文件").click();
  await expect(notice(page)).toContainText("另存的文件里有");
  await expect(notice(page)).not.toContainText("请现在就另存");
  await caret(page, 1);
  await page.keyboard.insertText("又打的");
  await expect(notice(page)).toContainText("请现在就另存");
});

test.describe("正文和批注一样记着、一样没写成，不停手地打字也要改口", () => {
  /** 一口气打这么久，中间停得都比改口等的短。返回打的时候说过的。 */
  const typing = async (page: Page): Promise<string[]> => {
    const said = await listen(page);
    await page.keyboard.type("不停手地一直打下去", { delay: 120 });
    return said();
  };

  test("批注没写成，接着打正文：不能还说正文记着", async ({ page }) => {
    await disk(page, { fail: "记不下的批注" });
    await begin(page, "记不下的批注");
    await stoppedTyping(page, "记下的字");
    await expect(notice(page)).toContainText(LOST);
    await expect(notice(page)).toContainText(SAFE);
    await disk(page, { ms: 700, fail: "记不下的批注" });
    await caret(page, 1);
    const said = await typing(page);
    const now = said.filter((one) => one.includes(STORING));
    expect(now).not.toHaveLength(0);
    for (const one of now) expect(one).not.toContain(SAFE);
  });

  test("正文没写成，接着写批注：不能还说批注记着", async ({ page }) => {
    await begin(page, "记下的批注");
    await disk(page, { fail: "记不下的字" });
    await stoppedTyping(page, "记不下的字");
    await expect(notice(page)).toContainText(LOST);
    await expect(notice(page)).toContainText("下次打开还在");
    await disk(page, { ms: 700, fail: "记不下的字" });
    await box(page).click();
    const said = await typing(page);
    const now = said.filter((one) => one.includes(STORING));
    expect(now).not.toHaveLength(0);
    for (const one of now) expect(one).not.toContain("下次打开还在");
  });

  test("正文存进去了，还在写批注：不能一直说正文没有保存", async ({ page }) => {
    await disk(page, { fail: "写着的批注" });
    await begin(page, "写着的批注");
    await page.evaluate(() => window.library.hold("manuscript.commit_edit"));
    await caret(page, 1);
    await page.keyboard.insertText("等着存的字");
    await close(page);
    await expect(notice(page)).toContainText("还有文字没有保存");
    await box(page).click();
    await page.evaluate(() => window.library.release("manuscript.commit_edit"));
    await page.keyboard.type("不停手地一直打下去", { delay: 200 });
    expect(await notice(page).textContent()).not.toContain("没有保存");
  });
});

test("收起来的问话，后来写成了不再弹出来", async ({ page }) => {
  await disk(page, { held: true });
  await begin(page, "写到一半");
  await close(page);
  await expect(notice(page)).toContainText(LOST);
  await button(page, "回去接着写").click();
  await expect(notice(page)).toBeHidden();
  await disk(page, {});
  await settledAs(page, "stored");
  // 改口最多拖 1 秒。
  await page.waitForTimeout(1200);
  await expect(notice(page)).toBeHidden();
});

test("断着的提示头一次出来，还在写的不先说记着", async ({ page }) => {
  await caret(page, 1);
  await disk(page, { ms: 700 });
  const said = await listen(page);
  // 断开 1.5 秒后提示条才出来。就在它要出来的那一刻打字，机器再慢也赶得上。
  await page.evaluate(() => {
    const real = window.setTimeout.bind(window);
    window.setTimeout = ((act: () => void, ms?: number) =>
      real(() => {
        if (ms === 1500) document.execCommand("insertText", false, "正打的字");
        act();
      }, ms)) as typeof window.setTimeout;
  });
  await away(page);
  await expect(notice(page)).toContainText(SAFE);
  const [first] = await said();
  expect(first).toContain("正打的字");
  expect(first).toContain(STORING);
  expect(first).not.toContain(SAFE);
});

test.describe("等编辑选留哪一份的那几份，写进本机很慢", () => {
  test.beforeEach(async ({ page }) => {
    await caret(page, 1);
    await away(page);
    await page.keyboard.type("我的");
    await page.evaluate(() =>
      window.library.restored(0, { 1: "恢复回来的一段。" }),
    );
    await settledAs(page, "stored");
    await disk(page, { held: true });
    await order(page, "comeBack");
    await linked(page);
    await expect(button(page, "用我的草稿")).toBeVisible();
  });

  test("正问着关不关的，写成了改口", async ({ page }) => {
    await close(page);
    await expect(notice(page)).toContainText(LOST);
    await disk(page, {});
    await expect(notice(page)).toContainText("有 1 处要你选", {
      timeout: 15_000,
    });
    await expect(notice(page)).toContainText(SAFE);
    await expect(notice(page)).not.toContainText(LOST);
    // 先说还有几处要选。只是本机写成了，不能说都存好了。
    await expect(notice(page)).toContainText(
      /^《甲书》还有 1 处要你选留哪一份，这台电脑上记着，下次打开接着选。/,
    );
    await expect(notice(page)).not.toContainText("存好了");
    await button(page, "先不关").click();
    await expect(button(page, "用我的草稿")).toBeVisible();
  });

  test("写成以后再关，直接就关", async ({ page }) => {
    await settledAs(page, "lost");
    await disk(page, {});
    await settledAs(page, "stored");
    await close(page);
    await expect.poll(() => answers(page)).toEqual([true]);
  });
});

test.describe("问着的时候没存的没有了：存成了才说都存好了，不要了的不说", () => {
  const DONE = "现在都存好了";
  const NONE = "现在没有要存的了";
  const hold = (page: Page, op: string) =>
    page.evaluate((op) => window.library.hold(op as never), op);
  const release = (page: Page, op: string) =>
    page.evaluate((op) => window.library.release(op as never), op);
  const asking = async (page: Page, words: string) => {
    await close(page);
    await expect(notice(page)).toContainText(ASKED, { timeout: 8000 });
    await expect(notice(page)).toContainText(words);
  };
  /** 问话改口说了 `words`，没有说 `not`，这时点“关闭窗口”就关。 */
  const ends = async (page: Page, words: string, not: string) => {
    await expect(notice(page)).toContainText(words, { timeout: 8000 });
    await expect(notice(page)).not.toContainText(not);
    await button(page, "关闭窗口").click();
    await expect.poll(() => answers(page)).toEqual([false, true]);
  };
  /** 第 1 段打了字，服务还没有收下。 */
  const typing = async (page: Page) => {
    await hold(page, "manuscript.commit_edit");
    await caret(page, 1);
    await page.keyboard.insertText("等着存的字");
  };

  test("新批注，点“取消”", async ({ page }) => {
    await begin(page, "写到一半");
    await asking(page, "写到一半");
    await button(page, "取消").click();
    await ends(page, NONE, DONE);
  });

  test("新批注，字都删掉", async ({ page }) => {
    await begin(page, "写到一半");
    await asking(page, "写到一半");
    await box(page).fill("");
    await ends(page, NONE, DONE);
  });

  test("回复，点“取消”", async ({ page }) => {
    await beginReply(page, "回到一半");
    await asking(page, "回到一半");
    await button(page, "取消").click();
    await ends(page, NONE, DONE);
  });

  test("回复，字都删掉", async ({ page }) => {
    await beginReply(page, "回到一半");
    await asking(page, "回到一半");
    await reply(page).fill("");
    await ends(page, NONE, DONE);
  });

  test("新批注，记下了：说都存好了", async ({ page }) => {
    await begin(page, "写到一半");
    await asking(page, "写到一半");
    await button(page, "记下").click();
    await ends(page, DONE, NONE);
  });

  test("回复，记下了：说都存好了", async ({ page }) => {
    await beginReply(page, "回到一半");
    await asking(page, "回到一半");
    await reply(page).press("Enter");
    await ends(page, DONE, NONE);
  });

  test("改过再整组接受，写成了：说都存好了", async ({ page }) => {
    await page.evaluate(() => {
      const { library } = window;
      library.suggest(0, 1, "改成这样");
      library.suggest(0, 100, "远处的");
      const [marks] = Object.values(library.kept.marks);
      for (const one of marks!) {
        one.bundle = { id: "一组" as never, place: null, size: 2, written: 0 };
      }
      library.change("marks", library.books[0]!.summary.id);
    });
    await rail(page);
    await button(page, "改一改再接受").first().click();
    const written = page.getByRole("textbox", { name: "改后的文字" });
    await written.fill("我改过的");
    await written.press("Enter");
    await asking(page, "我改过的");
    await button(page, "接受整组 2 条").click();
    await ends(page, DONE, NONE);
  });

  for (const first of ["批注先不要，正文后存好", "正文先存好，批注后不要"]) {
    test(`两样都有，${first}`, async ({ page }) => {
      await begin(page, "写到一半");
      await typing(page);
      await asking(page, "还有文字没有保存");
      const save = () => release(page, "manuscript.commit_edit");
      const drop = () => button(page, "取消").click();
      if (first.startsWith("批注")) {
        await drop();
        await expect(notice(page)).not.toContainText("写到一半");
        await save();
      } else {
        await save();
        await expect(notice(page)).not.toContainText("还有文字没有保存");
        await drop();
      }
      await ends(page, NONE, DONE);
    });
  }

  test("只是点开批注框又收起来，没有写字：正文存好了照样说都存好了", async ({
    page,
  }) => {
    await typing(page);
    await asking(page, "还有文字没有保存");
    await rail(page);
    await button(page, "加批注").click();
    await button(page, "取消").click();
    await release(page, "manuscript.commit_edit");
    await ends(page, DONE, NONE);
  });

  test("正文：问着的时候又打的也存好了：说都存好了", async ({ page }) => {
    await typing(page);
    await asking(page, "有 1 段还没保存");
    await caret(page, 5);
    await page.keyboard.insertText("又打的字");
    await expect(notice(page)).toContainText("有 2 段还没保存");
    await expect
      .poll(() => page.evaluate(() => window.app.current!.editor!.hasPending))
      .toBe(false);
    await release(page, "manuscript.commit_edit");
    await ends(page, DONE, NONE);
  });

  test("正文：又打了几个字，没交出去就删掉了", async ({ page }) => {
    await typing(page);
    await asking(page, "有 1 段还没保存");
    await caret(page, 5);
    await page.evaluate(async () => {
      const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
      document.execCommand("insertText", false, "不");
      await wait(50);
      document.execCommand("delete");
    });
    await expect(line(page, 5)).toHaveText(/^甲书第5段/);
    await expect
      .poll(() => page.evaluate(() => window.app.current!.editor!.hasPending))
      .toBe(false);
    await release(page, "manuscript.commit_edit");
    await ends(page, NONE, DONE);
  });

  test("正文：组着的拼音不要了", async ({ page }) => {
    await typing(page);
    await asking(page, "有 1 段还没保存");
    await caret(page, 5);
    const input = await composing(page);
    await input.write("bu yao");
    await expect(notice(page)).toContainText("有 2 段还没保存");
    await input.write("");
    await expect(line(page, 5)).toHaveText(/^甲书第5段/);
    await expect
      .poll(() => page.evaluate(() => window.app.current!.editor!.hasPending))
      .toBe(false);
    await release(page, "manuscript.commit_edit");
    await ends(page, NONE, DONE);
  });

  test("正文：正丢着草稿就点关闭", async ({ page }) => {
    await page.evaluate(() =>
      window.library.elsewhere(0, 3, "别处整个换掉了。"),
    );
    await caret(page, 3);
    await page.keyboard.type("我写的");
    await expect(status(page)).toHaveText("没有存进去，草稿还在");
    await hold(page, "manuscript.paragraphs");
    await button(page, "丢掉草稿，用已保存的").click();
    await asking(page, "我写的");
    await release(page, "manuscript.paragraphs");
    await ends(page, NONE, DONE);
    await expect(line(page, 3)).toHaveText("别处整个换掉了。");
  });

  test("撤销：轮到它时没有可以撤销的", async ({ page }) => {
    await page.evaluate(() =>
      window.library.on("manuscript.history", () => ({
        undo: null,
        redo: null,
      })),
    );
    await hold(page, "manuscript.history");
    await caret(page, 5);
    await button(page, "撤销").click();
    await asking(page, "“撤销”那一步还没有做完");
    await release(page, "manuscript.history");
    await ends(page, NONE, DONE);
  });

  test("撤销：排着队换了库，不做了：还说它没有做完，不说存好了", async ({
    page,
  }) => {
    await caret(page, 5);
    await away(page);
    await button(page, "撤销").click();
    await asking(page, "“撤销”那一步还没有做完");
    const said = await listen(page);
    await page.evaluate(() =>
      window.library.restored(0, { 3: "恢复回来的一段。" }),
    );
    await order(page, "comeBack");
    await expect(line(page, 3)).toHaveText("恢复回来的一段。");
    await expect(status(page)).toHaveText("已保存");
    await page.waitForTimeout(500);
    await expect(notice(page)).toContainText("“撤销”那一步还没有做完");
    expect((await said()).join()).not.toContain(DONE);
    // 先不关，就告诉他那一步没有做。
    await button(page, "先不关").click();
    await expect(notice(page)).toContainText("刚才点的那一步没有做");
    expect(await answers(page)).toEqual([false]);
  });

  test("再找上次没存的字：没轮到就换了库，没有去找：不说存好了", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const real = IDBFactory.prototype.open;
      IDBFactory.prototype.open = () => {
        throw new Error("这时读不出来");
      };
      Object.assign(window, {
        readable: () => (IDBFactory.prototype.open = real) && undefined,
      });
    });
    await page.reload();
    await expect(button(page, "再试一次")).toBeVisible();
    await page.evaluate(() =>
      (window as unknown as { readable: () => void }).readable(),
    );
    await away(page);
    await button(page, "再试一次").click();
    await asking(page, "“找上次没存的字”那一步还没有做完");
    await page.evaluate(() =>
      window.library.restored(0, { 3: "恢复回来的一段。" }),
    );
    await order(page, "comeBack");
    await expect(line(page, 3)).toHaveText("恢复回来的一段。");
    await page.waitForTimeout(500);
    await expect(notice(page)).toContainText(
      "“找上次没存的字”那一步还没有做完",
    );
    await expect(notice(page)).not.toContainText(DONE);
  });

  test("书放掉了，写到一半的批注跟着不要了", async ({ page }) => {
    await begin(page, "写到一半");
    await asking(page, "写到一半");
    await page.evaluate(() =>
      window.app.discard(window.app.current!.book.value.id),
    );
    await ends(page, NONE, DONE);
  });
});
