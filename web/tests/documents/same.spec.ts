// 编辑看着的是哪一份，AI 就只在那一份上改。版号一样、内容在别处改过的，也不算同一份。

import { expect, type Page, test } from "@playwright/test";
import {
  button,
  calls,
  chat,
  main,
  open,
  openDoc,
  saved,
  say,
  started,
  talk,
  type,
  writes,
} from "./helpers";

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

/** 以前发出去过、结果不明的，要同意重发才开始。 */
const doubtful = () => {
  const { fake } = window;
  const sample = fake.reply("tasks.preview", "sent_before_and_unknown");
  fake.on("tasks.preview", () => ({ ...sample, review: null }));
  fake.on("tasks.start", ({ resend }) => {
    if (resend.length === 0) {
      throw fake.refusal("TASK_REFUSED", "resend_unconfirmed");
    }
  });
};
/** 别处在同一版上又改了几个字，这一页还不知道。 */
const retouch = (page: Page) =>
  page.evaluate(() =>
    window.server.retouched("press", "别处改的几个字。", false),
  );
const stopped = async (page: Page, starts: number) => {
  await expect(talk(page)).toContainText("在别处又改过");
  await expect(chat(page)).toHaveValue("短一点");
  expect(await calls(page, "tasks.start")).toHaveLength(starts);
};

test("发出去以前，同一版在别处改过：不替别处的存成一版，不开始，话留着", async ({
  page,
}) => {
  await open(page, doubtful);
  await openDoc(page, "新闻稿");
  await expect(main(page)).toContainText("第 2 版");
  await retouch(page);
  await say(page, "短一点");
  await stopped(page, 0);
  expect(await writes(page)).toEqual([]);
});

test("正要同意重发的时候，同一版在别处改过：点了开始也不开始，话留着", async ({
  page,
}) => {
  await open(page, doubtful);
  await openDoc(page, "新闻稿");
  await say(page, "短一点");
  const box = page.getByRole("dialog");
  await box.getByRole("checkbox").check();
  await retouch(page);
  await box.getByRole("button", { name: "开始" }).click();
  await stopped(page, 1);
  expect(await calls(page, "documents.save_version")).toEqual([]);
});

test("正要同意重发的时候别处改过，清单也重读到了：照旧不开始", async ({
  page,
}) => {
  await open(page, doubtful);
  await openDoc(page, "新闻稿");
  await say(page, "短一点");
  const box = page.getByRole("dialog");
  await box.getByRole("checkbox").check();
  await page.evaluate(() => window.server.retouched("press", "别处改的。"));
  await expect(main(page).getByLabel("导语的一段")).toHaveValue("别处改的。");
  await box.getByRole("button", { name: "开始" }).click();
  await stopped(page, 1);
});

test("手改先存成了一版，重读以前别处又在那一版上改过：停下，话留着", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await type(page, "手改");
  await expect(saved(page)).toHaveText("手改已自动保存，还没存成版本");
  await page.evaluate(() =>
    window.fake.hold("documents.save_version", { answered: true }),
  );
  await say(page, "短一点");
  await expect
    .poll(() => calls(page, "documents.save_version"))
    .toHaveLength(1);
  await retouch(page);
  await page.evaluate(() => window.fake.release("documents.save_version"));
  await stopped(page, 0);
  expect(await calls(page, "documents.save_version")).toHaveLength(1);
});

test("清单先到、正文还摆着旧的：编辑看着的是旧的，不开始", async ({ page }) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await expect(main(page).getByLabel("导语的一段")).toHaveValue(
    "新闻稿第二版。",
  );
  await page.evaluate(() => {
    window.fake.hold("documents.one");
    window.server.retouched("press", "别处改的几个字。");
  });
  const { edits } = await page.evaluate(
    () => window.server.doc("press").summary.at,
  );
  expect(edits).toBe(1);
  await page.waitForTimeout(300);
  await say(page, "短一点");
  await page.evaluate(() => window.fake.release("documents.one"));
  await stopped(page, 0);
});

test("自己手改、刚存上、还没停手就说：照常先存成一版再开始", async ({
  page,
}) => {
  await open(page);
  await openDoc(page, "新闻稿");
  await type(page, "头一回");
  await expect(saved(page)).toHaveText("手改已自动保存，还没存成版本");
  // 清单还没有重读，手里的已经又往前走了一次。
  await page.evaluate(() => window.fake.hold("documents.page"));
  await type(page, "第二回");
  await say(page, "短一点");
  expect(await started(page)).toMatchObject({
    base: { version: 3, edits: 0 },
  });
  await page.evaluate(() => window.fake.release("documents.page"));
  expect(
    await page.evaluate(() =>
      JSON.stringify(window.server.doc("press").versions[2]!.body),
    ),
  ).toContain("头一回第二回");
});

// ---- 同意重发，同意的是看到的那几次

const grow = () => {
  const { fake } = window;
  const sample = fake.reply("tasks.preview", "sent_before_and_unknown");
  const all = window as unknown as { grown: boolean };
  all.grown = false;
  fake.on("tasks.preview", () => {
    const later = { ...sample.unknown[0]!, attempt: "later-send" as never };
    const unknown = [...sample.unknown, ...(all.grown ? [later] : [])];
    return { ...sample, review: null, unknown };
  });
  fake.on("tasks.start", ({ resend }) => {
    if (resend.length === 0) {
      throw fake.refusal("TASK_REFUSED", "resend_unconfirmed");
    }
  });
};
const more = (page: Page) =>
  page.evaluate(() => {
    (window as unknown as { grown: boolean }).grown = true;
    window.fake.disconnect();
  });

test("勾了同意以后，结果不明的又多了一次：勾清掉，重新同意才开始", async ({
  page,
}) => {
  await open(page, grow);
  await openDoc(page, "新闻稿");
  await say(page, "短一点");
  const box = page.getByRole("dialog");
  const go = box.getByRole("button", { name: "开始" });
  const before = await page.evaluate(
    () =>
      window.fake.reply("tasks.preview", "sent_before_and_unknown").unknown
        .length,
  );
  await expect(box).toContainText(`以前发出去过 ${before} 次`);
  await expect(box).toContainText(`同意重发这 ${before} 次`);
  await box.getByRole("checkbox").check();
  await expect(go).toBeEnabled();
  await more(page);
  await expect(box.getByRole("checkbox")).not.toBeChecked();
  await expect(box).toContainText(`同意重发这 ${before + 1} 次`);
  await expect(go).toBeDisabled();
  expect(await calls(page, "tasks.start")).toHaveLength(1);
  await box.getByRole("checkbox").check();
  await go.click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(2);
  const again = (await calls(page, "tasks.start"))[1]!.params["resend"];
  expect(again).toContain("later-send");
});

test("“新建”里勾了同意，换了写哪一种、多了一次不明的：都要重新同意", async ({
  page,
}) => {
  await open(page, grow);
  await button(page, "新建").click();
  const box = page.getByRole("dialog", { name: "新建文档" });
  const agree = box.getByRole("checkbox");
  const go = box.getByRole("button", { name: "开始写" });
  await agree.check();
  await expect(go).toBeEnabled();
  await box.getByRole("radio", { name: "书讯" }).check();
  await expect(agree).toBeVisible();
  await expect(agree).not.toBeChecked();
  await expect(go).toBeDisabled();
  await agree.check();
  await more(page);
  await expect(agree).not.toBeChecked();
  await expect(go).toBeDisabled();
  expect(await calls(page, "tasks.start")).toEqual([]);
});

test("“新建”里勾了同意，再改给谁看、改要求：同意的还是那几次，不清勾，编号随开始一起交", async ({
  page,
}) => {
  await open(page, grow);
  await button(page, "新建").click();
  const box = page.getByRole("dialog", { name: "新建文档" });
  const agree = box.getByRole("checkbox");
  await agree.check();
  await box.getByLabel("给谁看").fill("青年读者");
  await box.getByLabel("要求").fill("五百字");
  await page.waitForTimeout(300);
  await expect(agree).toBeChecked();
  await box.getByRole("button", { name: "开始写" }).click();
  await expect.poll(() => calls(page, "tasks.start")).toHaveLength(1);
  const [start] = await calls(page, "tasks.start");
  const unknown = await page.evaluate(() =>
    window.fake
      .reply("tasks.preview", "sent_before_and_unknown")
      .unknown.map(({ attempt }) => attempt),
  );
  expect(start!.params["resend"]).toEqual(unknown);
});
