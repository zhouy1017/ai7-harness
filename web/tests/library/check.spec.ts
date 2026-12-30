// 写入没等到回话，“查一下结果”只读不写（第 245 条）：读到的和交出去的一样就算存成，不一样就说没有存上，
// 填的留着；库里现在是什么样子，不替编辑盖掉。

import { expect, type Page, test } from "@playwright/test";
import {
  asksAbout,
  button,
  close,
  count,
  creatable,
  cutOff,
  hold,
  infoOf,
  lookFirst,
  newName,
  notice,
  openLibrary,
  openStrict,
  peopleNow,
  type Person,
  release,
  remove,
  settle,
  swap,
  title,
  writable,
} from "./open";

const check = (page: Page) => button(page, "查一下结果").click();
const number = (page: Page) => page.getByLabel("本社书号");
const nameOf = (page: Page) => page.locator(".ai7-people b").first();
/** 点关闭，不问，直接关。 */
async function closes(page: Page): Promise<void> {
  await close(page);
  await expect
    .poll(() => page.evaluate(() => window.fake.closeAnswers.at(-1)))
    .toBe(true);
}

/** 别处改了渡口的书目。 */
const elsewhere = (page: Page, change: { title?: string; number?: string }) =>
  page.evaluate((change) => {
    const { summary } = window.fake.books[1]!;
    summary.info = { ...summary.info, ...change };
    window.fake.change("catalog", null, false);
  }, change);

/** 下一次这样写时说不清写没写，服务还连着；其实没有写下，`landed` 是写下了。 */
const unsureOnce = (
  page: Page,
  name: "library.change_book" | "library.rename_person",
  landed = false,
) =>
  page.evaluate(
    ([name, landed]) => {
      const all = window as unknown as { unsure: boolean };
      all.unsure = true;
      const { fake } = window;
      const { books } = fake;
      fake.on(name, ((params: { base: number; info: never; name: string }) => {
        const unsure = all.unsure;
        all.unsure = false;
        const lose = () => {
          throw window.failure(
            { code: "OUTCOME_UNKNOWN", reason: { kind: "no_receipt" } },
            { next: "check_result", retryable: true },
          );
        };
        if (unsure && !landed) lose();
        if (params.base !== fake.version("catalog", null)) {
          throw window.failure(
            {
              code: "EDIT_STALE",
              reason: { kind: "catalog_changed", base: 1, current: 2 } as never,
            },
            { next: "refresh_compare" },
          );
        }
        if (name === "library.change_book")
          books[1]!.summary.info = params.info;
        else {
          const { people } = window as unknown as { people: Person[] };
          people[0]!.name = params.name;
        }
        fake.change("catalog", null, false);
        if (unsure) lose();
      }) as never);
    },
    [name, landed] as const,
  );

/** 书目读不成。 */
const unreadable = (page: Page) =>
  page.evaluate(() =>
    window.fake.on("library.book", () => {
      throw window.failure({
        code: "STORAGE_FAILED",
        reason: { kind: "unreadable" },
      });
    }),
  );

const startName = async (page: Page, to: string) => {
  await button(page, "给周安改名").click();
  await newName(page).fill(to);
};
const store = (page: Page) => button(page, "存好修改").click();
const rename = (page: Page) => button(page, "改名").click();

test("恢复回来的库里没有这本书、那个人改过名：查改名的结果，不改他的名", async ({
  page,
}) => {
  await openStrict(page);
  await startName(page, "周平");
  await hold(page, "library.rename_person");
  await rename(page);
  await expect.poll(() => count(page, "library.rename_person")).toBe(1);
  await page.evaluate(() =>
    window.fake.on("library.book", () => {
      throw window.failure({ code: "NOT_FOUND", reason: { kind: "book" } });
    }),
  );
  await swap(page, { name: "周静" });
  await release(page, "library.rename_person");
  await check(page);
  await expect(notice(page)).toContainText("《渡口》已经不在书库里了");
  await expect(newName(page)).toHaveValue("周平");
  await settle(page);
  expect(await count(page, "library.rename_person")).toBe(1);
  expect(await peopleNow(page)).toEqual(["周静", "李平"]);
  await asksAbout(page, "的新名字还没有存好");
});

for (const first of ["先查结果", "直接再点"]) {
  test(`书名交甲没写下就断开，改回原来的，${first}：不写成甲，关得掉`, async ({
    page,
  }) => {
    await openStrict(page);
    await title(page).fill("甲");
    await cutOff(page, "library.change_book", () => store(page), {
      landed: false,
    });
    await title(page).fill("渡口");
    if (first === "先查结果") {
      await check(page);
      await expect(page.getByText("刚才那次没有存上")).toBeVisible();
    } else await store(page);
    await expect(button(page, "放弃修改")).toHaveCount(0);
    await expect(notice(page)).toBeHidden();
    await settle(page);
    expect(await count(page, "library.change_book")).toBe(1);
    expect(await infoOf(page, 1)).toMatchObject({ title: "渡口" });
    await expect(title(page)).toHaveValue("渡口");
    await closes(page);
  });

  test(`人名交甲没写下就断开，改回原来的，${first}：不写成甲，关得掉`, async ({
    page,
  }) => {
    await openStrict(page);
    await startName(page, "甲");
    await cutOff(page, "library.rename_person", () => rename(page), {
      landed: false,
    });
    await newName(page).fill("周安");
    if (first === "先查结果") {
      await check(page);
      await expect(page.getByText("名字没有改成“甲”")).toBeVisible();
    } else {
      await rename(page);
      await expect(newName(page)).toHaveCount(0);
    }
    await expect(notice(page)).toBeHidden();
    await settle(page);
    expect(await count(page, "library.rename_person")).toBe(1);
    expect(await peopleNow(page)).toEqual(["周安", "李平"]);
    await closes(page);
  });
}

test("书名甲已经写下没回话，填回原名，书号在别处又变过：填回的原名留着，存得回去", async ({
  page,
}) => {
  await openStrict(page);
  await title(page).fill("甲");
  await cutOff(page, "library.change_book", () => store(page));
  await title(page).fill("渡口");
  await elsewhere(page, { number: "别处的书号" });
  await store(page);
  await expect(page.getByText("这几栏在别处变过：本社书号")).toBeVisible();
  await expect(title(page)).toHaveValue("渡口");
  await expect(number(page)).toHaveValue("别处的书号");
  await asksAbout(page, "书目资料还没有存好");
  await button(page, "先不关").click();
  await store(page);
  await expect
    .poll(() => infoOf(page, 1))
    .toMatchObject({ title: "渡口", number: "别处的书号" });
  await expect(button(page, "放弃修改")).toHaveCount(0);
  await closes(page);
});

test("书名甲写下没回话，别处又改成丙，填回原名：不换成丙，说这一栏变过", async ({
  page,
}) => {
  await openStrict(page);
  await hold(page, "library.change_book", true);
  await title(page).fill("甲");
  await store(page);
  await expect.poll(() => count(page, "library.change_book")).toBe(1);
  await title(page).fill("渡口");
  await swap(page, {});
  await release(page, "library.change_book");
  await elsewhere(page, { title: "丙" });
  await store(page);
  await expect(page.getByText("这几栏在别处变过：书名")).toContainText("丙");
  await expect(title(page)).toHaveValue("渡口");
  expect(await infoOf(page, 1)).toMatchObject({ title: "丙" });
});

test("书名存成了、重读没读成：摆的是刚存成的，另说一句没读成", async ({
  page,
}) => {
  await openStrict(page);
  await title(page).fill("渡口故人");
  await hold(page, "library.change_book");
  await store(page);
  await expect.poll(() => count(page, "library.change_book")).toBe(1);
  await asksAbout(page, "书目资料还没有存好");
  await unreadable(page);
  await release(page, "library.change_book");
  await expect(notice(page)).toContainText("都存好了");
  await expect(
    page.getByRole("heading", { name: "《渡口故人》" }),
  ).toBeVisible();
  await expect(title(page)).toHaveValue("渡口故人");
  await expect(page.getByText("眼前这一份可能不是最新的")).toBeVisible();
  // 接着改、接着存，照平常的来。
  await expect(button(page, "放弃修改")).toHaveCount(0);
});

test("人名改成了、重读没读成：摆的是刚改成的，另说一句没读成", async ({
  page,
}) => {
  await openStrict(page);
  await startName(page, "周平");
  await hold(page, "library.rename_person");
  await rename(page);
  await expect.poll(() => count(page, "library.rename_person")).toBe(1);
  await unreadable(page);
  await release(page, "library.rename_person");
  await expect(newName(page)).toHaveCount(0);
  await expect(nameOf(page)).toHaveText("周平");
  await expect(page.getByText("眼前这一份可能不是最新的")).toBeVisible();
  await closes(page);
});

test("存成了还没重读回来，存以前就在路上的那一份先到：不拿旧的盖", async ({
  page,
}) => {
  await openStrict(page);
  await title(page).fill("渡口故人");
  // 后台动过一次，页面去重读，读到的还是旧书名，压在路上。
  await page.evaluate(() => {
    const { app, fake } = window;
    const { client } = app;
    const read = client.read.bind(client) as (op: unknown) => Promise<unknown>;
    const all = window as unknown as { letGo?: () => void };
    client.read = (async (op: { name: string }) => {
      const found = await read(op);
      if (op.name === "library.book" && !all.letGo) {
        await new Promise<void>((go) => (all.letGo = go));
      }
      return found;
    }) as never;
    fake.change("catalog", null, false);
    app.cache.changed("catalog");
  });
  await expect.poll(() => page.evaluate(() => "letGo" in window)).toBe(true);
  await store(page);
  await expect(button(page, "放弃修改")).toHaveCount(0);
  await expect(title(page)).toHaveValue("渡口故人");
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { seen: string[] }).seen = seen;
    const look = () =>
      seen.push(document.querySelector(".ai7-library h2")!.textContent!);
    look();
    new MutationObserver(look).observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  });
  await unreadable(page);
  await page.evaluate(() =>
    (window as unknown as { letGo: () => void }).letGo(),
  );
  await expect(page.getByText("眼前这一份可能不是最新的")).toBeVisible();
  const seen = await page.evaluate(
    () => (window as unknown as { seen: string[] }).seen,
  );
  expect(new Set(seen)).toEqual(new Set(["《渡口故人》"]));
});

test("恢复回来的库里人名已经是要改成的：不说没改成，不再写", async ({
  page,
}) => {
  await openStrict(page);
  await startName(page, "甲");
  await hold(page, "library.rename_person");
  await rename(page);
  await expect.poll(() => count(page, "library.rename_person")).toBe(1);
  await swap(page, { name: "甲" });
  await release(page, "library.rename_person");
  await expect(newName(page)).toHaveCount(0);
  await expect(nameOf(page)).toHaveText("甲");
  await expect(page.getByText("没有改成")).toHaveCount(0);
  await expect(notice(page)).toBeHidden();
  expect(await count(page, "library.rename_person")).toBe(1);
  await closes(page);
});

test("书名、人名写下了没回话：查一下结果就当存成了，只读不写", async ({
  page,
}) => {
  await openStrict(page);
  await title(page).fill(" 渡口故人 ");
  await cutOff(page, "library.change_book", () => store(page));
  // 服务存的时候去掉了两头的空。
  await page.evaluate(() => {
    const { summary } = window.fake.books[1]!;
    summary.info = { ...summary.info, title: summary.info.title.trim() };
  });
  await check(page);
  await expect(button(page, "放弃修改")).toHaveCount(0);
  await expect(notice(page)).toBeHidden();
  await expect(title(page)).toHaveValue("渡口故人");
  await startName(page, "周平");
  // 服务没断，页面不重读，靠查才知道。
  await unsureOnce(page, "library.rename_person", true);
  await rename(page);
  await expect(newName(page)).toHaveValue("周平");
  await check(page);
  await expect(newName(page)).toHaveCount(0);
  await expect(notice(page)).toBeHidden();
  expect(await count(page, "library.change_book")).toBe(1);
  expect(await count(page, "library.rename_person")).toBe(1);
  await closes(page);
});

test("新建没定就换了库，库里已经有这一本、书号变过：再点新建不盖掉，打开它，说清哪几栏不同", async ({
  page,
}) => {
  await openLibrary(page, writable);
  await page.evaluate(creatable);
  await button(page, "新建一本书").click();
  await title(page).fill("甲");
  await hold(page, "library.create_book", true);
  await button(page, "建这本书").click();
  await expect.poll(() => count(page, "library.create_book")).toBe(1);
  await page.evaluate(() => {
    const { summary } = window.fake.books[2]!;
    summary.info = { ...summary.info, title: "甲", number: "恢复回来的书号" };
    window.fake.disconnect();
  });
  await expect(button(page, "查一下现在的情况")).toBeVisible();
  await release(page, "library.create_book");
  await page.getByLabel("第几册").fill("3");
  await button(page, "建这本书").click();
  await expect(page.getByRole("heading", { name: "《甲》" })).toBeVisible();
  await expect(page.getByText("《甲》已经在书库里了")).toContainText(
    "本社书号",
  );
  await expect(number(page)).toHaveValue("恢复回来的书号");
  await expect(page.getByLabel("第几册")).toHaveValue("3");
  expect(await count(page, "library.create_book")).toBe(1);
  expect(await infoOf(page, 2)).toMatchObject({ number: "恢复回来的书号" });
  await store(page);
  await expect
    .poll(() => infoOf(page, 2))
    .toMatchObject({ number: "恢复回来的书号", volume: 3 });
});

test("新建没定，库里已经有这一本，只有没填过的书号不同：也说清", async ({
  page,
}) => {
  await openLibrary(page, writable);
  await page.evaluate(creatable);
  await button(page, "新建一本书").click();
  await title(page).fill("甲");
  await hold(page, "library.create_book", true);
  await button(page, "建这本书").click();
  await expect.poll(() => count(page, "library.create_book")).toBe(1);
  await page.evaluate(() => {
    const { summary } = window.fake.books[2]!;
    summary.info = { ...summary.info, number: "恢复回来的书号" };
    window.fake.disconnect();
  });
  await button(page, "查一下现在的情况").click();
  await expect(page.getByText("《甲》已经在书库里了")).toContainText(
    "本社书号",
  );
  await expect(number(page)).toHaveValue("恢复回来的书号");
  expect(await count(page, "library.create_book")).toBe(1);
  await closes(page);
});

test("新建没定，填过的一栏库里也不一样：填的留在框里，说得出库里是什么", async ({
  page,
}) => {
  await openLibrary(page, writable);
  await page.evaluate(creatable);
  await button(page, "新建一本书").click();
  await title(page).fill("甲");
  await number(page).fill("我填的书号");
  await hold(page, "library.create_book", true);
  await button(page, "建这本书").click();
  await expect.poll(() => count(page, "library.create_book")).toBe(1);
  await page.evaluate(() => {
    const { summary } = window.fake.books[2]!;
    summary.info = { ...summary.info, number: "恢复回来的书号" };
    window.fake.disconnect();
  });
  await button(page, "查一下现在的情况").click();
  await expect(page.getByText("《甲》已经在书库里了")).toContainText(
    "本社书号（书库里是“恢复回来的书号”）",
  );
  await expect(number(page)).toHaveValue("我填的书号");
  await asksAbout(page, "《甲》的书目资料还没有存好");
  expect(await infoOf(page, 2)).toMatchObject({ number: "恢复回来的书号" });
});

test("新建没定，再点新建以前先读，没读成：不建", async ({ page }) => {
  await openLibrary(page, writable);
  await page.evaluate(creatable);
  await button(page, "新建一本书").click();
  await title(page).fill("甲");
  await hold(page, "library.create_book");
  await button(page, "建这本书").click();
  await expect.poll(() => count(page, "library.create_book")).toBe(1);
  await page.evaluate(() => window.fake.disconnect());
  await expect(button(page, "查一下现在的情况")).toBeVisible();
  await release(page, "library.create_book");
  await unreadable(page);
  await button(page, "建这本书").click();
  await expect(button(page, "建这本书")).toBeEnabled();
  await settle(page);
  expect(await count(page, "library.create_book")).toBe(1);
  await expect(title(page)).toHaveValue("甲");
  await asksAbout(page, "正要新建的那本书还没有存好");
});

test("书目写下了没回话，这个人又在别处改了名：查书目的结果，照样算存成", async ({
  page,
}) => {
  await openStrict(page);
  await title(page).fill("渡口故人");
  await cutOff(page, "library.change_book", () => store(page));
  await page.evaluate(() => {
    const { people } = window as unknown as { people: Person[] };
    people[0]!.name = "周平";
    window.fake.change("catalog", null, false);
  });
  await check(page);
  await expect(nameOf(page)).toHaveText("周平");
  await expect(button(page, "放弃修改")).toHaveCount(0);
  await expect(page.getByText("没有存上")).toHaveCount(0);
  await expect(notice(page)).toBeHidden();
  expect(await count(page, "library.change_book")).toBe(1);
  await closes(page);
});

test("查过以后头一次的才写下：再点存靠版本号发现，别处的书号不盖掉", async ({
  page,
}) => {
  await openStrict(page);
  await title(page).fill("甲");
  await cutOff(page, "library.change_book", () => store(page), {
    landed: false,
  });
  await check(page);
  await expect(page.getByText("刚才那次没有存上")).toBeVisible();
  await expect(title(page)).toHaveValue("甲");
  await asksAbout(page, "书目资料还没有存好");
  await button(page, "先不关").click();
  // 头一次的这时才落库，别处又改了书号；页面还不知道。
  await elsewhere(page, { title: "甲", number: "别处的书号" });
  await title(page).fill("乙");
  await store(page);
  await expect(page.getByText("这几栏在别处变过")).toContainText("本社书号");
  await expect(title(page)).toHaveValue("乙");
  await expect(number(page)).toHaveValue("别处的书号");
  expect(await infoOf(page, 1)).toMatchObject({
    title: "甲",
    number: "别处的书号",
  });
  await store(page);
  await expect
    .poll(() => infoOf(page, 1))
    .toMatchObject({ title: "乙", number: "别处的书号" });
});

for (const [what, name] of [
  ["书名", "library.change_book"],
  ["人名", "library.rename_person"],
] as const) {
  test(`${what}交出去说不清、服务没断，查了没写下，填回原来的：可能还会写下，关窗要问；再点一次才定`, async ({
    page,
  }) => {
    await openStrict(page);
    await unsureOnce(page, name);
    const box = what === "书名" ? title(page) : newName(page);
    if (what === "书名") await box.fill("甲");
    else await startName(page, "甲");
    const act = () => (what === "书名" ? store(page) : rename(page));
    await act();
    await check(page);
    await expect(
      page.getByText(what === "书名" ? "刚才那次没有存上" : "名字没有改成“甲”"),
    ).toBeVisible();
    expect(await count(page, name)).toBe(1);
    const was = what === "书名" ? "渡口" : "周安";
    await box.fill(was);
    await asksAbout(page, "还没有存好");
    await button(page, "先不关").click();
    await act();
    // 照原来的再写一次，头一次的就算还在路上，也写不进去了。
    await expect.poll(() => count(page, name)).toBe(2);
    if (what === "书名") {
      await expect(button(page, "放弃修改")).toHaveCount(0);
      expect(await infoOf(page, 1)).toMatchObject({ title: was });
    } else {
      await expect(newName(page)).toHaveCount(0);
      expect(await peopleNow(page)).toEqual([was, "李平"]);
    }
    await closes(page);
  });
}

test("人名填回原来的，再交没交成：不说“没有改成周安，还是周安”", async ({
  page,
}) => {
  await openStrict(page);
  await unsureOnce(page, "library.rename_person");
  await startName(page, "甲");
  await rename(page);
  await check(page);
  await expect(page.getByText("名字没有改成“甲”，还是周安")).toBeVisible();
  await newName(page).fill("周安");
  await page.evaluate(() =>
    window.fake.on("library.rename_person", () => {
      throw window.failure({
        code: "STORAGE_FAILED",
        reason: { kind: "nothing_written" },
      });
    }),
  );
  await rename(page);
  await expect(page.getByText("这次没有交成，名字还是周安")).toBeVisible();
  await expect(page.getByText("没有改成")).toHaveCount(0);
  await expect(newName(page)).toHaveValue("周安");
  await asksAbout(page, "周安的新名字还没有存好");
});

test("正查着删掉没有就说不删了，随后没读成：不再冒出“还不知道”", async ({
  page,
}) => {
  await openLibrary(page, writable);
  await remove(page);
  await cutOff(
    page,
    "library.shelve_book",
    () => button(page, "确认删掉").click(),
    { landed: false },
  );
  await settle(page);
  await hold(page, "library.book");
  const reads = await count(page, "library.book");
  await button(page, "查一下结果").click();
  await expect.poll(() => count(page, "library.book")).toBe(reads + 1);
  await button(page, "不删了").click();
  await page.evaluate(() =>
    window.fake.on("library.book", () => {
      throw window.failure({
        code: "STORAGE_FAILED",
        reason: { kind: "unreadable" },
      });
    }),
  );
  await release(page, "library.book");
  await settle(page);
  await expect(page.getByText("还不知道《")).toHaveCount(0);
  await expect(title(page)).toBeEnabled();
  expect(await count(page, "library.shelve_book")).toBe(1);
});

test("正查着删掉没有就说不删了，又回了书库，随后没读成：也不再冒出“还不知道”", async ({
  page,
}) => {
  await openLibrary(page, writable);
  await remove(page);
  await cutOff(
    page,
    "library.shelve_book",
    () => button(page, "确认删掉").click(),
    { landed: false },
  );
  await settle(page);
  await hold(page, "library.book");
  const reads = await count(page, "library.book");
  await button(page, "查一下结果").click();
  await expect.poll(() => count(page, "library.book")).toBe(reads + 1);
  await button(page, "不删了").click();
  await button(page, "返回书库").click();
  await expect(button(page, "《渡口》的书目")).toBeVisible();
  await page.evaluate(() =>
    window.fake.on("library.book", () => {
      throw window.failure({
        code: "STORAGE_FAILED",
        reason: { kind: "unreadable" },
      });
    }),
  );
  await release(page, "library.book");
  await settle(page);
  await expect(page.getByText("还不知道《")).toHaveCount(0);
  expect(await count(page, "library.shelve_book")).toBe(1);
});

test("查结果时没读成：还算没定，提示留着，再查才有着落", async ({ page }) => {
  await openStrict(page);
  await title(page).fill("甲");
  await cutOff(page, "library.change_book", () => store(page), {
    landed: false,
  });
  const failing = await page.evaluateHandle(() => {
    let fail = true;
    const { fake } = window;
    const { summary } = fake.books[1]!;
    fake.on("library.book", () => {
      if (fail) {
        throw window.failure({
          code: "STORAGE_FAILED",
          reason: { kind: "unreadable" },
        });
      }
      return { summary, people: [], credits: null, created_at: 0 };
    });
    return { stop: () => (fail = false) };
  });
  await check(page);
  await settle(page);
  await expect(notice(page)).toContainText("还不知道刚才的修改存上了没有");
  await expect(page.getByText("刚才那次没有存上")).toHaveCount(0);
  await expect(title(page)).toHaveValue("甲");
  await failing.evaluate((one) => one.stop());
  await page.mouse.move(0, 0);
  await check(page);
  await expect(page.getByText("刚才那次没有存上")).toBeVisible();
  await expect(notice(page)).toBeHidden();
  expect(await count(page, "library.change_book")).toBe(1);
});

test("正查着头一次，又存成了乙：晚到的旧样子不算数", async ({ page }) => {
  await openStrict(page);
  await unsureOnce(page, "library.change_book");
  await title(page).fill("甲");
  await store(page);
  await hold(page, "library.book", true);
  const reads = await count(page, "library.book");
  await check(page);
  await expect.poll(() => count(page, "library.book")).toBeGreaterThan(reads);
  await title(page).fill("乙");
  await store(page);
  await expect.poll(() => infoOf(page, 1)).toMatchObject({ title: "乙" });
  await title(page).fill("渡口");
  await release(page, "library.book");
  await settle(page);
  await expect(page.getByText("刚才那次没有存上")).toHaveCount(0);
  await expect(title(page)).toHaveValue("渡口");
  await asksAbout(page, "《乙》的书目资料还没有存好");
});

test("查书目结果时书已经不在了：照实说，不交，填的留着", async ({ page }) => {
  await openStrict(page);
  await title(page).fill("甲");
  await cutOff(page, "library.change_book", () => store(page), {
    landed: false,
  });
  await page.evaluate(() =>
    window.fake.on("library.book", () => {
      throw window.failure({ code: "NOT_FOUND", reason: { kind: "book" } });
    }),
  );
  await check(page);
  await expect(notice(page)).toContainText("《渡口》已经不在书库里了");
  await expect(title(page)).toHaveValue("甲");
  expect(await count(page, "library.change_book")).toBe(1);
  await asksAbout(page, "书目资料还没有存好");
});

test("删书没写下就断开，查一下结果：说没有删掉，不再删", async ({ page }) => {
  await openLibrary(page, writable);
  await remove(page);
  await cutOff(
    page,
    "library.shelve_book",
    () => button(page, "确认删掉").click(),
    { landed: false },
  );
  await check(page);
  await expect(notice(page)).toContainText("《渡口》没有删掉");
  await expect(title(page)).toBeEnabled();
  await expect(button(page, "确认删掉")).toBeEnabled();
  await settle(page);
  expect(await count(page, "library.shelve_book")).toBe(1);
});

test("正查着删掉没有就说不删了，随后断开：书名还能接着改", async ({ page }) => {
  await openLibrary(page, writable);
  await remove(page);
  await cutOff(
    page,
    "library.shelve_book",
    () => button(page, "确认删掉").click(),
    { landed: false },
  );
  await settle(page);
  await hold(page, "library.book");
  const reads = await count(page, "library.book");
  await button(page, "查一下结果").click();
  await expect.poll(() => count(page, "library.book")).toBe(reads + 1);
  await button(page, "不删了").click();
  await page.evaluate(() => window.fake.disconnect());
  await release(page, "library.book");
  await settle(page);
  await expect(title(page)).toBeEnabled();
  await title(page).fill("渡口故人");
  await expect(button(page, "存好修改")).toBeEnabled();
  expect(await count(page, "library.shelve_book")).toBe(1);
});

test("找回来没写下就断开，查一下结果：说没有找回来，不再写", async ({
  page,
}) => {
  await openLibrary(page, writable);
  await remove(page);
  await button(page, "确认删掉").click();
  await button(page, "看删掉的书").click();
  await cutOff(
    page,
    "library.shelve_book",
    () => button(page, "找回《渡口》").click(),
    { landed: false },
  );
  await check(page);
  await expect(notice(page)).toContainText("《渡口》没有找回来");
  await settle(page);
  expect(await count(page, "library.shelve_book")).toBe(2);
  await expect(button(page, "找回《渡口》")).toBeVisible();
});

// 第 248 条：话要说对。

const SAVED = "现在都存好了";
const NOTHING = "现在没有要存的了";
/** 问着关窗的话改口说都存好了，能直接关。 */
async function allSaved(page: Page): Promise<void> {
  await expect(notice(page).first()).toContainText(SAVED);
  await expect(page.getByText(NOTHING)).toHaveCount(0);
  await button(page, "关闭窗口").click();
  await expect
    .poll(() => page.evaluate(() => window.fake.closeAnswers.at(-1)))
    .toBe(true);
}
const asking = (page: Page, words: string) => asksAbout(page, words);

test("人名写下了没回话，问着关窗时重连读到了：说都存好了，框收起来", async ({
  page,
}) => {
  await openStrict(page);
  await startName(page, "周平");
  await hold(page, "library.rename_person", true);
  await rename(page);
  await expect.poll(() => count(page, "library.rename_person")).toBe(1);
  await hold(page, "library.book");
  await page.evaluate(() => window.fake.disconnect());
  await expect(button(page, "查一下结果")).toBeVisible();
  await settle(page);
  await asking(page, "周安的新名字还没有存好");
  await release(page, "library.book");
  await expect(newName(page)).toHaveCount(0);
  await expect(nameOf(page)).toHaveText("周平");
  await expect(button(page, "查一下结果")).toHaveCount(0);
  await allSaved(page);
});

test("填着的人名还没交过，别处也改成了它：框不自己收，接着打得下去", async ({
  page,
}) => {
  await openStrict(page);
  await startName(page, "周静");
  const reads = await count(page, "library.book");
  await page.evaluate(() => {
    const { people } = window as unknown as { people: Person[] };
    people[0]!.name = "周静";
    window.fake.change("catalog", null, false);
    window.app.cache.changed("catalog");
  });
  await expect.poll(() => count(page, "library.book")).toBeGreaterThan(reads);
  await settle(page);
  await expect(page.getByText("在别处改过名")).toHaveCount(0);
  await newName(page).fill("周静怡");
  await asking(page, "周静的新名字还没有存好");
});

test("填的人名和库里现在的一样，没交过就点“改名”：收起来，不写，不说别处改过", async ({
  page,
}) => {
  await openStrict(page);
  await startName(page, "周静");
  await page.evaluate(() => {
    const { people } = window as unknown as { people: Person[] };
    people[0]!.name = "周静";
    window.fake.change("catalog", null, false);
  });
  await asking(page, "周安的新名字还没有存好");
  await rename(page);
  await expect(newName(page)).toHaveCount(0);
  await expect(page.getByText("在别处改过名")).toHaveCount(0);
  expect(await count(page, "library.rename_person")).toBe(0);
  await allSaved(page);
});

test("书名和库里现在的一样，问着关窗时点“存好修改”：说都存好了，不写", async ({
  page,
}) => {
  await openStrict(page);
  await title(page).fill("渡口故人");
  await page.evaluate(() => {
    const { summary } = window.fake.books[1]!;
    summary.info = { ...summary.info, title: "渡口故人" };
  });
  await swap(page, {});
  await asking(page, "书目资料还没有存好");
  await store(page);
  await expect(button(page, "放弃修改")).toHaveCount(0);
  expect(await count(page, "library.change_book")).toBe(0);
  await allSaved(page);
});

for (const what of ["书名", "人名"] as const) {
  test(`${what}交过没写下，填回原来的，问着关窗时再点：没有要存的了，不说存好`, async ({
    page,
  }) => {
    await openStrict(page);
    const box = what === "书名" ? title(page) : newName(page);
    const act = () => (what === "书名" ? store(page) : rename(page));
    if (what === "人名") await startName(page, "甲");
    else await box.fill("甲");
    const name =
      what === "书名" ? "library.change_book" : "library.rename_person";
    await cutOff(page, name, act, { landed: false });
    await box.fill(what === "书名" ? "渡口" : "周安");
    await asking(page, "还没有存好");
    await act();
    await expect(notice(page).first()).toContainText(NOTHING);
    await expect(page.getByText(SAVED)).toHaveCount(0);
  });
}

/** 改成甲没写下，又改成乙写下了，两次都没有回话。`cut` 是每次都断开。 */
async function twice(
  page: Page,
  what: "书名" | "人名",
  cut: boolean,
): Promise<void> {
  await openStrict(page);
  if (what === "人名") await button(page, "给周安改名").click();
  const box = what === "书名" ? title(page) : newName(page);
  const act = () => (what === "书名" ? store(page) : rename(page));
  const name =
    what === "书名" ? "library.change_book" : "library.rename_person";
  for (const [to, landed] of [
    ["甲", false],
    ["乙", true],
  ] as const) {
    await box.fill(to);
    if (cut) await cutOff(page, name, act, { landed });
    else {
      await unsureOnce(page, name, landed);
      await act();
    }
    await expect(button(page, "查一下结果")).toHaveCount(landed ? 2 : 1);
  }
  await lookFirst(page);
}

for (const cut of [true, false]) {
  const how = cut ? "两次都断开" : "服务没断";
  test(`书名改甲没写下、改乙写下了，${how}：查较早的甲，说乙存好了`, async ({
    page,
  }) => {
    await twice(page, "书名", cut);
    await button(page, "查一下结果").last().click();
    await expect(
      page.getByText("早先那次没有存上，后来那次存好了"),
    ).toBeVisible();
    await expect(page.getByText("刚才那次没有存上")).toHaveCount(0);
    await expect(button(page, "放弃修改")).toHaveCount(0);
    await expect(button(page, "查一下结果")).toHaveCount(0);
    await expect(title(page)).toHaveValue("乙");
    expect(await count(page, "library.change_book")).toBe(2);
    await closes(page);
  });
}

test("人名改甲没写下、改乙写下了，服务没断：查较早的甲，说乙存好了", async ({
  page,
}) => {
  await twice(page, "人名", false);
  await button(page, "查一下结果").last().click();
  await expect(
    page.getByText("名字没有改成“甲”，后来改的“乙”存好了"),
  ).toBeVisible();
  await expect(page.getByText("还是乙")).toHaveCount(0);
  await expect(newName(page)).toHaveCount(0);
  await expect(button(page, "查一下结果")).toHaveCount(0);
  expect(await count(page, "library.rename_person")).toBe(2);
  await closes(page);
});

test("人名改甲没写下、改乙写下了，两次都断开：重连读到乙，框和两条提示一起收", async ({
  page,
}) => {
  await openStrict(page);
  await startName(page, "甲");
  await cutOff(page, "library.rename_person", () => rename(page), {
    landed: false,
  });
  await newName(page).fill("乙");
  await cutOff(page, "library.rename_person", () => rename(page));
  await expect(newName(page)).toHaveCount(0);
  await expect(nameOf(page)).toHaveText("乙");
  await expect(button(page, "查一下结果")).toHaveCount(0);
  await expect(page.getByText("还是乙")).toHaveCount(0);
  await closes(page);
});

test("改甲没写下、改乙写下了，又填了丙：查较早的甲，乙算存好，丙留着", async ({
  page,
}) => {
  await twice(page, "人名", false);
  await newName(page).fill("丙");
  await button(page, "查一下结果").last().click();
  await expect(
    page.getByText("名字没有改成“甲”，后来改的“乙”存好了"),
  ).toContainText("你又填的还在");
  await expect(newName(page)).toHaveValue("丙");
  await asking(page, "乙的新名字还没有存好");
});

for (const what of ["书名", "人名"] as const) {
  test(`${what}改甲、填回原来的又交，两次都没写下：查较早的甲，不说后来那次存好了`, async ({
    page,
  }) => {
    await openStrict(page);
    const name =
      what === "书名" ? "library.change_book" : "library.rename_person";
    const box = what === "书名" ? title(page) : newName(page);
    const act = () => (what === "书名" ? store(page) : rename(page));
    let seen = 0;
    if (what === "人名") await startName(page, "甲");
    for (const to of ["甲", what === "书名" ? "渡口" : "周安"]) {
      await box.fill(to);
      await unsureOnce(page, name);
      await act();
      seen += 1;
      await expect(button(page, "查一下结果")).toHaveCount(seen);
    }
    await lookFirst(page);
    await button(page, "查一下结果").last().click();
    await expect(
      page.getByText(
        what === "书名" ? "早先那次没有存上" : "名字没有改成“甲”，还是周安",
      ),
    ).toBeVisible();
    await expect(page.getByText("存好了")).toHaveCount(0);
    // 头一次的可能还在路上，仍算没定。
    await asking(page, "还没有存好");
  });
}

test("书名改甲、改乙都没写下：查较早的甲，说的是早先那次", async ({ page }) => {
  await openStrict(page);
  for (const to of ["甲", "乙"]) {
    await title(page).fill(to);
    await cutOff(page, "library.change_book", () => store(page), {
      landed: false,
    });
  }
  await expect(button(page, "查一下结果")).toHaveCount(2);
  await lookFirst(page);
  await button(page, "查一下结果").last().click();
  await expect(page.getByText("早先那次没有存上。你填的还在")).toBeVisible();
  await lookFirst(page);
  await button(page, "查一下结果").click();
  await expect(page.getByText("刚才那次没有存上。你填的还在")).toBeVisible();
  await expect(title(page)).toHaveValue("乙");
});

test("改甲没写下，后来填的乙没交过、库里正好是乙：查甲，说和你填的一样", async ({
  page,
}) => {
  await openStrict(page);
  await title(page).fill("甲");
  await cutOff(page, "library.change_book", () => store(page), {
    landed: false,
  });
  await title(page).fill("乙");
  await elsewhere(page, { title: "乙" });
  await check(page);
  await expect(page.getByText("书库里已经和你填的一样了")).toBeVisible();
  await expect(button(page, "放弃修改")).toHaveCount(0);
  await closes(page);
});

test("人名改甲没写下，后来填的乙没交过、库里正好是乙：查甲，说和你填的一样", async ({
  page,
}) => {
  await openStrict(page);
  await startName(page, "甲");
  await cutOff(page, "library.rename_person", () => rename(page), {
    landed: false,
  });
  await newName(page).fill("乙");
  await page.evaluate(() => {
    const { people } = window as unknown as { people: Person[] };
    people[0]!.name = "乙";
    window.fake.change("catalog", null, false);
  });
  await check(page);
  await expect(page.getByText("名字没有改成“甲”")).toContainText(
    "和你填的一样",
  );
  await expect(newName(page)).toHaveCount(0);
  await closes(page);
});

test("正摆着“查一下结果”就点关窗，再说先不关：那条还在", async ({ page }) => {
  await openStrict(page);
  await title(page).fill("甲");
  await cutOff(page, "library.change_book", () => store(page), {
    landed: false,
  });
  await expect(button(page, "查一下结果")).toBeVisible();
  await close(page);
  await expect(button(page, "先不关")).toBeVisible();
  await expect(button(page, "查一下结果")).toBeVisible();
  await button(page, "先不关").click();
  await expect(button(page, "查一下结果")).toBeVisible();
});

test("正问着关窗，书库打不开了：问话还在，不给盖掉", async ({ page }) => {
  await openStrict(page);
  await title(page).fill("甲");
  await asking(page, "书目资料还没有存好");
  await page.evaluate(() => {
    const { fake } = window;
    fake.data = { data: "unavailable", unlisted: null };
    fake.on("library.books", () => {
      throw window.failure({
        code: "STORAGE_FAILED",
        reason: { kind: "in_use" },
      });
    });
    fake.disconnect();
  });
  await expect
    .poll(() => page.evaluate(() => window.app.operations.system.value?.data))
    .toBe("unavailable");
  await settle(page);
  await expect(button(page, "先不关")).toBeVisible();
  await expect(notice(page)).toContainText("书目资料还没有存好");
});

test("新建没建成：说得出填的还在", async ({ page }) => {
  await openLibrary(page, writable);
  await page.evaluate(creatable);
  await button(page, "新建一本书").click();
  await title(page).fill("甲");
  await hold(page, "library.create_book");
  await button(page, "建这本书").click();
  await expect.poll(() => count(page, "library.create_book")).toBe(1);
  await page.evaluate(() => window.fake.disconnect());
  await button(page, "查一下现在的情况").click();
  await expect(notice(page)).toContainText("《甲》没有建成");
  await expect(notice(page)).toContainText("你填的还在");
  await expect(title(page)).toHaveValue("甲");
});
