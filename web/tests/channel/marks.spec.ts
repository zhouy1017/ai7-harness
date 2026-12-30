import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  test as base,
  expect,
  type Locator,
  type Page,
} from "@playwright/test";
import { bookIds, query } from "../scenarios/support/database";
import { LINE_END } from "../support/keys";
import { buildShell, DataDir, Shell } from "../support/shell";

// 标记栏对着真的服务：加、处置、批量、重发。库里存下了什么，直接打开库文件看。

/** 一扇窗口：页面、壳和服务。 */
interface Desk {
  page: Page;
  shell: Shell;
}

/** 数据目录里的窗口。关掉再开，本机留着的草稿还在。 */
class Office {
  readonly data = new DataDir();
  #open: Desk | undefined;

  constructor(private readonly newPage: () => Promise<Page>) {}

  /** `blind` 是打开时标记一概读不成，直到页面里把它改回来。 */
  async open({ blind = false } = {}): Promise<Desk> {
    const page = await this.newPage();
    const shell = new Shell(this.data);
    this.#open = { page, shell };
    await shell.attach(page);
    await page.addInitScript(interfere, blind);
    await page.goto("/tests/channel/page.html");
    await expect(status(page)).toHaveText("已保存", { timeout: 30_000 });
    return this.#open;
  }

  async close(): Promise<void> {
    if (!this.#open) return;
    const { page, shell } = this.#open;
    this.#open = undefined;
    await page.close();
    await shell.close();
  }

  rows(sql: string): Record<string, unknown>[] {
    return query(this.data, { book: bookIds(this.data)[0]! }, sql);
  }

  count(table: string): number {
    return this.rows(`SELECT count(*) AS n FROM ${table}`)[0]!.n as number;
  }

  /** 窗口关着的时候在库里改 `rows` 条，摆出只有导入、恢复旧版才会带来的样子。 */
  arrange(sql: string, rows = 1): void {
    const file = join(
      this.data.path,
      "books",
      `${bookIds(this.data)[0]!}.sqlite`,
    );
    const database = new DatabaseSync(file);
    // 库里的触发器靠它给改过的那一行记个新的来历，这里只要没用过的就行。
    database.function("ai7_digest", { varargs: true }, () => randomBytes(32));
    try {
      expect(database.prepare(sql).run().changes).toBe(rows);
    } finally {
      database.close();
    }
  }
}

declare global {
  interface Window {
    /** 读标记、读回复的一概读不成。 */
    blind: boolean;
    /** 这一种写一交出去，就什么回音也听不到了。 */
    deafAfter: string | undefined;
  }
}

/** 在页面和壳中间插一手。页面里没有的 Node 的东西，这里都用不了。 */
function interfere(blind: boolean): void {
  window.blind = blind;
  const read = (frame: number[]) =>
    JSON.parse(new TextDecoder().decode(Uint8Array.from(frame.slice(4))));
  const written = (message: unknown): number[] => {
    const body = new TextEncoder().encode(JSON.stringify(message));
    const length = new DataView(new ArrayBuffer(4));
    length.setUint32(0, body.length);
    return [...new Uint8Array(length.buffer), ...body];
  };
  const send = window.toShell;
  window.toShell = (message) => {
    if (message.command !== "send") return send(message);
    const { frame } = message;
    const asked = read(frame);
    const op = asked.call?.op;
    if (window.blind && /^marks\.(page|replies)$/.test(op?.name)) {
      // 问一部没有的稿件，真的服务答读不到。
      op.params.manuscript = "00000000-0000-4000-8000-000000000000";
      return send({ ...message, frame: written(asked) });
    }
    if (op && op.name === window.deafAfter) {
      window.fromShell = { ...window.fromShell, frame: () => {} };
    }
    return send(message);
  };
}

const test = base.extend<{ office: Office }>({
  // 起步单独计时：慢机器上头一次要现编页面、现起服务。
  office: [
    async ({ context }, use) => {
      const office = new Office(() => context.newPage());
      try {
        await use(office);
      } finally {
        await office.close();
        office.data.remove();
      }
    },
    { timeout: 60_000 },
  ],
});

test.beforeAll(() => {
  test.setTimeout(600_000);
  buildShell();
});

const status = (page: Page) => page.getByRole("status");
const notice = (page: Page) => page.getByRole("alert");
const line = (page: Page, nth: number) =>
  page.locator(".ai7-editor p").nth(nth);
const rail = (page: Page) => page.getByRole("complementary", { name: "批注" });
const cards = (page: Page) =>
  rail(page).getByRole("listbox").getByRole("option");
const card = (page: Page, text: string) =>
  cards(page).filter({ hasText: text });
const press = (page: Page, name: string) =>
  rail(page).getByRole("button", { name, exact: true });

/** 选中从 `from` 段第 `start` 个字起、到 `to` 段第 `end` 个字以前。 */
async function select(
  page: Page,
  from: number,
  start: number,
  to: number,
  end: number,
): Promise<void> {
  await line(page, from).click();
  await page.evaluate(
    ([from, start, to, end]) => {
      const all = document.querySelectorAll(".ai7-editor p");
      const point = (nth: number, at: number): [Node, number] => {
        const walk = document.createTreeWalker(all[nth]!, NodeFilter.SHOW_TEXT);
        let left = at;
        for (;;) {
          const node = walk.nextNode()!;
          const { length } = node.nodeValue!;
          if (left <= length) return [node, left];
          left -= length;
        }
      };
      const [anchor, anchorAt] = point(from, start);
      const [head, headAt] = point(to, end);
      const now = getSelection()!;
      // 本来就在那里，浏览器不会再说一遍。
      if (
        now.anchorNode === anchor &&
        now.anchorOffset === anchorAt &&
        now.focusNode === head &&
        now.focusOffset === headAt
      )
        return;
      // 编辑器要等浏览器说选区变了才知道，最多再拖 50 毫秒去读。它还拿着旧光标时打字，插在哪里会认错。
      return new Promise<void>((done) => {
        document.addEventListener(
          "selectionchange",
          () => setTimeout(done, 100),
          { once: true },
        );
        now.setBaseAndExtent(anchor, anchorAt, head, headAt);
      });
    },
    [from, start, to, end] as const,
  );
}

/** 光标放到这一段第 `at` 个字前面，打几个字。 */
async function typeAt(
  page: Page,
  nth: number,
  at: number,
  text: string,
): Promise<void> {
  await select(page, nth, at, nth, at);
  await page.keyboard.type(text);
  await expect(line(page, nth)).toContainText(text);
}

async function write(
  page: Page,
  kind: "加批注" | "加建议",
  text: string,
): Promise<void> {
  await press(page, kind).click();
  const box = kind === "加批注" ? "批注内容" : "建议改成";
  await rail(page).getByRole("textbox", { name: box }).fill(text);
}

/**
 * 往框里放带半个字符的字，`half` 是那半个的码。只能在页面里造：从这边传过去的（`fill`、键盘），路上就先
 * 换成了 U+FFFD，页面换没换都看不出来。
 */
async function writeHalf(
  box: Locator,
  before: string,
  half: number,
  after: string,
): Promise<void> {
  await box.evaluate(
    (input, [before, half, after]) => {
      (input as HTMLInputElement).value =
        before + String.fromCharCode(half) + after;
      input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    },
    [before, half, after] as const,
  );
}

async function openRail(page: Page): Promise<void> {
  const button = page.getByRole("button", { name: "批注", exact: true });
  // 重开的窗口照上次的来，右栏可能已经开着：再点一下就收起来了。上次关窗口以前记没记下，说不准。
  if ((await button.getAttribute("aria-pressed")) !== "true") {
    await button.click();
  }
  await expect(rail(page).getByRole("listbox")).toBeAttached();
}

/** 等手头的字都存好，见 `editor.spec.ts`。 */
async function allSaved(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise((done) => requestAnimationFrame(() => setTimeout(done, 50))),
  );
  await expect(status(page)).toHaveText("已保存");
}

/** 稿面上每一段的字，就是库里那一段的字。 */
async function same(office: Office, page: Page): Promise<void> {
  await allSaved(page);
  const shown = await page.locator(".ai7-editor p").evaluateAll((all) =>
    all.map((one) => ({
      id: (one as HTMLElement).dataset.id,
      text: one.textContent,
    })),
  );
  const kept = office.rows(
    "SELECT id, text FROM paragraphs WHERE part = 'body' ORDER BY place",
  );
  expect(shown).toEqual(kept);
}

test("加建议、加批注、回复、接受，库里和稿面一样", async ({ office }) => {
  const { page } = await office.open();
  await openRail(page);
  const before = (await line(page, 1).textContent())!;
  await select(page, 1, 0, 1, 2);
  await write(page, "加建议", "改过的两字");
  await press(page, "记下").click();
  await expect(card(page, "改过的两字")).toBeVisible();
  await select(page, 2, 0, 2, 2);
  await write(page, "加批注", "这里再想想");
  await press(page, "记下").click();
  const comment = card(page, "这里再想想");
  await expect(comment).toBeVisible();

  await comment.getByRole("button", { name: "回复", exact: true }).click();
  await comment.getByRole("textbox").fill("想过了");
  await comment.getByRole("textbox").press("Enter");
  try {
    await expect
      .poll(() => office.rows("SELECT body FROM mark_replies"))
      .toEqual([{ body: "想过了" }]);
  } catch (error) {
    // 在托管的机器上红过一次，分不清是慢还是没交出去：记下框里还是不是那些字、存没存、说了什么。都不带稿件的字。
    // 记不成也不能盖掉原来的错。
    try {
      const box = await comment
        .getByRole("textbox")
        .evaluateAll((all) =>
          all.map((one) => (one as HTMLInputElement).value === "想过了"),
        );
      const saved = await status(page).allInnerTexts();
      const said = await notice(page).allInnerTexts();
      console.log("回复没进库：", JSON.stringify({ box, saved, said }));
    } catch (missed) {
      console.log("回复没进库，页面也问不到：", String(missed));
    }
    throw error;
  }
  // 库里有了，页面可能还没听到回音：等框收起来，这一步才算做完。
  await expect(comment.getByRole("textbox")).toHaveCount(0);

  await card(page, "改过的两字")
    .getByRole("button", { name: "接受", exact: true })
    .click();
  await expect(line(page, 1)).toHaveText(`改过的两字${before.slice(2)}`);
  await expect(card(page, "改过的两字")).toHaveCount(0);
  await same(office, page);
  expect(
    office.rows("SELECT kind, state FROM marks ORDER BY created_at, kind DESC"),
  ).toEqual([
    { kind: "suggestion", state: "accepted" },
    { kind: "comment", state: "open" },
  ]);
  // 只接受一条，不留版。
  expect(
    office.rows("SELECT id FROM versions WHERE kind = 'before_accept'"),
  ).toEqual([]);
  await expect(notice(page)).toBeHidden();
});

test("批量接受以后接着打字，稿面每一段的字都是库里的字", async ({ office }) => {
  const { page } = await office.open();
  await openRail(page);
  const all = page.locator(".ai7-editor p");
  const before = await all.allTextContents();
  // 换成更长的、更短的、删掉的，后面的字往两头挪。
  const changes = [
    [1, "多出来的好几个字"],
    [2, "短"],
    [4, "换"],
  ] as const;
  for (const [nth, to] of changes) {
    await select(page, nth, 1, nth, 3);
    await write(page, "加建议", to);
    await press(page, "记下").click();
    await expect(card(page, to)).toBeVisible();
  }
  await press(page, "全书").click();
  await press(page, "批量接受建议").click();
  await press(page, "接受这 3 条").click();
  await expect(line(page, 1)).toContainText("多出来的好几个字");
  await same(office, page);

  // 改过的几段，换上去的字前面、段末各打一回；没改过的一段也打。
  const expected = [...before];
  for (const [nth, to] of changes) {
    const old = before[nth]!;
    expected[nth] = `${old.slice(0, 1)}${to}${old.slice(3)}`;
  }
  for (const nth of [1, 2, 3, 4]) {
    await typeAt(page, nth, 1, "前");
    await typeAt(page, nth, expected[nth]!.length + 1, "后");
    const old = expected[nth]!;
    expected[nth] = `${old.slice(0, 1)}前${old.slice(1)}后`;
  }
  await same(office, page);
  expect(await all.allTextContents()).toEqual(expected);

  // 接受以前留了一版，和处置一起写下，里面是改以前的字。
  const kept = office.rows(
    `SELECT body.text FROM versions AS v
     JOIN version_chapters AS chapter ON chapter.version = v.id
     JOIN chapter_list_items AS item ON item.list = chapter.list
     JOIN paragraph_contents AS body ON body.hash = item.content
     WHERE v.kind = 'before_accept' AND body.part = 'body'
     ORDER BY chapter.place, item.place`,
  );
  expect(kept.map(({ text }) => text)).toEqual(before);
  await expect(notice(page)).toBeHidden();
});

test("建议里有原来看不见的字：标出是哪几个，不摆出接受；转成批注再转回来也一样", async ({
  office,
}) => {
  const first = await office.open();
  await openRail(first.page);
  await select(first.page, 1, 0, 1, 2);
  await write(first.page, "加建议", "新的两字不可外传");
  await press(first.page, "记下").click();
  await expect(card(first.page, "不可外传")).toBeVisible();
  await office.close();
  office.arrange(
    `UPDATE marks SET source = json_set(source, '$.hidden',
       json('[{"start":4,"end":8,"why":"hidden"}]'))`,
  );

  const { page } = await office.open();
  await openRail(page);
  const before = await page.locator(".ai7-editor p").allTextContents();
  const one = card(page, "不可外传");
  const shown = async () => {
    await expect(one.locator("ins .ai7-hidden")).toHaveText("不可外传");
    await expect(one).toContainText("设成了隐藏");
    await expect(one).toContainText("自己在稿件里改");
    await expect(one.getByRole("button", { name: /接受/ })).toHaveCount(0);
  };
  await shown();
  // 快捷键也不替编辑去撞一下。
  await one.click();
  await rail(page).getByRole("listbox").press("a");
  await press(page, "全书").click();
  await press(page, "批量接受建议").click();
  const batch = rail(page).getByRole("region", { name: "批量处理" });
  await expect(batch).toContainText("下面这 0 条");
  await expect(batch).toContainText("1 条换上去的字里有原件里看不见的");
  await batch.getByRole("button", { name: "先不做" }).click();
  await press(page, "跟着正文").click();
  await expect(notice(page)).toBeHidden();
  await same(office, page);
  expect(await page.locator(".ai7-editor p").allTextContents()).toEqual(before);
  expect(office.count("mark_decisions")).toBe(0);
  await shown();

  // 照卡片上说的做：自己在稿件里改，再拒绝掉。
  await typeAt(page, 1, 0, "自己写的");
  await one.getByRole("button", { name: "拒绝", exact: true }).click();
  await expect(one).toHaveCount(0);
  await same(office, page);
  expect(office.rows("SELECT state FROM marks")).toEqual([
    { state: "rejected" },
  ]);
});

/** 在这一段打几个字，都存进了库：前面那一步没有堵住后面的。 */
async function goesOn(office: Office, page: Page, nth: number): Promise<void> {
  await expect(notice(page)).toBeHidden();
  await typeAt(page, nth, 0, "接着写的");
  await same(office, page);
}

for (const [name, sign] of [
  ["换行", "\n"],
  ["行分隔符", "\u2028"],
  ["段分隔符", "\u2029"],
] as const) {
  test(`粘进改法里的${name}当场换成空格，存得下，也不堵住后面的字`, async ({
    office,
  }) => {
    const { page } = await office.open();
    await openRail(page);
    const before = (await line(page, 1).textContent())!;
    await select(page, 1, 0, 1, 2);
    await write(page, "加建议", "头尾");
    const adding = rail(page).getByRole("textbox", { name: "建议改成" });
    await adding.press("ArrowLeft");
    await page.keyboard.insertText(`中${sign}间`);
    await expect(adding).toHaveValue("头中 间尾");
    // 光标还在粘进来的字后面。
    await page.keyboard.type("儿");
    await expect(adding).toHaveValue("头中 间儿尾");
    await press(page, "记下").click();
    const one = card(page, "头中 间儿尾");
    await expect(one).toBeVisible();
    await goesOn(office, page, 2);

    await one.getByRole("button", { name: "改一改再接受" }).click();
    const box = one.getByRole("textbox", { name: "改后的文字" });
    await box.press(LINE_END);
    await page.keyboard.insertText(`${sign}末`);
    await expect(box).toHaveValue("头中 间儿尾 末");
    await one.getByRole("button", { name: "照这样接受" }).click();
    await expect(line(page, 1)).toHaveText(`头中 间儿尾 末${before.slice(2)}`);
    await goesOn(office, page, 1);
    expect(office.rows("SELECT state, replacement FROM marks")).toEqual([
      { state: "accepted", replacement: "头中 间儿尾" },
    ]);
  });
}

for (const [name, sign] of [
  ["换行", "\n"],
  ["行分隔符", "\u2028"],
] as const) {
  test(`旧版带来的改法里有${name}：框里看得见，改一改再接受也还在`, async ({
    office,
  }) => {
    const first = await office.open();
    await openRail(first.page);
    const before = (await line(first.page, 1).textContent())!;
    await select(first.page, 1, 0, 1, 2);
    await write(first.page, "加建议", "前半句后半句");
    await press(first.page, "记下").click();
    await expect(card(first.page, "前半句")).toBeVisible();
    await office.close();
    office.arrange(
      `UPDATE marks SET replacement = '前半句' || char(${sign.codePointAt(0)}) || '后半句'`,
    );

    const { page } = await office.open();
    await openRail(page);
    const one = card(page, "前半句");
    await one.getByRole("button", { name: "改一改再接受" }).click();
    const box = one.getByRole("textbox");
    await expect(box).toHaveValue("前半句\n后半句");
    await box.press(LINE_END);
    await page.keyboard.insertText("！");
    const applied = "前半句\n后半句！";
    await expect(box).toHaveValue(applied);
    await one.getByRole("button", { name: "照这样接受" }).click();
    await expect(one).toHaveCount(0);
    // 稿件里就是软回车，不是空格。
    expect(await line(page, 1).textContent()).toBe(applied + before.slice(2));
    await goesOn(office, page, 1);
    expect(office.rows("SELECT applied FROM mark_decisions")).toEqual([
      { applied },
    ]);
  });
}

test("原文里有软回车：改一改再接受，框里能换行；批注框里落单的半个字符换成看得见的", async ({
  office,
}) => {
  const first = await office.open();
  const id = await line(first.page, 1).getAttribute("data-id");
  await office.close();
  // 软回车在这里打不出来，只有原件里带来的。
  office.arrange(
    `UPDATE paragraphs SET text = '头一行' || char(10) || '第二行' WHERE id = '${id}'`,
  );
  const { page } = await office.open();
  await openRail(page);
  await same(office, page);
  const text = (await line(page, 1).textContent())!;
  expect(text).toBe("头一行\n第二行");
  await select(page, 1, 0, 1, text.length);
  await write(page, "加建议", "整段换掉");
  await press(page, "记下").click();
  const one = card(page, "整段换掉");
  await one.getByRole("button", { name: "改一改再接受" }).click();
  const box = one.getByRole("textbox", { name: "改后的文字" });
  await box.fill("第一行\n第二行");
  await expect(box).toHaveValue("第一行\n第二行");
  await one.getByRole("button", { name: "照这样接受" }).click();
  await expect(one).toHaveCount(0);
  expect(await line(page, 1).textContent()).toBe("第一行\n第二行");
  await goesOn(office, page, 2);

  await select(page, 2, 0, 2, 2);
  await press(page, "加批注").click();
  const adding = rail(page).getByRole("textbox", { name: "批注内容" });
  await writeHalf(adding, "半个", 0xd83d, "字");
  await expect(adding).toHaveValue("半个\ufffd字");
  await press(page, "记下").click();
  const remark = card(page, "半个\ufffd字");
  await remark.getByRole("button", { name: "回复", exact: true }).click();
  await writeHalf(remark.getByRole("textbox"), "好", 0xdc00, "");
  await remark.getByRole("textbox").press("Enter");
  await expect(remark.getByRole("textbox")).toHaveCount(0);
  await goesOn(office, page, 2);
  expect(office.rows("SELECT body FROM mark_replies")).toEqual([
    { body: "好\ufffd" },
  ]);
});

test("一组里一条已经写进稿件、一条还开着：说清能做什么，不摆出接受，拒绝一次办成，后面的字照样存", async ({
  office,
}) => {
  const first = await office.open();
  await openRail(first.page);
  for (const [nth, to] of [
    [1, "写进去的"],
    [2, "还开着的"],
  ] as const) {
    await select(first.page, nth, 0, nth, 2);
    await write(first.page, "加建议", to);
    await press(first.page, "记下").click();
    await expect(card(first.page, to)).toBeVisible();
  }
  await card(first.page, "写进去的")
    .getByRole("button", { name: "接受", exact: true })
    .click();
  await expect(line(first.page, 1)).toContainText("写进去的");
  await same(office, first.page);
  await office.close();
  // 整组接受过，恢复旧版时只退回了一处，就是这个样子。
  office.arrange(
    `UPDATE marks SET source =
       json_set(source, '$.bundle', json_object('id', '${crypto.randomUUID()}'))`,
    2,
  );

  const { page } = await office.open();
  await openRail(page);
  const text = await line(page, 1).textContent();
  const one = card(page, "还开着的");
  await expect(one).toContainText("一组 2 条，1 条已经写进稿件");
  await expect(one).toContainText("自己在稿件里改");
  await expect(one).not.toContainText("再接受一次");
  await expect(one.getByRole("button", { name: /接受/ })).toHaveCount(0);
  await press(page, "全书").click();
  await press(page, "批量接受建议").click();
  const batch = rail(page).getByRole("region", { name: "批量处理" });
  await expect(batch).toContainText("下面这 0 条");
  await expect(batch).toContainText("另有 1 条不在里面");
  await expect(batch).not.toContainText("看不见的");
  await batch.getByRole("button", { name: "先不做" }).click();
  await goesOn(office, page, 2);

  await one.getByRole("button", { name: "拒绝", exact: true }).click();
  await expect(one).toHaveCount(0);
  await goesOn(office, page, 2);
  const states = "SELECT state FROM marks ORDER BY state";
  const rejected = [{ state: "accepted" }, { state: "rejected" }];
  expect(office.rows(states)).toEqual(rejected);

  // 拒绝过的重新打开，也只动它自己。
  await rail(page)
    .getByRole("combobox", { name: "状态" })
    .selectOption("rejected");
  await one.getByRole("button", { name: "重新打开" }).click();
  await expect(one).toHaveCount(0);
  await goesOn(office, page, 2);
  expect(office.rows(states)).toEqual([
    { state: "accepted" },
    { state: "open" },
  ]);
  expect(await line(page, 1).textContent()).toBe(text);
});

test.describe("写下了，回音断在路上", () => {
  /** 按下去，回音丢掉，服务没了再起来。等到页面照原样又交了一遍。 */
  async function lost(shell: Shell, name: string, act: () => Promise<void>) {
    shell.order("swallow");
    await act();
    const sent = () =>
      shell.sent.flatMap((one) =>
        one.type === "request" &&
        one.call.mode === "write" &&
        one.call.op.name === name
          ? [one.call]
          : [],
      );
    // 要等服务重新起来：几份测试同时跑时，光这一步就到过 5 秒。验的是原样再交一遍，不是多快。
    await expect.poll(() => sent().length, { timeout: 20_000 }).toBe(2);
    expect(sent()[1]).toEqual(sent()[0]);
  }

  test("批注只有一条，后面的字照样存得进", async ({ office }) => {
    const { page, shell } = await office.open();
    await openRail(page);
    await select(page, 1, 0, 1, 2);
    await write(page, "加批注", "这里再想想");
    await lost(shell, "marks.add", () => press(page, "记下").click());
    await expect(card(page, "这里再想想")).toHaveCount(1);
    await typeAt(page, 1, 0, "后来打的");
    await same(office, page);
    expect(office.count("marks")).toBe(1);
    await expect(notice(page)).toBeHidden();
  });

  test("回复只有一句，后面的字照样存得进", async ({ office }) => {
    const { page, shell } = await office.open();
    await openRail(page);
    await select(page, 1, 0, 1, 2);
    await write(page, "加批注", "这里再想想");
    await press(page, "记下").click();
    const comment = card(page, "这里再想想");
    await comment.getByRole("button", { name: "回复", exact: true }).click();
    const box = comment.getByRole("textbox");
    await box.fill("想过了");
    await lost(shell, "marks.change", () => box.press("Enter"));
    await expect(box).toHaveCount(0);
    await typeAt(page, 1, 0, "后来打的");
    await same(office, page);
    expect(office.count("mark_replies")).toBe(1);
    await expect(notice(page)).toBeHidden();
  });
});

test.describe("批注写下了，没等到回音窗口就没了", () => {
  /** 跨两段的一条批注：库里写下了，这扇窗口不知道。重开以后又问不出来，写的字还摆着。 */
  async function halfWay(office: Office): Promise<Desk> {
    const { page } = await office.open();
    await openRail(page);
    await select(page, 1, 1, 2, 3);
    await write(page, "加批注", "这两段连着看");
    await page.evaluate(() => (window.deafAfter = "marks.add"));
    await press(page, "记下").click();
    await expect.poll(() => office.count("marks")).toBe(2);
    await office.close();

    const again = await office.open({ blind: true });
    const box = rail(again.page).getByRole("textbox", { name: "批注内容" });
    await expect(box).toHaveValue("这两段连着看");
    await again.page.evaluate(() => (window.blind = false));
    return again;
  }

  test("原样再交，还是那一条，后面的字存得进", async ({ office }) => {
    const { page } = await halfWay(office);
    await press(page, "记下").click();
    const box = rail(page).getByRole("textbox", { name: "批注内容" });
    await expect(box).toHaveCount(0);
    await expect(card(page, "一组 2 条")).toHaveCount(2);
    expect(office.count("marks")).toBe(2);
    await expect(notice(page)).toBeHidden();

    await typeAt(page, 1, 0, "后来打的");
    await same(office, page);
  });

  test("改了字再交：说清楚头一份已经存了；还要交，就是另一条", async ({
    office,
  }) => {
    const { page } = await halfWay(office);
    const box = rail(page).getByRole("textbox", { name: "批注内容" });
    await box.fill("这两段连着看，改过");
    await press(page, "记下").click();
    await expect(notice(page)).toContainText("先送到的那份已经保存");
    await expect(box).toHaveValue("这两段连着看，改过");
    expect(office.count("marks")).toBe(2);
    await notice(page).getByRole("button", { name: "知道了" }).click();

    // 没有堵住后面的字。
    await typeAt(page, 3, 0, "后来打的");
    await same(office, page);

    await press(page, "记下").click();
    await expect(box).toHaveCount(0);
    const bodies = office.rows(
      "SELECT body, count(*) AS n FROM marks GROUP BY 1",
    );
    expect(bodies).toEqual([
      { body: "这两段连着看", n: 2 },
      { body: "这两段连着看，改过", n: 2 },
    ]);
  });

  test("回复改了字再交：头一句已经存了，再交是另一句", async ({ office }) => {
    const first = await office.open();
    await openRail(first.page);
    await select(first.page, 1, 0, 1, 2);
    await write(first.page, "加批注", "这里再想想");
    await press(first.page, "记下").click();
    const reply = (page: Page) => card(page, "这里再想想");
    await reply(first.page)
      .getByRole("button", { name: "回复", exact: true })
      .click();
    await reply(first.page).getByRole("textbox").fill("想过了");
    await first.page.evaluate(() => (window.deafAfter = "marks.change"));
    await reply(first.page).getByRole("textbox").press("Enter");
    await expect.poll(() => office.count("mark_replies")).toBe(1);
    await office.close();

    const { page } = await office.open({ blind: true });
    await expect(rail(page)).toContainText("标记没有读出来");
    await page.evaluate(() => (window.blind = false));
    await press(page, "再试一次").click();
    const box = reply(page).getByRole("textbox");
    await expect(box).toHaveValue("想过了");
    await box.fill("想过了，不改");
    await box.press("Enter");
    await expect(notice(page)).toContainText("先送到的那份已经保存");
    await expect(box).toHaveValue("想过了，不改");
    await notice(page).getByRole("button", { name: "知道了" }).click();
    await box.press("Enter");
    await expect(box).toHaveCount(0);
    expect(office.rows("SELECT body FROM mark_replies ORDER BY seq")).toEqual([
      { body: "想过了" },
      { body: "想过了，不改" },
    ]);
    await typeAt(page, 1, 0, "后来打的");
    await same(office, page);
  });
});
