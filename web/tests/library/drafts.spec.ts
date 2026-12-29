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
