// 简报、规则、审阅标准里没存的字：离开、断开、放弃、换过服务进程、恢复过备份以后，不丢、不写错、不替编辑交。

import { expect, type Page, test } from "@playwright/test";
import {
  asksAbout,
  close,
  count,
  lookFirst,
  notice,
  settle,
} from "../library/open";
import { button, hold, open, region, release, sent } from "./open";

const genre = (page: Page) =>
  page.getByLabel("作品体裁").filter({ visible: true });
const stage = (page: Page) =>
  page.getByLabel("当前阶段").filter({ visible: true });
const rules = (page: Page) => region(page, "本书规则");
const saveBrief = (page: Page) => button(page, "保存简报").click();
const check = async (page: Page) => {
  await lookFirst(page);
  await button(page, "查一下结果").first().click();
};
const kept = (page: Page) =>
  page.evaluate(() => structuredClone(window.kept()));
const briefNow = async (page: Page) => (await kept(page)).now.brief;

/** 点关闭，不问，直接关。 */
async function closes(page: Page): Promise<void> {
  await close(page);
  await expect
    .poll(() => page.evaluate(() => window.fake.closeAnswers.at(-1)))
    .toBe(true);
}

/** 写下了（`landed`）或者没写，回话没送到，服务没了、又起一个新的。`swap` 是这时换上恢复回来的库。 */
async function cutOff(
  page: Page,
  name: Parameters<typeof hold>[1],
  start: () => Promise<void>,
  { landed, swap }: { landed: boolean; swap?: () => void },
): Promise<void> {
  await hold(page, name, landed);
  const before = await count(page, name);
  await start();
  await expect.poll(() => count(page, name)).toBe(before + 1);
  if (swap) await page.evaluate(swap);
  const epoch = await page.evaluate(() => {
    window.fake.disconnect();
    return window.fake.epoch;
  });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const link = window.app.link.value;
        return link.state === "ready" ? link.epoch : undefined;
      }),
    )
    .not.toBe(epoch);
  await release(page, name);
}

/** 别处改了。版本加一，`tell` 是通知也送到了。 */
const elsewhere = async (page: Page, change: () => void, tell = false) => {
  await page.evaluate(change);
  await page.evaluate(
    (tell) => void window.fake.change("rules", "first", tell),
    tell,
  );
};

/** 加好一条“对白不加引号”，再打开来改。 */
async function withRule(page: Page): Promise<void> {
  await open(page, "nothing_written");
  await button(page, "加一条规则").click();
  await rules(page).getByLabel("怎样写").fill("对白不加引号");
  await button(page, "保存规则").click();
  await expect(rules(page).getByRole("form")).toHaveCount(0);
  await expect(rules(page).getByRole("listitem")).toHaveCount(1);
}
const change = (page: Page) =>
  rules(page).getByRole("button", { name: "改", exact: true }).click();

test("简报、规则、要容许的写法没存：关窗口要问，去别的页回来还在，说了不要就不问", async ({
  page,
}) => {
  await open(page, "standard_by_editor");
  await closes(page);
  await stage(page).fill("三审");
  await asksAbout(page, "《桂花巷》的本书简报还没有存好");
  await button(page, "先不关").click();
  await button(page, "加一条规则").click();
  await rules(page).getByLabel("怎样写").fill("对白不加引号");
  await asksAbout(page, "《桂花巷》要加的那条规则");
  await button(page, "先不关").click();
  const word = page.getByLabel("再容许一种写法").first();
  await word.fill("方言词");
  await asksAbout(page, "要容许的写法“方言词”");
  await button(page, "先不关").click();

  await button(page, "书库").click();
  await page.evaluate(() => window.app.go({ page: "knowledge" }));
  await expect(stage(page)).toHaveValue("三审");
  await expect(rules(page).getByLabel("怎样写")).toHaveValue("对白不加引号");
  await expect(word).toHaveValue("方言词");

  await button(page, "不改了").click();
  await button(page, "取消").click();
  await word.fill("");
  await closes(page);
});

for (const landed of [true, false]) {
  test(`简报交出去断开，${landed ? "其实写下了" : "没有写下"}：查一下结果只看不写`, async ({
    page,
  }) => {
    await open(page, "nothing_written");
    await genre(page).fill("散文集");
    await cutOff(page, "brief.save", () => saveBrief(page), { landed });
    await expect(genre(page)).toHaveValue("散文集");
    await check(page);
    if (landed) await expect(page.getByText("简报存好了。")).toBeVisible();
    else await expect(page.getByText("刚才那次没有存上")).toBeVisible();
    await expect(notice(page)).toBeHidden();
    await settle(page);
    expect(await count(page, "brief.save")).toBe(1);
    await expect(genre(page)).toHaveValue("散文集");
    if (landed) return closes(page);
    await asksAbout(page, "本书简报还没有存好");
    await button(page, "先不关").click();
    await saveBrief(page);
    await expect(page.getByText("简报存好了。")).toBeVisible();
    expect(await briefNow(page)).toMatchObject({ genre: "散文集" });
  });

  test(`改一条规则断开，${landed ? "其实写下了" : "没有写下"}：查一下结果只看不写`, async ({
    page,
  }) => {
    await withRule(page);
    await change(page);
    await rules(page).getByLabel("主题").fill("对白");
    await cutOff(page, "rules.save", () => button(page, "保存规则").click(), {
      landed,
    });
    await check(page);
    if (landed) await expect(rules(page).getByRole("form")).toHaveCount(0);
    else await expect(rules(page)).toContainText("刚才那次没有存上");
    await settle(page);
    expect(await count(page, "rules.save")).toBe(2);
    if (landed) return closes(page);
    await button(page, "保存规则").click();
    await expect(rules(page).getByRole("listitem")).toContainText("主题：对白");
  });

  test(`删一条规则断开，${landed ? "其实删了" : "没有删"}：查一下结果只看不删`, async ({
    page,
  }) => {
    await withRule(page);
    await rules(page).getByRole("button", { name: "删除" }).click();
    await cutOff(page, "rules.remove", () => button(page, "确认删除").click(), {
      landed,
    });
    await expect(notice(page)).toContainText("删掉了没有");
    await check(page);
    if (landed) await expect(rules(page)).toContainText("还没有规则");
    else await expect(notice(page)).toContainText("没有删掉");
    await settle(page);
    expect(await count(page, "rules.remove")).toBe(1);
  });
}

test("简报：没等到回话就点“不改了”，不要的写不进去，提示也收走", async ({
  page,
}) => {
  await open(page, "nothing_written");
  await genre(page).fill("散文集");
  await cutOff(page, "brief.save", () => saveBrief(page), { landed: false });
  await expect(button(page, "查一下结果")).toBeVisible();
  await button(page, "不改了").click();
  await expect(button(page, "查一下结果")).toHaveCount(0);
  await settle(page);
  expect(await count(page, "brief.save")).toBe(1);
  expect((await briefNow(page)).genre ?? null).toBeNull();
  await closes(page);
});

test("简报：放弃以后再填，早先那次的回话晚到，不碰后填的，也不替它交", async ({
  page,
}) => {
  await open(page, "nothing_written");
  await hold(page, "brief.save");
  await genre(page).fill("散文集");
  await saveBrief(page);
  await expect.poll(() => count(page, "brief.save")).toBe(1);
  await button(page, "不改了").click();
  await genre(page).fill("小说");
  // 早先那次说版本旧了：要是还认它，会重读再交，把“小说”交出去。
  await elsewhere(page, () => {
    window.kept().now.brief.stage = "付印前";
  });
  await release(page, "brief.save");
  await settle(page);
  expect(await count(page, "brief.save")).toBe(1);
  await expect(genre(page)).toHaveValue("小说");
  await asksAbout(page, "本书简报还没有存好");
});

test("简报：存成到重读之间摆着刚存的，不闪回旧字；重读不成也是", async ({
  page,
}) => {
  await open(page, "nothing_written");
  await genre(page).fill("散文集");
  await hold(page, "brief.read");
  await saveBrief(page);
  await expect(page.getByText("简报存好了。")).toBeVisible();
  await expect(genre(page)).toHaveValue("散文集");
  // 这时接着写，拿刚存的当底。
  await stage(page).fill("三审");
  await release(page, "brief.read");
  await saveBrief(page);
  await expect(page.getByText("简报存好了。")).toBeVisible();
  expect(await briefNow(page)).toMatchObject({
    genre: "散文集",
    stage: "三审",
  });
});

test("简报：没动过的栏在别处改了，不拿旧的盖回去", async ({ page }) => {
  await open(page, "nothing_written");
  await stage(page).fill("三审");
  await elsewhere(page, () => {
    window.kept().now.brief.genre = "小说";
  });
  await saveBrief(page);
  await expect(page.getByText("这几栏在别处变过：作品体裁")).toBeVisible();
  await expect(genre(page)).toHaveValue("小说");
  await expect(stage(page)).toHaveValue("三审");
  expect((await briefNow(page)).stage ?? null).toBeNull();
  await saveBrief(page);
  await expect(page.getByText("简报存好了。")).toBeVisible();
  expect(await briefNow(page)).toMatchObject({ genre: "小说", stage: "三审" });
});

test("简报：别的东西动了版本、这几栏没变，一次就存上", async ({ page }) => {
  await open(page, "nothing_written");
  await stage(page).fill("三审");
  await elsewhere(page, () => {});
  await saveBrief(page);
  await expect(page.getByText("简报存好了。")).toBeVisible();
  await expect(notice(page)).toBeHidden();
  expect(await briefNow(page)).toMatchObject({ stage: "三审" });
});

for (const first of ["先查结果", "直接再点"]) {
  test(`简报没写下就断开，改回原来的，${first}：不写成早先的，关得掉`, async ({
    page,
  }) => {
    await open(page, "nothing_written");
    await genre(page).fill("散文集");
    await cutOff(page, "brief.save", () => saveBrief(page), { landed: false });
    await genre(page).fill("");
    if (first === "先查结果") {
      await check(page);
      await expect(page.getByText("刚才那次没有存上")).toBeVisible();
    } else await saveBrief(page);
    await expect(button(page, "不改了")).toHaveCount(0);
    await expect(notice(page)).toBeHidden();
    await settle(page);
    expect(await count(page, "brief.save")).toBe(1);
    expect((await briefNow(page)).genre ?? null).toBeNull();
    await closes(page);
  });
}

test("简报写下了没回话，改回原来的：算没存，存得回去", async ({ page }) => {
  await open(page, "nothing_written");
  await genre(page).fill("散文集");
  await cutOff(page, "brief.save", () => saveBrief(page), { landed: true });
  await genre(page).fill("");
  await asksAbout(page, "本书简报还没有存好");
  await button(page, "先不关").click();
  await saveBrief(page);
  await expect
    .poll(async () => (await briefNow(page)).genre ?? null)
    .toBeNull();
  await expect(genre(page)).toHaveValue("");
  // 那边写下了，回话还在路上的时候页面照规矩先问：等它自己说存好了再关。
  await expect(page.getByText("简报存好了。")).toBeVisible();
  await closes(page);
});

test("恢复过备份、版本号碰巧一样：简报不照旧的一版盖掉恢复回来的", async ({
  page,
}) => {
  await open(page, "nothing_written");
  await stage(page).fill("三审");
  await page.evaluate(() => {
    window.kept().now.brief.genre = "恢复回来的体裁";
    window.fake.disconnect();
  });
  await expect
    .poll(() => page.evaluate(() => window.fake.epoch))
    .toBe("epoch-2");
  await expect(button(page, "保存简报")).toBeEnabled();
  await saveBrief(page);
  await expect(page.getByText("这几栏在别处变过：作品体裁")).toBeVisible();
  await expect(genre(page)).toHaveValue("恢复回来的体裁");
  expect(await count(page, "brief.save")).toBe(0);
});

test("恢复过备份、版本号碰巧一样：停用一条规则，不把恢复回来的写法盖掉", async ({
  page,
}) => {
  await withRule(page);
  // 页面还没重读到新的，就点了停用。
  await hold(page, "rules.book");
  await page.evaluate(() => {
    const now = window.kept();
    now.rules = now.rules.map((one) => ({ ...one, text: "恢复回来的写法" }));
    window.fake.disconnect();
  });
  const off = rules(page).getByRole("button", { name: "停用" });
  await expect
    .poll(() => page.evaluate(() => window.fake.epoch))
    .toBe("epoch-2");
  await expect(off).toBeEnabled();
  await off.click();
  await release(page, "rules.book");
  await expect(notice(page)).toContainText("在别处改过");
  await settle(page);
  expect((await kept(page)).rules).toMatchObject([
    { text: "恢复回来的写法", enabled: true },
  ]);
});

test("恢复过备份：查简报的结果，只说没存上，不拿填的盖恢复回来的", async ({
  page,
}) => {
  await open(page, "nothing_written");
  await genre(page).fill("散文集");
  await cutOff(page, "brief.save", () => saveBrief(page), {
    landed: false,
    swap: () => {
      window.kept().now.brief.genre = "恢复回来的体裁";
    },
  });
  await check(page);
  await expect(
    page.getByText("作品体裁（现在是“恢复回来的体裁”）"),
  ).toBeVisible();
  await expect(genre(page)).toHaveValue("散文集");
  await settle(page);
  expect(await briefNow(page)).toMatchObject({ genre: "恢复回来的体裁" });
  expect(await count(page, "brief.save")).toBe(1);
});

test("简报：查结果时读不成，提示留着能再查", async ({ page }) => {
  await open(page, "nothing_written");
  await genre(page).fill("散文集");
  await cutOff(page, "brief.save", () => saveBrief(page), { landed: true });
  await page.evaluate(() => {
    const { now } = window.kept();
    let failed = false;
    window.fake.on("brief.read", () => {
      if (failed) return now;
      failed = true;
      throw window.failure({
        code: "STORAGE_FAILED",
        reason: { kind: "unreadable" },
      });
    });
  });
  await check(page);
  await settle(page);
  await expect(button(page, "查一下结果")).toBeVisible();
  await check(page);
  await expect(page.getByText("简报存好了。")).toBeVisible();
  expect(await count(page, "brief.save")).toBe(1);
});

test("简报连着两次没回话，后来存成了：早先那条提示跟着收走", async ({
  page,
}) => {
  await open(page, "nothing_written");
  await genre(page).fill("散文集");
  await cutOff(page, "brief.save", () => saveBrief(page), { landed: false });
  await expect(button(page, "查一下结果")).toBeVisible();
  await genre(page).fill("小说");
  await saveBrief(page);
  await expect(page.getByText("简报存好了。")).toBeVisible();
  await expect(button(page, "查一下结果")).toHaveCount(0);
  await expect(notice(page)).toBeHidden();
  expect(await briefNow(page)).toMatchObject({ genre: "小说" });
});

test("规则：点了删除又取消，改到一半的表单还在", async ({ page }) => {
  await withRule(page);
  await change(page);
  await rules(page).getByLabel("主题").fill("对白");
  await rules(page).getByRole("button", { name: "删除" }).click();
  await rules(page)
    .locator(".ai7-panel")
    .filter({ hasText: "删掉这一条" })
    .getByRole("button", { name: "取消" })
    .click();
  await expect(rules(page).getByLabel("主题")).toHaveValue("对白");
});

test("规则：改停用着的那条不会悄悄启用；什么情况下才用不会丢", async ({
  page,
}) => {
  await open(page, "nothing_written");
  await button(page, "加一条规则").click();
  await rules(page).getByLabel("怎样写").fill("对白不加引号");
  await rules(page)
    .getByLabel("什么情况下才用")
    .selectOption({ label: "有对白时" });
  await button(page, "保存规则").click();
  await expect(rules(page).getByRole("listitem")).toContainText("有对白时");
  await change(page);
  // 正改着时在这一页停用它：不算别处改的，存的时候也不变回启用。
  await rules(page).getByRole("button", { name: "停用" }).click();
  await expect(rules(page).getByRole("listitem")).toContainText("已停用");
  await rules(page).getByLabel("主题").fill("对白");
  await button(page, "保存规则").click();
  await expect(rules(page).getByRole("form")).toHaveCount(0);
  await change(page);
  await rules(page).getByLabel("适用范围").fill("全书");
  await button(page, "保存规则").click();
  await expect(rules(page).getByRole("form")).toHaveCount(0);
  expect((await kept(page)).rules).toMatchObject([
    {
      text: "对白不加引号",
      topic: "对白",
      scope: "全书",
      applies_when: "has_dialogue",
      enabled: false,
    },
  ]);
});

test("规则在别处删掉了：写到一半的还在，说清楚，再点就加回来", async ({
  page,
}) => {
  await withRule(page);
  await change(page);
  await rules(page).getByLabel("主题").fill("对白");
  await elsewhere(
    page,
    () => {
      window.kept().rules = [];
    },
    true,
  );
  await expect(rules(page).getByRole("listitem")).toHaveCount(0);
  await expect(rules(page).getByLabel("主题")).toHaveValue("对白");
  await button(page, "保存规则").click();
  await expect(rules(page)).toContainText("这条规则在别处删掉了");
  expect((await kept(page)).rules).toHaveLength(0);
  await button(page, "保存规则").click();
  await expect(rules(page).getByRole("listitem")).toContainText("主题：对白");
});

test("规则缩到一页以内：第二页上写到一半的那条还在", async ({ page }) => {
  await withRule(page);
  await elsewhere(page, () => {
    const [one] = window.kept().rules;
    window.kept().rules = Array.from({ length: 230 }, (_, at) => ({
      ...one!,
      id: `r${at}` as never,
      text: `规则${at}`,
    }));
  });
  await page.evaluate(() => {
    window.fake.on("rules.book", ({ after }) => {
      const all = window.kept().rules;
      const from = after ? all.findIndex((one) => one.id === after) + 1 : 0;
      const items = all.slice(from, from + 200);
      const next = from + 200 < all.length ? (items.at(-1)!.id as never) : null;
      return { items, unreadable: [], next };
    });
    window.fake.change("rules", "first");
  });
  await button(page, "显示更多").click();
  const last = rules(page).getByRole("listitem", { name: "偏好：规则229" });
  await last.getByRole("button", { name: "改", exact: true }).click();
  await rules(page).getByLabel("主题").fill("对白");
  await elsewhere(
    page,
    () => {
      window.kept().rules = window.kept().rules.slice(100);
    },
    true,
  );
  await expect(button(page, "显示更多")).toHaveCount(0);
  await expect(rules(page).getByRole("listitem")).toHaveCount(130);
  await expect(rules(page).getByLabel("主题")).toHaveValue("对白");
  await button(page, "保存规则").click();
  await expect(last).toContainText("主题：对白");
});

// 审阅标准。

test("标准在别处变过：不拿看到的旧的整份盖掉，说清楚", async ({ page }) => {
  await open(page, "only_the_standard");
  await elsewhere(page, () => {
    window.kept().now.brief.standard!.parts = [];
  });
  const book = region(page, "审阅标准").getByRole("group").first();
  await book.getByRole("radio", { name: "当代标准" }).click();
  await expect(notice(page)).toContainText("审阅标准在别处变过");
  await expect(region(page, "审阅标准").getByRole("group")).toHaveCount(1);
  expect((await briefNow(page)).standard).toMatchObject({
    book: { level: "light", set_by: "ai7" },
    parts: [],
  });
});

for (const landed of [true, false]) {
  test(`改标准断开，${landed ? "其实写下了" : "没有写下"}：查一下结果只看不写`, async ({
    page,
  }) => {
    await open(page, "only_the_standard");
    const box = page.getByLabel("再容许一种写法").first();
    await box.fill("方言词");
    await cutOff(page, "brief.set_standard", () => box.press("Enter"), {
      landed,
    });
    await expect(notice(page)).toContainText("还不知道审阅标准改成了没有");
    await check(page);
    if (landed) {
      await expect(button(page, "删去“方言词”")).toBeVisible();
      await expect(box).toHaveValue("");
    } else {
      await expect(notice(page)).toContainText("审阅标准没有改成");
      await expect(box).toHaveValue("方言词");
    }
    await settle(page);
    expect(await count(page, "brief.set_standard")).toBe(1);
  });
}

test("AI7 多定了一部分：正要加的写法不跑到别的部分去", async ({ page }) => {
  await open(page, "only_the_standard");
  const standard = region(page, "审阅标准");
  const verse = () => standard.getByRole("group", { name: /^诗词/ });
  await verse().getByLabel("再容许一种写法").fill("异体字二");
  await elsewhere(
    page,
    () => {
      const { parts } = window.kept().now.brief.standard!;
      parts.unshift({
        part: { part: "quotations" },
        standard: structuredClone(parts[0]!.standard),
      });
    },
    true,
  );
  await expect(standard.getByRole("group", { name: /^引文/ })).toBeVisible();
  await expect(verse().getByLabel("再容许一种写法")).toHaveValue("异体字二");
  await verse().getByRole("button", { name: "加上" }).click();
  await expect
    .poll(async () =>
      (await briefNow(page)).standard!.parts.map((one) => [
        one.part.part,
        one.standard.allowed.includes("异体字二"),
      ]),
    )
    .toEqual([
      ["quotations", false],
      ["chapters", false],
      ["verse", true],
    ]);
});

test("只改最后一个部分的标准：别的部分和全书一字不动", async ({ page }) => {
  await open(page, "only_the_standard");
  const before = (await briefNow(page)).standard!;
  const last = region(page, "审阅标准").getByRole("group").last();
  await last.getByRole("radio", { checked: false }).first().click();
  await expect.poll(() => count(page, "brief.set_standard")).toBe(1);
  const [{ standard }] = await sent(page, "brief.set_standard");
  const at = before.parts.length - 1;
  expect(at).toBeGreaterThan(0);
  expect(standard.book).toEqual(before.book);
  expect(standard.parts.slice(0, at)).toEqual(before.parts.slice(0, at));
  expect(standard.parts[at].part).toEqual(before.parts[at]!.part);
  expect(standard.parts[at].standard).toEqual({
    ...before.parts[at]!.standard,
    level: standard.parts[at].standard.level,
    set_by: "editor",
  });
});

test("要容许的写法填到一半，又说不用我定的：框没有了，关窗口也不再问", async ({
  page,
}) => {
  await open(page, "standard_by_editor");
  await page.getByLabel("再容许一种写法").first().fill("方言词");
  await button(page, "不用我定的，下次审阅让 AI7 重新判断").click();
  await asksAbout(page, "要容许的写法“方言词”");
  await button(page, "先不关").click();
  await button(page, "不用我定的").click();
  await expect(region(page, "审阅标准")).toContainText("还没有定");
  await expect(page.getByLabel("再容许一种写法")).toHaveCount(0);
  await closes(page);
});

for (const [how, landed, typed] of [
  ["回话到得晚", undefined, "那末"],
  ["回话丢了、查到办成了", true, "那末"],
  ["回话丢了、再改成了别的", true, "哪吒"],
] as const) {
  test(`“不用我定的”交出去以后又填了要容许的写法（${how}）：不清掉，说出来，关窗口要问`, async ({
    page,
  }) => {
    await open(page, "standard_by_editor");
    const words = page.getByLabel("再容许一种写法");
    // 交出去以前就填着的：编辑点的时候看得见，跟着不要。
    if (typed === "哪吒") await words.first().fill("那末");
    await button(page, "不用我定的，下次审阅让 AI7 重新判断").click();
    const go = () => button(page, "不用我定的").click();
    if (landed === undefined) {
      await hold(page, "brief.set_standard", true);
      await go();
      await expect.poll(() => count(page, "brief.set_standard")).toBe(1);
      await words.first().fill(typed);
      await release(page, "brief.set_standard");
    } else {
      await cutOff(
        page,
        "brief.set_standard",
        async () => {
          await go();
          await expect.poll(() => count(page, "brief.set_standard")).toBe(1);
          await words.first().fill(typed);
        },
        { landed },
      );
      // 接上以后自己重读，或者点了才知道，都要说出来。
      const look = button(page, "查一下结果");
      await expect(look).toBeVisible();
      await check(page);
    }
    await expect(region(page, "审阅标准")).toContainText("还没有定");
    const stray = page.getByRole("alert").filter({ hasText: `“${typed}”` });
    await expect(stray).toContainText("没有加上");
    await expect(stray).not.toContainText("在别处");
    await asksAbout(page, `要容许的写法“${typed}”`, "还没有存好");
    await button(page, "先不关").click();
    await stray.getByRole("button", { name: "不要了" }).click();
    await closes(page);
    expect(await count(page, "brief.set_standard")).toBe(1);
  });
}

for (const [how, steps] of [
  ["删空又填回去", ["", "那末"]],
  ["改了又改回来", ["那末儿", "那末"]],
] as const) {
  for (const lost of [false, true]) {
    test(`“不用我定的”交出去以后把填着的${how}（${lost ? "回话丢了、查到办成了" : "回话到得晚"}）：算又动过，不清掉，关窗口要问`, async ({
      page,
    }) => {
      await open(page, "standard_by_editor");
      const word = page.getByLabel("再容许一种写法").first();
      await word.fill("那末");
      await button(page, "不用我定的，下次审阅让 AI7 重新判断").click();
      const go = async () => {
        await button(page, "不用我定的").click();
        await expect.poll(() => count(page, "brief.set_standard")).toBe(1);
        for (const text of steps) await word.fill(text);
      };
      if (lost) {
        await cutOff(page, "brief.set_standard", go, { landed: true });
        await check(page);
      } else {
        await hold(page, "brief.set_standard", true);
        await go();
        await release(page, "brief.set_standard");
      }
      await expect(region(page, "审阅标准")).toContainText("还没有定");
      const stray = page.getByRole("alert").filter({ hasText: "“那末”" });
      await expect(stray).toContainText("没有加上");
      await asksAbout(page, "要容许的写法“那末”", "还没有存好");
      expect(await count(page, "brief.set_standard")).toBe(1);
    });
  }
}

test("要容许的写法填到一半，那一部分在别处去掉了：填的说出来，说了不要才不问", async ({
  page,
}) => {
  await open(page, "only_the_standard");
  const standard = region(page, "审阅标准");
  await standard
    .getByRole("group", { name: /^诗词/ })
    .getByLabel("再容许一种写法")
    .fill("异体字二");
  await elsewhere(
    page,
    () => {
      window.kept().now.brief.standard!.parts = [];
    },
    true,
  );
  await expect(standard.getByRole("group")).toHaveCount(1);
  const stray = standard.getByRole("alert");
  await expect(stray).toContainText("异体字二");
  await asksAbout(page, "要容许的写法“异体字二”");
  await button(page, "先不关").click();
  await stray.getByRole("button", { name: "不要了" }).click();
  await expect(stray).toHaveCount(0);
  await closes(page);
});
