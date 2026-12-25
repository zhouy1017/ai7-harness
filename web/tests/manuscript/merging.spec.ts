import { expect, test } from "@playwright/test";
import type { EditChange } from "../../src/generated/EditChange";
import type { TextChange } from "../../src/generated/TextChange";
import { applyAll, type Shown } from "../../src/pages/manuscript/document";
import {
  mergeAll,
  mergeDrafts,
  slide,
} from "../../src/pages/manuscript/merging";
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
  before_anchors: false,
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
    before_anchors: false,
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
        before_anchors: false,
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
test("撤销回来以前打的、删的，挪过去以后两边的都算数", () => {
  const random = numbers(201_003);
  const some = (letters: string, most: number) =>
    Array.from(
      { length: random(most + 1) },
      () => letters[random(letters.length)],
    ).join("");
  let deleted = 0;
  for (let round = 0; round < 4000; round += 1) {
    // 原来的字用小写，各不相同；对方加的用大写，自己打的用数字，看得出是谁的。
    const was = "abcdefgh".slice(0, random(9));
    const from = random(was.length + 1);
    const to = from + random(was.length - from + 1);
    const theirs = some("XYZ", 3);
    const now = was.slice(0, from) + theirs + was.slice(to);
    let mine = was;
    const edits = Array.from({ length: 1 + random(4) }, (): TextChange => {
      const start = random(mine.length + 1);
      const end = random(2) ? start + random(mine.length - start + 1) : start;
      const text = random(3) ? some("0123456789", 3) : "";
      if (end > start) deleted += 1;
      mine = mine.slice(0, start) + text + mine.slice(end);
      const paragraph = "p" as never;
      return { paragraph, start, end, text, before_anchors: false };
    });
    let result = now;
    for (const change of slide(edits, was, now).flat()) {
      if (change.kind !== "text") throw new Error("只该有改字");
      const { start, end, text } = change;
      expect(start <= end && end <= result.length).toBe(true);
      result = result.slice(0, start) + text + result.slice(end);
    }
    const what = `${was} → ${now}，${mine} → ${result}`;
    // 自己打的字，个数和先后都一样；自己删掉的不回来，没删的都在，对方加的一个不少。
    const digits = (text: string) => text.replace(/\D/g, "");
    expect([...digits(result)].sort(), what).toEqual([...digits(mine)].sort());
    const left = [...now].filter(
      (one) => /[XYZ]/.test(one) || mine.includes(one),
    );
    expect(result.replace(/\d/g, ""), what).toBe(left.join(""));
  }
  expect(deleted).toBeGreaterThan(2000);
});

test("前一份没读出来就又写了一份，两份各合各的", () => {
  // 都是照“一一”写的，后一份不知道有前一份。
  const drafts = [type("a", 2, 2, "先写的"), type("a", 0, 0, "后写的")].map(
    (change) => ({
      changes: [change],
      before: [{ id: "a" as never, text: "一一" }],
    }),
  );
  const { all, merged, conflicts } = mergeAll(drafts, start);
  expect(all[0]!.text).toBe("一一先写的");
  expect(merged.map(({ changes }) => changes.length)).toEqual([1, 0]);
  expect(conflicts.map(({ draft }) => draft)).toEqual(["后写的一一"]);
});

test("一份草稿删掉几千段，合起来不按平方变慢", () => {
  const many = page(
    Object.fromEntries(
      Array.from({ length: 30_000 }, (_, nth) => [`n${nth}`, `第${nth}段`]),
    ),
  );
  const changes = many
    .slice(1, -1)
    .map(({ id }): EditChange => ({ kind: "remove", paragraph: id }));
  const before = many.map(({ id, text }) => ({ id, text }));
  const since = performance.now();
  const { all } = mergeAll([{ changes, before }], many);
  // 按平方的话要十几秒。
  expect(performance.now() - since).toBeLessThan(2000);
  expect(all.map(({ text }) => text)).toEqual(["第0段", "第29999段"]);
});
