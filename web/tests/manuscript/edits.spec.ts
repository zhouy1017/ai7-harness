import { expect, test } from "@playwright/test";
import type { Anchor } from "../../src/generated/Anchor";
import {
  type Anchors,
  apply,
  docOf,
  moveAnchors,
  type Shown,
  shownIn,
} from "../../src/pages/manuscript/document";
import {
  changesOf,
  type Edit,
  take,
  type Typed,
} from "../../src/pages/manuscript/edits";
import { Transform } from "prosemirror-transform";
import { numbers } from "./support";

const id = "p" as never;
const shown = (text: string, anchors: Anchor[]): Shown => ({
  id,
  text,
  anchors,
  level: 0,
  part: "body",
  cell: null,
});

/** 一处一处改完的样子，和收在一起、一次交上去的样子。 */
function bothWays(start: Shown, edits: Omit<Edit, "removed" | "paragraph">[]) {
  const anchors: Anchors = new Map([[id, start.anchors]]);
  let { text } = start;
  let all: Typed[] = [];
  for (const one of edits) {
    const was = anchors.get(id) ?? [];
    const removed = text.slice(one.start, one.end);
    const edit = { paragraph: id, removed, ...one };
    text = text.slice(0, one.start) + one.text + text.slice(one.end);
    moveAnchors(anchors, edit);
    all = take(all, { edit, was, now: anchors.get(id) ?? [] });
  }
  const { doc, anchors: sent } = docOf([start]);
  const tr = new Transform(doc);
  const changes = changesOf(all);
  for (const change of changes) apply(tr, sent, change);
  return {
    typed: shown(text, anchors.get(id) ?? []),
    sent: shownIn(tr.doc, sent)[0]!,
    changes,
  };
}

const note = (at: number, nth = 0): Anchor => ({
  at,
  what: "note",
  note: `n${nth}` as never,
});
const type = (start: number, text: string, before_anchors = false) => ({
  start,
  end: start,
  text,
  before_anchors,
});
const drop = (start: number, end: number) => ({
  start,
  end,
  text: "",
  before_anchors: false,
});

test("退格删掉注号前面的字，马上又打，并起来还在注号前面", () => {
  const { typed, sent, changes } = bothWays(shown("甲乙", [note(1)]), [
    drop(0, 1),
    type(0, "丙", true),
  ]);
  expect(typed).toEqual(shown("丙乙", [note(1)]));
  expect(sent).toEqual(typed);
  expect(changes).toHaveLength(1);
});

test("并起来注号会落到别处的，就不并", () => {
  // 两头都有注号，删掉中间的字以后挨在一起，字打在两个的后面。
  const { typed, sent, changes } = bothWays(
    shown("甲", [note(0, 1), note(1, 2)]),
    [drop(0, 1), type(0, "丙")],
  );
  expect(typed.anchors.map(({ at }) => at)).toEqual([0, 0]);
  expect(sent).toEqual(typed);
  expect(changes).toHaveLength(2);
});

test("删了又打回原样，注号却挪过的，还要交", () => {
  const { typed, sent, changes } = bothWays(shown("甲乙", [note(1)]), [
    drop(1, 2),
    drop(0, 1),
    type(0, "甲乙", true),
  ]);
  expect(typed).toEqual(shown("甲乙", [note(2)]));
  expect(sent).toEqual(typed);
  expect(changes).not.toEqual([]);
  // 注号也没有动的，才不用交。
  const back = bothWays(shown("甲乙", [note(0)]), [drop(1, 2), type(1, "乙")]);
  expect(back.changes).toEqual([]);
});

/** 种子 201007。 */
test("随便打、随便删，收成几处交上去，和一处一处交的一样", () => {
  const random = numbers(201_007);
  let merged = 0;
  for (let round = 0; round < 4000; round += 1) {
    const text = "甲乙丙丁戊".slice(0, random(6));
    const anchors = Array.from({ length: random(4) }, (_, nth): Anchor => {
      const at = random(text.length + 1);
      if (random(4) === 0) {
        const end = at + random(text.length - at + 1);
        // 看不见的字和域走法一样，两种轮着来。
        return nth % 2 === 0
          ? { at, what: "field", end }
          : { at, what: "hidden", end, why: "hidden" };
      }
      if (random(4) === 0) {
        return { at, what: "bookmark_start", source: `${nth}` };
      }
      return note(at, nth);
    }).sort((one, other) => one.at - other.at);
    let { length } = text;
    let caret = random(length + 1);
    const edits = Array.from({ length: 1 + random(6) }, () => {
      // 多半接着打、接着删，偶尔换个地方。
      if (random(5) === 0) caret = random(length + 1);
      const words = "一二三".slice(0, random(4));
      const start = random(2) ? Math.max(0, caret - random(3)) : caret;
      const end = random(3) ? caret : Math.min(length, caret + random(3));
      length += words.length + start - end;
      caret = start + words.length;
      return { start, end, text: words, before_anchors: random(2) === 0 };
    });
    const { typed, sent, changes } = bothWays(shown(text, anchors), edits);
    const what = JSON.stringify({ text, anchors, edits, changes });
    expect(sent, what).toEqual(typed);
    if (changes.length < edits.length) merged += 1;
  }
  // 能并的确实并了。
  expect(merged).toBeGreaterThan(2000);
});
