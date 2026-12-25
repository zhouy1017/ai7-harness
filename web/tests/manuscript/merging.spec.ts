import { expect, test } from "@playwright/test";
import type { EditChange } from "../../src/generated/EditChange";
import type { TextChange } from "../../src/generated/TextChange";
import { applyAll, type Shown } from "../../src/pages/manuscript/document";
import { mergeDrafts, slide } from "../../src/pages/manuscript/merging";
import { numbers } from "./support";

// 草稿撞上新的稿件：哪些能自己合，哪些要问编辑。

const page = (texts: Record<string, string>): Shown[] =>
  Object.entries(texts).map(([id, text]) => ({
    id: id as never,
    text,
    part: "body",
    level: 0,
    anchors: [],
    cell: null,
  }));
const type = (
  paragraph: string,
  start: number,
  end: number,
  text: string,
): EditChange => ({
  kind: "text",
  paragraph: paragraph as never,
  start,
  end,
  text,
});

/** 在 `was` 上写的几份草稿，合到 `now` 上。 */
function merged(was: Shown[], now: Shown[], ...edits: EditChange[][]) {
  const { befores } = applyAll(was, edits);
  const drafts = edits.map((changes, nth) => ({
    changes,
    before: befores[nth]!,
  }));
  const { changes, conflicts } = mergeDrafts(drafts, now);
  const { all } = applyAll(now, changes);
  return { all, conflicts, texts: all.map(({ text }) => text) };
}

const start = page({ a: "一一", b: "二二", c: "三三" });

test("各改各的段，两边的都在", () => {
  const now = page({ x: "新加的", a: "一一", b: "别处的二二", c: "三三" });
  const { texts, conflicts } = merged(
    start,
    now,
    [type("a", 2, 2, "我的")],
    [type("a", 4, 4, "接着"), type("c", 0, 1, "")],
  );
  expect(texts).toEqual(["新加的", "一一我的接着", "别处的二二", "三"]);
  expect(conflicts).toEqual([]);
});

test("同一段两边都改了，只问这一段，别的照样合", () => {
  const now = page({ a: "一一别处", b: "二二", c: "三三" });
  const { texts, all, conflicts } = merged(start, now, [
    type("a", 2, 2, "我的"),
    type("b", 0, 0, "也是我的"),
  ]);
  expect(texts).toEqual(["一一别处", "也是我的二二", "三三"]);
  expect(conflicts.length).toBe(1);
  const [one] = conflicts;
  expect([one!.saved(all), one!.draft, one!.both]).toEqual([
    "一一别处",
    "一一我的",
    false,
  ]);
  const mine = applyAll(all, [one!.mine(all)]).all.map(({ text }) => text);
  expect(mine).toEqual(["一一我的", "也是我的二二", "三三"]);
});

test("两边改成一样的，不改第二遍", () => {
  const split: EditChange = {
    kind: "split",
    paragraph: "b" as never,
    at: 1,
    new: "n" as never,
    kept: "front",
  };
  const insert: EditChange = {
    kind: "insert",
    after: "c" as never,
    paragraphs: [{ id: "m" as never, text: "加的", level: 0 }],
  };
  const edits = [[type("a", 2, 2, "我的")], [split], [insert]];
  const now = applyAll(start, edits).all;
  const { all, conflicts } = merged(start, now, ...edits);
  expect(all).toEqual(now);
  expect(conflicts).toEqual([]);
});

test("拆开的段在别处改过，两份都留下，不自己拼", () => {
  const now = page({ a: "一一", b: "二二别处", c: "三三" });
  const { texts, all, conflicts } = merged(
    start,
    now,
    [type("b", 2, 2, "尾巴")],
    [
      {
        kind: "split",
        paragraph: "b" as never,
        at: 1,
        new: "n" as never,
        kept: "rear",
      },
    ],
  );
  expect(texts).toEqual(["一一", "二二别处", "三三"]);
  const [one, ...more] = conflicts;
  expect(more).toEqual([]);
  expect([one!.draft, one!.both]).toEqual(["二\n二尾巴", true]);
  const both = applyAll(all, [one!.mine(all)]).all.map(({ text }) => text);
  expect(both).toEqual(["一一", "二二别处", "二", "二尾巴", "三三"]);
});

test("要并的两段中间别处加了一段，就不并", () => {
  const now = page({ a: "一一", x: "新加的", b: "二二", c: "三三" });
  const { texts, conflicts } = merged(start, now, [
    {
      kind: "merge",
      front: "a" as never,
      rear: "b" as never,
      kept: "front",
    },
  ]);
  expect(texts).toEqual(["一一", "新加的", "二二", "三三"]);
  expect(conflicts.map(({ draft }) => draft)).toEqual(["一一二二"]);
});

test("改过的段别处删了，字还找得回", () => {
  const now = page({ a: "一一", c: "三三" });
  const { all, conflicts } = merged(start, now, [type("b", 2, 2, "我的")]);
  const [one] = conflicts;
  expect([one!.saved(all), one!.draft]).toEqual([undefined, "二二我的"]);
  const back = applyAll(all, [one!.mine(all)]).all.map(({ text }) => text);
  expect(back).toEqual(["一一", "三三", "二二我的"]);
});

/** 种子 201003。 */
test("撤销回来以前打的字，挪过去以后两边的都在", () => {
  const random = numbers(201_003);
  const some = (letters: string, most: number) =>
    Array.from(
      { length: random(most + 1) },
      () => letters[random(letters.length)],
    ).join("");
  for (let round = 0; round < 3000; round += 1) {
    // 原来的字用小写，对方加的用大写，自己打的用数字，看得出是谁的。
    const was = some("abc", 8);
    const from = random(was.length + 1);
    const to = from + random(was.length - from + 1);
    const theirs = some("XYZ", 3);
    const now = was.slice(0, from) + theirs + was.slice(to);
    let mine = was;
    const edits = Array.from({ length: 1 + random(3) }, (): TextChange => {
      const start = random(mine.length + 1);
      const text = some("0123456789", 3) || "7";
      mine = mine.slice(0, start) + text + mine.slice(start);
      return { paragraph: "p" as never, start, end: start, text };
    });
    let result = now;
    for (const change of slide(edits, was, now).flat()) {
      if (change.kind !== "text") throw new Error("只该有改字");
      const { start, end, text } = change;
      expect(start <= end && end <= result.length).toBe(true);
      result = result.slice(0, start) + text + result.slice(end);
    }
    const sorted = (text: string, which: RegExp) =>
      [...text].filter((one) => which.test(one)).sort();
    const what = `${was} → ${now}，${mine} → ${result}`;
    expect(sorted(result, /\d/), what).toEqual(sorted(mine, /\d/));
    expect(result.replace(/\d/g, ""), what).toBe(now);
  }
});
