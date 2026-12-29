// 规范资料页几组用例共用的：假服务里的简报、标准和规则，照协议核对看到的是哪一版。
import { expect, type Page } from "@playwright/test";
import type { BookRule } from "../../src/generated/BookRule";
import type { ReadResult } from "../../src/transport/client";

type BriefRead = ReadResult<"brief.read">;

type Name =
  | "brief.read"
  | "rules.book"
  | "brief.save"
  | "brief.set_standard"
  | "rules.save"
  | "rules.remove";
declare global {
  interface Window {
    kept: () => { now: BriefRead; rules: readonly BookRule[] };
  }
}

export const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
export const region = (page: Page, name: string) =>
  page.getByRole("region", { name, exact: true });
export const sent = (page: Page, name: string) =>
  page.evaluate(
    (name) =>
      window.fake.calls
        .filter((call) => call.op.name === name)
        .map((call) => (call.op as { params?: any }).params),
    name,
  );

export async function open(
  page: Page,
  which: "nothing_written" | "standard_by_editor" | "only_the_standard",
  { visit = true } = {},
) {
  await page.addInitScript((which) => {
    window.beforeOpen = (fake) => {
      // 一本书一份，照稿件号分；写的时候照协议核对看到的是哪一版。
      const books = new Map<string, ReturnType<typeof make>>();
      const make = () => ({
        now: fake.reply("brief.read", which),
        rules: fake.reply("rules.book", "empty").items,
      });
      const of = (manuscript: string) => {
        if (!books.has(manuscript)) books.set(manuscript, make());
        return books.get(manuscript)!;
      };
      // 桂花巷现在记着的，用例拿来看、拿来在别处改。
      window.kept = () => of("first-manuscript");
      const bookOf = (manuscript: string) =>
        manuscript.replace("-manuscript", "");
      const check = (manuscript: string, base: number) => {
        const current = fake.version("rules", bookOf(manuscript));
        if (base === current) return;
        throw window.failure(
          {
            code: "EDIT_STALE",
            reason: {
              kind: "rules_changed",
              base: base as never,
              current: current as never,
            },
          },
          { next: "refresh_compare", scope: "window" },
        );
      };
      fake.on("brief.read", ({ manuscript }) => of(manuscript).now);
      fake.on("rules.book", ({ manuscript }) => ({
        items: of(manuscript).rules,
        unreadable: [],
        next: null,
      }));
      fake.on("brief.save", ({ manuscript, base, words }) => {
        check(manuscript, base);
        const { now } = of(manuscript);
        Object.assign(now.brief, words);
        now.saved_at = 1;
      });
      fake.on("brief.set_standard", ({ manuscript, base, standard }) => {
        check(manuscript, base);
        of(manuscript).now.brief.standard = standard;
      });
      fake.on("rules.save", ({ manuscript, base, rules }) => {
        check(manuscript, base);
        const book = of(manuscript);
        for (const rule of rules) {
          const at = book.rules.findIndex((one) => one.id === rule.id);
          if (at < 0) book.rules = [...book.rules, rule];
          else book.rules = book.rules.with(at, rule);
        }
      });
      fake.on("rules.remove", ({ manuscript, base, rules }) => {
        check(manuscript, base);
        const book = of(manuscript);
        book.rules = book.rules.filter((one) => !rules.includes(one.id));
      });
      for (const name of [
        "brief.save",
        "brief.set_standard",
        "rules.save",
        "rules.remove",
      ] as const) {
        fake.touches(name, ({ manuscript }) => [["rules", bookOf(manuscript)]]);
      }
    };
  }, which);
  await page.goto("/tests/support/app.html");
  await expect(page.getByRole("status")).toHaveText("已保存");
  if (!visit) return;
  await page.evaluate(() => window.app.go({ page: "knowledge" }));
  await expect(region(page, "审阅标准")).toBeVisible();
}

/** 从书库打开这本书的稿件。 */
export async function openManuscript(page: Page, title: string) {
  await button(page, "书库").click();
  await page
    .getByRole("button", { name: new RegExp(title) })
    .first()
    .click();
  await expect(
    page.getByRole("heading", { name: title, level: 1 }),
  ).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("已保存");
}

export const toKnowledge = async (page: Page) => {
  await page.evaluate(() => window.app.go({ page: "knowledge" }));
  await expect(
    page.getByRole("region", { name: "审阅标准", exact: true }),
  ).toBeVisible();
};

/** `answered` 是收到时就写下了，只是回话还在路上。 */
export const hold = (page: Page, name: Name, answered = false) =>
  page.evaluate(([name, answered]) => window.fake.hold(name, { answered }), [
    name,
    answered,
  ] as const);
export const release = (page: Page, name: Name) =>
  page.evaluate((name) => window.fake.release(name), name);
/** 没答就断开，再放行：这一次没有写下。 */
export const cut = (page: Page, name: Name) =>
  page.evaluate((name) => {
    window.fake.disconnect();
    window.fake.release(name);
  }, name);
/** 交出去过的写入号。 */
export const writeIds = (page: Page) =>
  page.evaluate(() =>
    window.fake.calls.flatMap((call) =>
      call.mode === "write" ? [call.write_id] : [],
    ),
  );
