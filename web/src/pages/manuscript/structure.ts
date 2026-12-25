import type { Node as ProseMirrorNode, ResolvedPos } from "prosemirror-model";
import type { EditChange } from "../../generated/EditChange";
import type { ParagraphId } from "../../generated/ParagraphId";
import type { Part } from "../../generated/Part";
import { randomId } from "../../transport/id";
import {
  type Anchors,
  eachParagraph,
  idOf,
  isSeen,
  type Shown,
} from "./document";

/** 为什么做不了：碰到了表格，或者会把两条注并成一条。 */
export type NotAllowed = "table" | "notes";

export interface Rewrite {
  changes: EditChange[];
  /** 做完以后光标在哪里，在那一处的注号和图前面还是后面。 */
  caret: { paragraph: ParagraphId; at: number; ahead: boolean };
}

/**
 * 把 `from..to` 换成这几行，要做哪几项改动。回车是换成两个空行，跨段删除和并段是换成一个空行，
 * 一次粘贴几段也是它。所有动段落的编辑都走这里。没有选字时，`ahead` 是光标在注号和图前面。
 */
export function rewrite(
  doc: ProseMirrorNode,
  anchors: Anchors,
  from: number,
  to: number,
  lines: readonly string[],
  ahead: boolean,
): Rewrite | NotAllowed {
  const $from = doc.resolve(from);
  const $to = doc.resolve(to);
  if (!$from.parent.isTextblock || !$to.parent.isTextblock) return "table";
  const inside = paragraphsBetween(doc, $from, $to);
  if (inside.some(({ attrs }) => attrs.cell)) return "table";
  const heads = headsOfNotes(anchors);
  const joined = inside.slice(1);
  if (joined.some((one) => one.attrs.part !== $from.parent.attrs.part)) {
    return "notes";
  }
  if (joined.some((one) => heads.has(idOf(one)))) return "notes";

  const top = $from.parent;
  const bottom = $to.parent;
  const [start, end] = [$from.parentOffset, $to.parentOffset];
  const head = top.textContent.slice(0, start);
  const tail = bottom.textContent.slice(end);
  const first = lines[0]!;
  const last = lines.at(-1)!;
  const between = lines.slice(1, -1);
  const changes: EditChange[] = [];
  const text = (
    paragraph: ParagraphId,
    start: number,
    end: number,
    text: string,
    before_anchors: boolean,
  ): void => {
    if (start < end || text) {
      const range = { paragraph, start, end };
      changes.push({ kind: "text", ...range, text, before_anchors });
    }
  };
  /** 删完以后，光标前面有没有注号和图。 */
  const seenBefore = (paragraph: ParagraphId): boolean =>
    (anchors.get(paragraph) ?? []).some(
      (one) => isSeen(one) && one.at >= start,
    );
  /** 空出来的那一半不留标题的样子。 */
  const plain = (paragraph: ParagraphId, words: string): void => {
    if (!words.trim() && top.attrs.level > 0) {
      changes.push({ kind: "level", paragraph, level: 0 });
    }
  };
  let [front, rear] = [idOf(top), idOf(bottom)];

  if (inside.length === 1) {
    if (lines.length === 1) {
      // 选了字的，停在选区开头的注号不算在里面。
      text(front, start, end, first, start === end && ahead);
      return {
        changes,
        caret: { paragraph: front, at: start + first.length, ahead: true },
      };
    }
    // 一条注的头一段总是它，正文里的号码认的是它。
    const kept =
      isBlank(head + first) && !isBlank(last + tail) && !heads.has(front)
        ? "rear"
        : "front";
    const added = randomId<ParagraphId>();
    changes.push({
      kind: "split",
      paragraph: front,
      at: start,
      new: added,
      kept,
      before_anchors: start === end && ahead,
    });
    if (kept === "front") rear = added;
    else front = added;
    // 先拆再改字：注号已经各在一边，前一半的都在加的字前面，后一半的都在后面。
    text(front, start, start, first, false);
    text(rear, 0, end - start, last, true);
    plain(added, kept === "front" ? last + tail : head + first);
  } else {
    text(front, start, top.content.size, first, false);
    // 这里的注号都在接缝后面。
    text(rear, 0, end, lines.length === 1 ? "" : last, true);
    for (const one of inside.slice(1, -1)) {
      changes.push({ kind: "remove", paragraph: idOf(one) });
    }
    if (lines.length === 1) {
      const kept =
        isBlank(head + first) && !isBlank(tail) && !heads.has(front)
          ? "rear"
          : "front";
      changes.push({ kind: "merge", front, rear, kept });
      const caret = {
        paragraph: kept === "front" ? front : rear,
        at: start + first.length,
        ahead: !!first || !seenBefore(idOf(top)),
      };
      return { changes, caret };
    }
  }
  if (between.length > 0) {
    const paragraphs = between.map((text) => ({
      id: randomId<ParagraphId>(),
      text,
      level: 0,
    }));
    changes.push({ kind: "insert", after: front, paragraphs });
  }
  return { changes, caret: { paragraph: rear, at: last.length, ahead: true } };
}

const isBlank = (text: string): boolean => !text.trim();

/** 正文里的号码指着的那些段。 */
export function headsOfNotes(anchors: Anchors): Map<ParagraphId, ParagraphId> {
  const heads = new Map<ParagraphId, ParagraphId>();
  for (const [paragraph, all] of anchors) {
    for (const one of all) {
      if (one.what === "note") heads.set(one.note, paragraph);
    }
  }
  return heads;
}

/**
 * 号码已经不在正文里的这几条注：`own` 是号码原来指着的段，确实是它们的；`unclear` 是紧跟在后面、
 * 没有号码的段，可能是同一条注的下一段，也可能是别的注留下的，稿件里没有记，分不清。
 */
export function leftNotes(
  all: readonly Shown[],
  heads: readonly ParagraphId[],
): { own: ParagraphId[]; unclear: Shown[] } {
  const pointed = headsOfNotes(
    new Map(all.map(({ id, anchors }) => [id, anchors])),
  );
  const left = new Set(heads.filter((id) => !pointed.has(id)));
  const own: ParagraphId[] = [];
  const unclear: Shown[] = [];
  let behind = false;
  let part: Part = "body";
  for (const one of all) {
    if (one.part !== part || pointed.has(one.id)) behind = false;
    ({ part } = one);
    if (left.has(one.id)) {
      own.push(one.id);
      behind = true;
    } else if (behind) {
      unclear.push(one);
    }
  }
  return { own, unclear };
}

function paragraphsBetween(
  doc: ProseMirrorNode,
  $from: ResolvedPos,
  $to: ResolvedPos,
): ProseMirrorNode[] {
  if ($from.sameParent($to)) return [$from.parent];
  const all: ProseMirrorNode[] = [];
  doc.nodesBetween($from.pos, $to.pos, (node) => {
    if (node.isTextblock) all.push(node);
    return !node.isTextblock;
  });
  return all;
}

/** 紧挨着的前一段或后一段的接缝：从哪里到哪里删掉，两段就并起来。到头了就没有。 */
export function seamBeside(
  doc: ProseMirrorNode,
  $caret: ResolvedPos,
  side: "before" | "after",
): { from: number; to: number } | undefined {
  let last: number | undefined;
  let found: { from: number; to: number } | undefined;
  const here = $caret.before();
  eachParagraph(doc, (node, position) => {
    const end = position + 1 + node.content.size;
    if (side === "before" && position === here && last !== undefined) {
      found = { from: last, to: position + 1 };
    }
    if (side === "after" && last === $caret.end() && position > here) {
      found ??= { from: last, to: position + 1 };
    }
    last = end;
  });
  return found;
}

/** 选中的各段。`parts` 里哪一部分都行，表格里的不算。 */
export function selectedParagraphs(
  doc: ProseMirrorNode,
  $from: ResolvedPos,
  $to: ResolvedPos,
): { id: ParagraphId; level: number; part: Part }[] {
  if (!$from.parent.isTextblock || !$to.parent.isTextblock) return [];
  return paragraphsBetween(doc, $from, $to)
    .filter(({ attrs }) => !attrs.cell)
    .map(({ attrs }) => ({
      id: attrs.id,
      level: attrs.level,
      part: attrs.part,
    }));
}
