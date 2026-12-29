// 审阅页的版面和用字：一屏放得下、几百章看得见、上次什么时候审的、标准是谁定的。

import { expect, test } from "@playwright/test";
import type { BriefNow } from "../../src/generated/BriefNow";
import {
  button,
  chapter,
  dialog,
  DONE_TASK,
  head,
  mount,
  order,
  sample,
  sent,
  task,
} from "./page";

test("1024×720，框里选项再多，开始和先不开始都在眼前，不用滚", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  const chapters = Array.from({ length: 40 }, (_, nth) =>
    chapter(`c${nth}`, `第 ${nth + 1} 章`, "checked"),
  );
  await mount(page, { chapters });
  await button(page, "开始审阅").click();
  const box = dialog(page);
  for (const range of [/^全书/, /^所选章/]) {
    await box.getByRole("radio", { name: range }).check();
    for (const name of ["开始审阅", "先不开始"]) {
      await expect(box.getByRole("button", { name })).toBeInViewport({
        ratio: 1,
      });
    }
  }
});

test("六百章的进度条看得见颜色，停在的那一章认得出，左右不超出", async ({
  page,
}) => {
  const chapters = Array.from({ length: 600 }, (_, nth) =>
    chapter(`c${nth}`, `第 ${nth + 1} 章`, nth < 300 ? "checked" : "unchecked"),
  );
  await mount(page, { chapters, orders: [order("o", "c300", "interrupted")] });
  const bar = page.getByRole("list", { name: "各章进度" });
  const wide = (nth: number) =>
    bar
      .getByRole("listitem")
      .nth(nth)
      .evaluate((one) => one.getBoundingClientRect().width);
  await expect.poll(() => wide(300)).toBeGreaterThanOrEqual(6);
  expect(await wide(0)).toBeGreaterThan(1);
  expect(await wide(599)).toBeGreaterThan(1);
  expect(
    await bar.evaluate((one) => one.scrollWidth - one.clientWidth),
  ).toBeLessThanOrEqual(0);
});

test("审完的写明上次是什么、几月几日；还停着的不写", async ({ page }) => {
  const at = new Date(new Date().getFullYear(), 0, 5, 12).getTime() / 1000;
  const done = { ...DONE_TASK, title: "全面审阅", changed_at: at };
  await mount(page, { tasks: [done] });
  await expect(head(page)).toContainText("上次：全面审阅，1月5日。");
  await page.evaluate((task) => {
    window.served.tasks = [task];
    window.fake.change("tasks", "first");
  }, task);
  await expect(head(page)).toContainText("停下了");
  await expect(head(page)).not.toContainText("上次：");
});

test("自己定的标准：不拿 AI7 的依据当理由；点“不用我定的”先问一句", async ({
  page,
}) => {
  const brief = sample<BriefNow>("brief.read", "nothing_written");
  brief.brief.standard = {
    book: {
      level: "original",
      allowed: ["老译名"],
      strict: [],
      basis: [{ says: "通篇用旧译名", seen: null }],
      set_by: "editor",
    },
    parts: [],
  };
  await mount(page, { brief });
  const line = page.getByRole("button", { name: /^审阅标准：/ });
  await expect(line).toContainText("你定的");
  await expect(line).not.toContainText("因为");
  await line.click();
  const form = page.getByRole("form", { name: "改审阅标准" });
  await expect(form).toContainText("AI7 当时的依据：通篇用旧译名");
  await button(page, "不用我定的，下次由 AI7 判断").click();
  await button(page, "还照我定的").click();
  expect(await sent(page, "brief.set_standard")).toHaveLength(0);
  await button(page, "不用我定的，下次由 AI7 判断").click();
  await button(page, "不用我定的").click();
  await expect.poll(() => sent(page, "brief.set_standard")).toHaveLength(1);
  expect(
    (await sent(page, "brief.set_standard"))[0]!.params.standard,
  ).toBeNull();
});
