import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { Transform } from "prosemirror-transform";
import type { EditChange } from "../../src/generated/EditChange";
import type { ParagraphId } from "../../src/generated/ParagraphId";
import type { Position } from "../../src/generated/Position";
import {
  apply,
  applyEach,
  docOf,
  follow,
  type Shown,
  shownIn,
} from "../../src/pages/manuscript/document";

/** 服务那边算好的答案，见 `tests/fast/edit/random.rs`。 */
const ANSWERS = fileURLToPath(
  new URL("../../../tests/fast/edit/carried.json", import.meta.url),
);

interface Answers {
  seed: number;
  start: Shown[];
  rounds: {
    changes: EditChange[];
    from: Position[];
    to: (Position | null)[];
    order: ParagraphId[];
    changed: Shown[];
  }[];
}

test("随机改上两百次，段落、锚点和位置都和服务算的一样", () => {
  const answers = JSON.parse(readFileSync(ANSWERS, "utf8")) as Answers;
  expect(answers.rounds.length).toBe(200);
  const state = docOf(answers.start);
  let { doc } = state;
  const { anchors } = state;
  let expected = new Map(answers.start.map((one) => [one.id, one]));
  answers.rounds.forEach(({ changes, from, to, order, changed }, nth) => {
    const what = `第 ${nth} 次，${changes.map(({ kind }) => kind).join("、")}`;
    // 一起做和一项一项做，做完一样。
    const together = new Transform(doc);
    const beside = new Map(anchors);
    applyEach(together, beside, changes);
    let moved: (Position | undefined)[] = from;
    for (const change of changes) {
      moved = moved.map((one) => one && follow(doc, change, one));
      const tr = new Transform(doc);
      apply(tr, anchors, change);
      doc = tr.doc;
    }
    expect(
      moved.map((one) => one ?? null),
      what,
    ).toEqual(to);
    doc.check();
    expect(shownIn(together.doc, beside), what).toEqual(shownIn(doc, anchors));
    for (const one of changed) expected.set(one.id, one);
    expected = new Map(order.map((id) => [id, expected.get(id)!]));
    expect(shownIn(doc, anchors), what).toEqual([...expected.values()]);
  });
});
