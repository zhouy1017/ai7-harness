// 书目页上填着、还没有存的字：页面拆掉、回话晚到、没写成，都不能没了。

import { expect, type Page, test } from "@playwright/test";
import {
  answers,
  button,
  close,
  cutOff,
  DETAILS,
  infoOf,
  notice,
  openLibrary,
  remove,
  retitleUnsaved,
  sent,
  writable,
} from "./open";

const title = (page: Page) => page.getByLabel("书名");
const newName = (page: Page) => page.getByLabel("新名字");
const count = async (page: Page, name: string) =>
  (await sent(page, name)).length;

/** 打开渡口的书目，给周安改名，填好新名字。 */
async function rename(page: Page, to: string): Promise<void> {
  await openLibrary(page, writable);
  await button(page, "《渡口》的书目").click();
  await button(page, "给周安改名").click();
  await newName(page).fill(to);
}

/** 点关闭，问的话里有这几样，窗口没有关。 */
async function asksAbout(page: Page, ...words: string[]): Promise<void> {
  const before = await page.evaluate(() => window.fake.closeAnswers.length);
  await close(page);
  await expect
    .poll(() => page.evaluate(() => window.fake.closeAnswers.length))
    .toBe(before + 1);
  for (const one of words) await expect(notice(page)).toContainText(one);
  expect(await page.evaluate(() => window.fake.closeAnswers.at(-1))).toBe(
    false,
  );
}

const nothingWritten = (
  page: Page,
  name: "library.rename_person" | "library.shelve_book",
) =>
  page.evaluate(
    (name) =>
      window.fake.on(name, () => {
        throw window.failure({
          code: "STORAGE_FAILED",
          reason: { kind: "nothing_written" },
        });
      }),
    name,
  );

test("删书交出去以后填不了；没删成，填得了；删掉了，回书库", async ({
  page,
}) => {
  await openLibrary(page, writable);
  await nothingWritten(page, "library.shelve_book");
  await page.evaluate(() => window.fake.hold("library.shelve_book"));
  await remove(page);
  await button(page, "确认删掉").click();
  await expect(title(page)).toBeDisabled();
  await expect(page.getByLabel("姓名")).toBeDisabled();
  await expect(button(page, "给周安改名")).toBeDisabled();
  await expect(button(page, "确认删掉")).toBeDisabled();
  await expect(button(page, "不删了")).toBeDisabled();
  await page.evaluate(() => window.fake.release("library.shelve_book"));
  await expect(title(page)).toBeEnabled();
  await title(page).fill("渡口故人");
  await asksAbout(page, DETAILS);
});

test("删书断开了，还不知道删掉没有：先填不了；说不删了才接着填", async ({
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
  await expect(button(page, "查一下结果")).toBeVisible();
  await expect(title(page)).toBeDisabled();
  await button(page, "不删了").click();
  await expect(title(page)).toBeEnabled();
  await title(page).fill("渡口故人");
  await expect(button(page, "存好修改")).toBeEnabled();
});

test("人名没改成：字留着，点关闭要问", async ({ page }) => {
  await rename(page, "周平");
  await nothingWritten(page, "library.rename_person");
  await button(page, "改名").click();
  await expect(page.getByText("名字没有改成")).toBeVisible();
  await expect(newName(page)).toHaveValue("周平");
  await asksAbout(page, "周安的新名字还没有存好");
});

test("改名甲还没回话又填了乙：甲成了，乙留着，点关闭要问", async ({ page }) => {
  await rename(page, "甲");
  await page.evaluate(() => window.fake.hold("library.rename_person"));
  await button(page, "改名").click();
  await expect.poll(() => count(page, "library.rename_person")).toBe(1);
  await newName(page).fill("乙");
  const reads = await count(page, "library.book");
  await page.evaluate(() => window.fake.release("library.rename_person"));
  await expect.poll(() => count(page, "library.book")).toBeGreaterThan(reads);
  await expect(newName(page)).toHaveValue("乙");
  await asksAbout(page, "甲的新名字还没有存好");
});

test("改名途中先改了书名：改名点不动，不收框；两样都存得上", async ({
  page,
}) => {
  await rename(page, "周平");
  await title(page).fill("渡口故人");
  await expect(button(page, "改名")).toBeDisabled();
  await expect(newName(page)).toHaveValue("周平");
  await asksAbout(page, "周安的新名字", DETAILS);
  await button(page, "先不关").click();
  await button(page, "存好修改").click();
  await expect(button(page, "改名")).toBeEnabled();
  await expect(newName(page)).toHaveValue("周平");
  await button(page, "改名").click();
  await expect(newName(page)).toHaveCount(0);
  expect(await sent(page, "library.rename_person")).toMatchObject([
    { name: "周平" },
  ]);
});

test("改名断线没落库，又存成了书名：改名的“查一下结果”还在，点了才有着落", async ({
  page,
}) => {
  await rename(page, "周平");
  await cutOff(
    page,
    "library.rename_person",
    () => button(page, "改名").click(),
    { landed: false },
  );
  await expect(notice(page)).toContainText("还不知道人名改成“周平”了没有");
  await title(page).fill("渡口故人");
  await button(page, "存好修改").click();
  await expect.poll(() => infoOf(page, 1)).toMatchObject({ title: "渡口故人" });
  await expect(button(page, "放弃修改")).toHaveCount(0);
  await expect(notice(page)).toContainText("还不知道人名改成“周平”了没有");
  await expect(newName(page)).toHaveValue("周平");
  await button(page, "查一下结果").click();
  await expect(newName(page)).toHaveCount(0);
  await expect(notice(page)).toBeHidden();
});

for (const data of ["restore_only", "unavailable"] as const) {
  test(`断线重连后书库是 ${data}：点关闭要问；好了以后字都在`, async ({
    page,
  }) => {
    await rename(page, "周平");
    await title(page).fill("渡口故人");
    const restart = async (data: "ready" | "restore_only" | "unavailable") => {
      await page.evaluate((data) => {
        window.fake.data = { data, unlisted: null };
        window.fake.disconnect();
      }, data);
      await expect
        .poll(() =>
          page.evaluate(() => window.app.operations.system.value?.data),
        )
        .toBe(data);
    };
    await restart(data);
    await expect(title(page)).toBeHidden();
    await asksAbout(page, DETAILS, "周安的新名字", "书库现在打不开");
    // 这时没有地方可以接着填。
    await expect(button(page, "回去接着填")).toHaveCount(0);
    await button(page, "先不关").click();
    await restart("ready");
    await expect(title(page)).toHaveValue("渡口故人");
    await expect(newName(page)).toHaveValue("周平");
    await button(page, "存好修改").click();
    await expect
      .poll(() => infoOf(page, 1))
      .toMatchObject({ title: "渡口故人" });
  });
}

test("书库换过一份，版本号碰巧一样：先对一遍，不盖掉别处的字", async ({
  page,
}) => {
  await retitleUnsaved(page);
  await page.evaluate(() => {
    const { summary } = window.fake.books[1]!;
    summary.info = { ...summary.info, number: "恢复回来的书号" };
    window.fake.disconnect();
  });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const link = window.app.link.value;
        return link.state === "ready" && link.epoch;
      }),
    )
    .toBe("epoch-2");
  await button(page, "存好修改").click();
  await expect(page.getByText("这几栏在别处变过：本社书号")).toBeVisible();
  await expect(page.getByLabel("本社书号")).toHaveValue("恢复回来的书号");
  await expect(title(page)).toHaveValue("渡口故人");
  expect(await sent(page, "library.change_book")).toEqual([]);
});

/** 新建照真服务的样子应：书架上多一本，读得到。 */
function creatable() {
  window.fake.on("library.create_book", ({ book, info }) => {
    const made = structuredClone(window.fake.books[1]!);
    Object.assign(made.summary, { id: book, info, paragraphs: 0 });
    window.fake.books.push(made);
  });
  window.fake.on("library.book", ({ book }) => {
    const made = window.fake.books.find(({ summary }) => summary.id === book);
    if (!made) {
      throw window.failure({
        code: "NOT_FOUND",
        reason: { kind: "book" },
      });
    }
    return { summary: made.summary, people: [], credits: null, created_at: 0 };
  });
}

test("新建甲还没回话又填成乙：甲建好了，乙留着，接着能存", async ({ page }) => {
  await openLibrary(page, writable);
  await page.evaluate(creatable);
  await button(page, "新建一本书").click();
  await title(page).fill("甲");
  await page.evaluate(() => window.fake.hold("library.create_book"));
  await button(page, "建这本书").click();
  await expect.poll(() => count(page, "library.create_book")).toBe(1);
  await title(page).fill("乙");
  await page.evaluate(() => window.fake.release("library.create_book"));
  await expect(page.getByRole("heading", { name: "《甲》" })).toBeVisible();
  await expect(title(page)).toHaveValue("乙");
  await asksAbout(page, "《甲》的书目资料还没有存好");
  await button(page, "先不关").click();
  await button(page, "存好修改").click();
  await expect.poll(() => infoOf(page, 2)).toMatchObject({ title: "乙" });
  // 再新建一本，是空的另一本。
  await button(page, "返回书库").click();
  await button(page, "新建一本书").click();
  await expect(title(page)).toHaveValue("");
});

test("新建断开，查到建好了：断开后又填的也留着", async ({ page }) => {
  await openLibrary(page, writable);
  await page.evaluate(creatable);
  await button(page, "新建一本书").click();
  await title(page).fill("甲");
  await page.evaluate(() =>
    window.fake.hold("library.create_book", { answered: true }),
  );
  await button(page, "建这本书").click();
  await expect.poll(() => count(page, "library.create_book")).toBe(1);
  await page.evaluate(() => window.fake.disconnect());
  await expect(button(page, "查一下现在的情况")).toBeVisible();
  await title(page).fill("乙");
  await button(page, "查一下现在的情况").click();
  await expect(page.getByRole("heading", { name: "《甲》" })).toBeVisible();
  await expect(title(page)).toHaveValue("乙");
});

test("存甲时别处变过，重读途中又填了乙：最后存下的是乙", async ({ page }) => {
  await retitleUnsaved(page);
  await page.evaluate(() => {
    let stale = true;
    window.fake.on("library.change_book", ({ info }) => {
      if (stale) {
        stale = false;
        window.fake.hold("library.book");
        throw window.failure(
          {
            code: "EDIT_STALE",
            reason: {
              kind: "catalog_changed",
              base: 1 as never,
              current: 2 as never,
            },
          },
          { next: "refresh_compare" },
        );
      }
      window.fake.books[1]!.summary.info = info;
      window.fake.change("catalog", null, false);
    });
  });
  const reads = await count(page, "library.book");
  await button(page, "存好修改").click();
  await expect.poll(() => count(page, "library.book")).toBeGreaterThan(reads);
  await title(page).fill("乙");
  await page.evaluate(() => window.fake.release("library.book"));
  await expect.poll(() => infoOf(page, 1)).toMatchObject({ title: "乙" });
  await expect(title(page)).toHaveValue("乙");
  await expect(button(page, "放弃修改")).toHaveCount(0);
  expect(await sent(page, "library.change_book")).toMatchObject([
    { info: { title: "渡口故人" } },
    { info: { title: "乙" } },
  ]);
});

test("重读途中点了放弃修改：不再替编辑存", async ({ page }) => {
  await retitleUnsaved(page);
  await page.evaluate(() =>
    window.fake.on("library.change_book", () => {
      window.fake.hold("library.book");
      throw window.failure(
        {
          code: "EDIT_STALE",
          reason: {
            kind: "catalog_changed",
            base: 1 as never,
            current: 2 as never,
          },
        },
        { next: "refresh_compare" },
      );
    }),
  );
  const reads = await count(page, "library.book");
  await button(page, "存好修改").click();
  await expect.poll(() => count(page, "library.book")).toBeGreaterThan(reads);
  await button(page, "放弃修改").click();
  await page.evaluate(() => window.fake.release("library.book"));
  await expect(title(page)).toHaveValue("渡口");
  await page.waitForTimeout(200);
  expect(await count(page, "library.change_book")).toBe(1);
  await close(page);
  await answers(page, [true]);
});

test("要添的人只填了名字没有点添：点关闭、返回书库都要问", async ({ page }) => {
  await openLibrary(page, writable);
  await button(page, "《渡口》的书目").click();
  await page.getByLabel("姓名").fill("李平");
  await asksAbout(page, "要添的人“李平”还没有存好");
  await button(page, "回去接着填").click();
  await button(page, "返回书库").click();
  await expect(notice(page)).toContainText("要添的人“李平”");
  // 是名单里的哪一位要编辑点，替他存不了。
  await button(page, "存好再回去").click();
  await expect(notice(page)).toContainText("“李平”还没有添进名单");
  await expect(page.getByLabel("姓名")).toHaveValue("李平");
  await button(page, "新添一位叫李平的人").click();
  await expect(page.getByLabel("姓名")).toHaveValue("");
  await asksAbout(page, DETAILS);
  await expect(notice(page)).not.toContainText("要添的人");
});

// 下面几条的假服务严格核“看到的是哪一版”，和真服务一样；写下一次，版本加一。

/** 渡口的名单在 `window.people`，换库时直接改。 */
function strict() {
  const { fake } = window;
  const people = [
    { person: "p1", name: "周安", role: "author" },
    { person: "p2", name: "李平", role: "editor" },
  ];
  const all = window as unknown as { people: typeof people };
  all.people = people;
  const landed = (base: unknown, write: () => void) => {
    const current = fake.version("catalog", null);
    if (base !== current) {
      throw window.failure(
        {
          code: "EDIT_STALE",
          reason: {
            kind: "catalog_changed",
            base: base as never,
            current: current as never,
          },
        },
        { next: "refresh_compare" },
      );
    }
    write();
    fake.change("catalog", null, false);
  };
  const of = (book: string) =>
    fake.books.find(({ summary }) => summary.id === book)!.summary;
  fake.on("library.book", ({ book }) => ({
    summary: structuredClone(of(book)),
    people: structuredClone(all.people) as never,
    credits: null,
    created_at: 0,
  }));
  fake.on("library.change_book", ({ base, book, info }) =>
    landed(base, () => (of(book).info = info)),
  );
  fake.on("library.rename_person", ({ base, person, name }) =>
    landed(base, () => {
      for (const one of all.people) if (one.person === person) one.name = name;
    }),
  );
  fake.on("library.shelve_book", ({ base }) => landed(base, () => {}));
}

type Person = { person: string; name: string; role: string };
const peopleNow = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { people: Person[] }).people.map(({ name }) => name),
  );

async function openStrict(page: Page): Promise<void> {
  await openLibrary(page, writable);
  await page.evaluate(strict);
  await button(page, "《渡口》的书目").click();
  await expect(title(page)).toHaveValue("渡口");
}

/** 换上恢复回来的库：书号、第一个人的名字不一样，版本号碰巧没变。等接上新的进程。 */
async function swap(
  page: Page,
  { number, name = "周安" }: { number?: string; name?: string },
): Promise<void> {
  await page.evaluate(
    ([number, name]) => {
      const { summary } = window.fake.books[1]!;
      if (number) summary.info = { ...summary.info, number };
      (window as unknown as { people: Person[] }).people[0]!.name = name!;
      window.fake.disconnect();
    },
    [number, name],
  );
  await expect
    .poll(() =>
      page.evaluate(() => {
        const link = window.app.link.value;
        return link.state === "ready" && link.epoch;
      }),
    )
    .toBe("epoch-2");
}

const hold = (
  page: Page,
  name: Parameters<typeof window.fake.hold>[0],
  answered = false,
) =>
  page.evaluate(([name, answered]) => window.fake.hold(name, { answered }), [
    name,
    answered,
  ] as const);
const release = (page: Page, name: Parameters<typeof window.fake.release>[0]) =>
  page.evaluate((name) => window.fake.release(name), name);
/** 发完这一下，等它该做的都做了。 */
const settle = (page: Page) => page.waitForTimeout(300);

test("换库同版号，旧的一份还摆着时改书名就存：先对一遍，书号还在", async ({
  page,
}) => {
  await openStrict(page);
  await hold(page, "library.book");
  await swap(page, { number: "恢复回来的书号" });
  await title(page).fill("渡口故人");
  await button(page, "存好修改").click();
  await settle(page);
  await release(page, "library.book");
  await expect(page.getByText("这几栏在别处变过：本社书号")).toBeVisible();
  await expect(title(page)).toHaveValue("渡口故人");
  expect(await count(page, "library.change_book")).toBe(0);
  expect(await infoOf(page, 1)).toMatchObject({ number: "恢复回来的书号" });
  // 看过了再存，两样都在。
  await button(page, "存好修改").click();
  await expect
    .poll(() => infoOf(page, 1))
    .toMatchObject({
      title: "渡口故人",
      number: "恢复回来的书号",
    });
});

test("存书目没落库就断开，换库同版号，点查一下结果：不重发，书号还在", async ({
  page,
}) => {
  await openStrict(page);
  await hold(page, "library.change_book");
  await title(page).fill("渡口故人");
  await button(page, "存好修改").click();
  await expect.poll(() => count(page, "library.change_book")).toBe(1);
  await swap(page, { number: "恢复回来的书号" });
  await release(page, "library.change_book");
  await button(page, "查一下结果").click();
  await expect(page.getByText("这几栏在别处变过：本社书号")).toBeVisible();
  await expect(title(page)).toHaveValue("渡口故人");
  await expect(notice(page)).toBeHidden();
  expect(await count(page, "library.change_book")).toBe(1);
  expect(await infoOf(page, 1)).toEqual({
    ...(await infoOf(page, 1)),
    title: "渡口",
    number: "恢复回来的书号",
  });
});

test("换库同版号，那个人改过名：旧的一份还摆着时改名、断开后查结果，都先对一遍", async ({
  page,
}) => {
  await openStrict(page);
  await button(page, "给周安改名").click();
  await newName(page).fill("周平");
  await hold(page, "library.rename_person");
  await button(page, "改名").click();
  await expect.poll(() => count(page, "library.rename_person")).toBe(1);
  await hold(page, "library.book");
  await swap(page, { name: "周静" });
  await release(page, "library.rename_person");
  await button(page, "查一下结果").click();
  await settle(page);
  await release(page, "library.book");
  await expect(page.getByText("现在叫周静")).toBeVisible();
  await expect(newName(page)).toHaveValue("周平");
  await expect(notice(page)).toBeHidden();
  expect(await count(page, "library.rename_person")).toBe(1);
  expect(await peopleNow(page)).toEqual(["周静", "李平"]);
  await button(page, "改名").click();
  await expect.poll(() => peopleNow(page)).toEqual(["周平", "李平"]);
});

test("换库同版号，旧的一份还摆着时点改名：先对一遍，不盖掉恢复回来的名字", async ({
  page,
}) => {
  await openStrict(page);
  await button(page, "给周安改名").click();
  await newName(page).fill("周平");
  await hold(page, "library.book");
  await swap(page, { name: "周静" });
  await button(page, "改名").click();
  await settle(page);
  await release(page, "library.book");
  await expect(page.getByText("现在叫周静")).toBeVisible();
  await expect(newName(page)).toHaveValue("周平");
  expect(await count(page, "library.rename_person")).toBe(0);
});

test("删书没落库就断开，换库同版号，点查一下结果：不是原来那一份，不删", async ({
  page,
}) => {
  await openStrict(page);
  await button(page, "删掉这本书").click();
  await hold(page, "library.shelve_book");
  await button(page, "确认删掉").click();
  await expect.poll(() => count(page, "library.shelve_book")).toBe(1);
  await swap(page, { number: "恢复回来的书号" });
  await release(page, "library.shelve_book");
  await button(page, "查一下结果").click();
  await expect(notice(page)).toContainText("没有删");
  expect(await count(page, "library.shelve_book")).toBe(1);
  await expect(title(page)).toBeEnabled();
});

test("书名改成甲已经写下、回执没到，又填回原名：不算没改过；存得回去", async ({
  page,
}) => {
  await openStrict(page);
  await hold(page, "library.change_book", true);
  await title(page).fill("甲");
  await button(page, "存好修改").click();
  await expect.poll(() => count(page, "library.change_book")).toBe(1);
  await title(page).fill("渡口");
  await asksAbout(page, "《渡口》的书目资料还没有存好");
  await button(page, "先不关").click();
  await button(page, "返回书库").click();
  await expect(notice(page)).toContainText("书目资料还没有存好");
  await button(page, "先不回去").click();
  await release(page, "library.change_book");
  await expect(page.getByRole("heading", { name: "《甲》" })).toBeVisible();
  await expect(title(page)).toHaveValue("渡口");
  await button(page, "存好修改").click();
  await expect.poll(() => infoOf(page, 1)).toMatchObject({ title: "渡口" });
  await expect(button(page, "放弃修改")).toHaveCount(0);
  await close(page);
  await expect
    .poll(() => page.evaluate(() => window.fake.closeAnswers.at(-1)))
    .toBe(true);
});

test("人名改成甲已经写下、回执没到，又填回原名：不算没改过；改得回去", async ({
  page,
}) => {
  await openStrict(page);
  await button(page, "给周安改名").click();
  await newName(page).fill("甲");
  await hold(page, "library.rename_person", true);
  await button(page, "改名").click();
  await expect.poll(() => count(page, "library.rename_person")).toBe(1);
  await newName(page).fill("周安");
  await asksAbout(page, "周安的新名字还没有存好");
  await button(page, "先不关").click();
  await release(page, "library.rename_person");
  await expect(button(page, "改名")).toBeEnabled();
  await expect(newName(page)).toHaveValue("周安");
  await asksAbout(page, "甲的新名字还没有存好");
  await button(page, "先不关").click();
  await button(page, "改名").click();
  await expect.poll(() => peopleNow(page)).toEqual(["周安", "李平"]);
  await expect(newName(page)).toHaveCount(0);
});

test("名单里换成了同名的另一个人：新名字还看得见，关窗要问，不套给那个人", async ({
  page,
}) => {
  await openStrict(page);
  await button(page, "给周安改名").click();
  await newName(page).fill("周平");
  await close(page);
  await expect(notice(page)).toContainText("周安的新名字还没有存好");
  await page.evaluate(() => {
    const all = window as unknown as { people: Person[] };
    all.people = all.people.map((one) =>
      one.person === "p1" ? { ...one, person: "p9" } : one,
    );
    window.fake.change("catalog", null);
  });
  await expect(page.getByText("周安已经不在名单里了")).toBeVisible();
  await expect(newName(page)).toHaveValue("周平");
  await expect(newName(page)).toHaveAttribute("readonly");
  await expect(button(page, "改名")).toHaveCount(0);
  await expect(notice(page)).toContainText("周安的新名字还没有存好");
  await button(page, "先不关").click();
  await button(page, "返回书库").click();
  await button(page, "存好再回去").click();
  await expect(notice(page)).toContainText("“周平”存不进去");
  await expect(newName(page)).toHaveValue("周平");
  expect(await count(page, "library.rename_person")).toBe(0);
  await button(page, "不要这个名字").click();
  await expect(newName(page)).toHaveCount(0);
  await button(page, "给周安改名").click();
  await expect(newName(page)).toHaveValue("周安");
  await close(page);
  await expect
    .poll(() => page.evaluate(() => window.fake.closeAnswers.at(-1)))
    .toBe(true);
});

test("重读途中放弃了又填另一稿：早先那次保存作废，不把后填的交出去", async ({
  page,
}) => {
  await openStrict(page);
  await title(page).fill("渡口故人");
  await page.evaluate(() => window.fake.change("catalog", null, false));
  await hold(page, "library.book");
  const reads = await count(page, "library.book");
  await button(page, "存好修改").click();
  await expect.poll(() => count(page, "library.book")).toBeGreaterThan(reads);
  await button(page, "放弃修改").click();
  await title(page).fill("另一稿");
  await release(page, "library.book");
  await settle(page);
  expect(await count(page, "library.change_book")).toBe(1);
  expect(await infoOf(page, 1)).toMatchObject({ title: "渡口" });
  await expect(title(page)).toHaveValue("另一稿");
  await asksAbout(page, DETAILS);
  await button(page, "先不关").click();
  await button(page, "存好修改").click();
  await expect.poll(() => infoOf(page, 1)).toMatchObject({ title: "另一稿" });
});

test("存好再回去的途中不改了、又开一次改名：不替他改，也不走", async ({
  page,
}) => {
  await openStrict(page);
  await button(page, "给周安改名").click();
  await newName(page).fill("甲");
  await button(page, "返回书库").click();
  await hold(page, "library.book");
  const reads = await count(page, "library.book");
  await button(page, "存好再回去").click();
  await expect.poll(() => count(page, "library.book")).toBeGreaterThan(reads);
  await button(page, "不改了").click();
  await button(page, "给周安改名").click();
  await newName(page).fill("乙");
  await release(page, "library.book");
  await settle(page);
  expect(await count(page, "library.rename_person")).toBe(0);
  expect(await peopleNow(page)).toEqual(["周安", "李平"]);
  await expect(newName(page)).toHaveValue("乙");
  await asksAbout(page, "周安的新名字还没有存好");
});

for (const [what, drop] of [
  ["书名", "放弃修改"],
  ["人名", "不改了"],
] as const) {
  test(`改了${what}，问着关窗时点“${drop}”：不说都存好了`, async ({ page }) => {
    await openStrict(page);
    if (what === "书名") await title(page).fill("渡口故人");
    else {
      await button(page, "给周安改名").click();
      await newName(page).fill("周平");
    }
    await asksAbout(page, "还没有存好");
    await button(page, drop).click();
    await expect(notice(page)).toContainText("窗口先没有关");
    await expect(notice(page)).toContainText("没有要存的了");
    await expect(notice(page)).not.toContainText("存好了");
    await button(page, "关闭窗口").click();
    await expect
      .poll(() => page.evaluate(() => window.fake.closeAnswers.at(-1)))
      .toBe(true);
    expect(await count(page, "library.change_book")).toBe(0);
  });
}

test("同一个人改甲、改乙都没有回话：查较早的甲，只收甲那一条", async ({
  page,
}) => {
  await openStrict(page);
  await button(page, "给周安改名").click();
  const doubtOf = (name: string) =>
    notice(page).locator(":scope > *", { hasText: `“${name}”` });
  for (const name of ["甲", "乙"]) {
    await newName(page).fill(name);
    await cutOff(
      page,
      "library.rename_person",
      () => button(page, "改名").click(),
      { landed: false },
    );
    await expect(doubtOf(name)).toBeVisible();
  }
  await expect(doubtOf("甲")).toBeVisible();
  await doubtOf("甲").getByRole("button", { name: "查一下结果" }).click();
  await expect(doubtOf("甲")).toHaveCount(0);
  await expect.poll(() => peopleNow(page)).toEqual(["甲", "李平"]);
  await settle(page);
  await expect(doubtOf("乙")).toBeVisible();
  await expect(newName(page)).toHaveValue("乙");
  await asksAbout(page, "甲的新名字还没有存好");
});

test("断开没存上，别处又动过，后来又填了：查一下结果只说没存上，不顺手交后填的", async ({
  page,
}) => {
  await openStrict(page);
  await title(page).fill("甲");
  await cutOff(
    page,
    "library.change_book",
    () => button(page, "存好修改").click(),
    { landed: false },
  );
  await title(page).fill("乙");
  await page.evaluate(() => window.fake.change("catalog", null, false));
  await button(page, "查一下结果").click();
  await expect(page.getByText("刚才那次没有存上")).toBeVisible();
  await settle(page);
  expect(await sent(page, "library.change_book")).toMatchObject([
    { info: { title: "甲" } },
    { info: { title: "甲" } },
  ]);
  expect(await infoOf(page, 1)).toMatchObject({ title: "渡口" });
  await expect(title(page)).toHaveValue("乙");
  await button(page, "存好修改").click();
  await expect.poll(() => infoOf(page, 1)).toMatchObject({ title: "乙" });
});

test("存好再回去正等着人名，放弃了书目又填另一稿：不替他存，也不走", async ({
  page,
}) => {
  await openStrict(page);
  await button(page, "给周安改名").click();
  await newName(page).fill("周平");
  await hold(page, "library.rename_person");
  await button(page, "改名").click();
  await expect.poll(() => count(page, "library.rename_person")).toBe(1);
  await title(page).fill("渡口故人");
  await button(page, "返回书库").click();
  await button(page, "存好再回去").click();
  await button(page, "放弃修改").click();
  await title(page).fill("另一稿");
  await release(page, "library.rename_person");
  await expect.poll(() => peopleNow(page)).toEqual(["周平", "李平"]);
  await settle(page);
  expect(await count(page, "library.change_book")).toBe(0);
  await expect(title(page)).toHaveValue("另一稿");
});

test("新建交出去、已经写下，回执没到就清空了：关窗口要问", async ({ page }) => {
  await openLibrary(page, writable);
  await page.evaluate(creatable);
  await button(page, "新建一本书").click();
  await title(page).fill("甲");
  await hold(page, "library.create_book", true);
  await button(page, "建这本书").click();
  await expect.poll(() => count(page, "library.create_book")).toBe(1);
  await title(page).fill("");
  await asksAbout(page, "正要新建的那本书还没有存好");
});

test("恢复回来的库里没有这本书：存不了就说，填过的还看得见，说了不要才走", async ({
  page,
}) => {
  await openStrict(page);
  await button(page, "给周安改名").click();
  await newName(page).fill("周平");
  await title(page).fill("渡口故人");
  const restart = (data: "ready" | "restore_only") =>
    page.evaluate((data) => {
      window.fake.data = { data, unlisted: null };
      window.fake.on("library.book", () => {
        throw window.failure({ code: "NOT_FOUND", reason: { kind: "book" } });
      });
      window.fake.disconnect();
    }, data);
  await restart("restore_only");
  await expect(title(page)).toBeHidden();
  await restart("ready");
  await expect(title(page)).toHaveValue("渡口故人");
  await button(page, "存好修改").click();
  await expect(notice(page)).toContainText(/\S/);
  await settle(page);
  expect(await count(page, "library.change_book")).toBe(0);
  await expect(title(page)).toHaveValue("渡口故人");
  await expect(newName(page)).toHaveValue("周平");
  await button(page, "返回书库").click();
  await expect(notice(page)).toContainText(DETAILS);
  await button(page, "不要了，回书库").click();
  await expect(button(page, "新建一本书")).toBeVisible();
});
