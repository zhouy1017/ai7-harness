import {
  Slice,
  type Node as ProseMirrorNode,
  type ResolvedPos,
} from "prosemirror-model";
import type { Transaction } from "prosemirror-state";
import { ReplaceStep } from "prosemirror-transform";
import type { Anchor } from "../../generated/Anchor";
import type { EditChange } from "../../generated/EditChange";
import type { ParagraphId } from "../../generated/ParagraphId";
import type { TextChange } from "../../generated/TextChange";
import { checkRange } from "../../text/position";
import { anchorsAfter } from "./document";

/** 一处改动，另带被换掉的文字，用来认出“改了又改回去”。 */
export interface Edit extends TextChange {
  removed: string;
}

/** 打好的一处，和那一段的锚点在它前后各是什么样子。 */
export interface Typed {
  readonly edit: Edit;
  readonly was: readonly Anchor[];
  readonly now: readonly Anchor[];
}

/**
 * 一次编辑动作改了哪几处，按先后，后一处的位置以前一处改完后的文字为准。光标在注号哪一边，由编辑器填。
 * 动了段落结构，或者动的是表格里的字，就返回 `undefined`，交给 `structure.ts`。
 */
export function editsOf(transaction: Transaction): Edit[] | undefined {
  const edits: Edit[] = [];
  for (const [index, step] of transaction.steps.entries()) {
    if (!(step instanceof ReplaceStep)) return undefined;
    const before = transaction.docs[index]!;
    const $from = before.resolve(step.from);
    const text = plainText(step.slice);
    if (!inOneParagraph($from, step.to) || text === undefined) return undefined;
    const start = $from.parentOffset;
    const edit = wholeCharacters($from.parent, {
      paragraph: $from.parent.attrs.id as ParagraphId,
      start,
      end: start + step.to - step.from,
      text,
      before_anchors: false,
    });
    if (!edit) return undefined;
    edits.push(edit);
  }
  return edits;
}

function inOneParagraph($from: ResolvedPos, to: number): boolean {
  const { isTextblock, attrs } = $from.parent;
  return isTextblock && !attrs.cell && to <= $from.end();
}

function plainText(slice: Slice): string | undefined {
  if (slice.openStart || slice.openEnd) return undefined;
  let text = "";
  let plain = true;
  slice.content.forEach((node) => {
    if (node.isText) text += node.text!;
    else plain = false;
  });
  return plain ? text : undefined;
}

/** 编辑器比对前后文字时可能切开一个代理对，补成完整的字再提交；补不成的不收。 */
function wholeCharacters(
  paragraph: ProseMirrorNode,
  { paragraph: id, start, end, text, before_anchors }: TextChange,
): Edit | undefined {
  const before = paragraph.textContent;
  if (checkRange(before, { start, end: start }) === "splits_surrogate") {
    start -= 1;
    text = before[start]! + text;
  }
  if (checkRange(before, { start: end, end }) === "splits_surrogate") {
    text += before[end]!;
    end += 1;
  }
  if (/\p{Surrogate}/u.test(text)) return undefined;
  return {
    paragraph: id,
    start,
    end,
    text,
    before_anchors,
    removed: before.slice(start, end),
  };
}

/** 换掉一大块时，换的是哪里、换成哪几行。看不懂的返回 `undefined`。 */
export function linesOf(
  transaction: Transaction,
): { from: number; to: number; lines: string[] } | undefined {
  const [step, ...more] = transaction.steps;
  if (!(step instanceof ReplaceStep) || more.length > 0) return undefined;
  const { from, to, slice } = step;
  const text = plainText(slice);
  if (text !== undefined) return { from, to, lines: [text] };
  // 头尾两段都要是敞开的：在同一截里是一层，跨了两截的，外面还有一层。
  const stretches = slice.content.firstChild?.type.name === "stretch";
  const depth = stretches ? 2 : 1;
  if (slice.openStart !== depth || slice.openEnd !== depth) return undefined;
  const all = stretches
    ? slice.content.content.flatMap(({ children }) => children)
    : slice.content.content;
  if (!all.every(({ isTextblock }) => isTextblock)) return undefined;
  return { from, to, lines: all.map(({ textContent }) => textContent) };
}

/**
 * 接着打的一处收进还没交的几处里：能并就并进最后一处，拼音过程和退格不进历史。
 * 并起来锚点会落到别处的不并，挨着另放一处，和一处一处交的结果一样。
 */
export function take(all: readonly Typed[], next: Typed): Typed[] {
  const last = all.at(-1);
  const edit = last && merge(last.edit, next.edit);
  for (const before_anchors of edit ? [false, true] : []) {
    const one = { ...edit!, before_anchors };
    if (sameAnchors(anchorsAfter(last!.was, one), next.now)) {
      return [
        ...all.slice(0, -1),
        { edit: one, was: last!.was, now: next.now },
      ];
    }
  }
  return [...all, next];
}

/** 要交的改动。改了又改回去的不算；字一样、锚点却挪过的还要交。 */
export const changesOf = (all: readonly Typed[]): EditChange[] =>
  all
    .filter(
      ({ edit, was, now }) =>
        edit.text !== edit.removed || !sameAnchors(was, now),
    )
    .map(({ edit: { removed: _, ...change } }) => ({
      kind: "text",
      ...change,
    }));

const sameAnchors = (one: readonly Anchor[], other: readonly Anchor[]) =>
  one.length === other.length &&
  one.every((anchor, nth) => {
    const { at, ...what } = anchor;
    const { at: otherAt, ...otherWhat } = other[nth]!;
    return at === otherAt && JSON.stringify(what) === JSON.stringify(otherWhat);
  });

/** 后一处紧接着前一处改，并起来是哪一处。不挨着时返回 `undefined`。 */
export function merge(last: Edit, next: Edit): Edit | undefined {
  const lastEnd = last.start + last.text.length;
  if (next.paragraph !== last.paragraph) return undefined;
  if (next.start > lastEnd || next.end < last.start) return undefined;
  // 后一处多碰到的、前一处没有动过的文字：左边几个，右边几个。
  const left = Math.max(0, last.start - next.start);
  const right = Math.max(0, next.end - lastEnd);
  return {
    paragraph: last.paragraph,
    start: last.start - left,
    end: last.end + right,
    text:
      last.text.slice(0, Math.max(0, next.start - last.start)) +
      next.text +
      last.text.slice(Math.max(0, next.end - last.start)),
    before_anchors: last.before_anchors,
    removed:
      next.removed.slice(0, left) +
      last.removed +
      next.removed.slice(next.removed.length - right),
  };
}
