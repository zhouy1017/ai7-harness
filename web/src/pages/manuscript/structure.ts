import type { Node as ProseMirrorNode, ResolvedPos } from "prosemirror-model";
import type { EditChange } from "../../generated/EditChange";
import type { ParagraphId } from "../../generated/ParagraphId";
import type { Part } from "../../generated/Part";
import { randomId } from "../../transport/id";
import { type Anchors, eachParagraph, idOf } from "./document";

/** 为什么做不了：碰到了表格，或者会把两条注并成一条。 */
export type NotAllowed = "table" | "notes";

export interface Rewrite {
  changes: EditChange[];
  /** 做完以后光标在哪里。 */
  caret: { paragraph: ParagraphId; at: number };
}

/**
 * 把 `from..to` 换成这几行，要做哪几项改动。回车是换成两个空行，跨段删除和并段是换成一个空行，
 * 一次粘贴几段也是它。所有动段落的编辑都走这里。
 */
export function rewrite(
  doc: ProseMirrorNode,
  anchors: Anchors,
  from: number,
  to: number,
  lines: readonly string[],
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
  ): void => {
    if (start < end || text) {
      changes.push({ kind: "text", paragraph, start, end, text });
    }
  };
  /** 空出来的那一半不留标题的样子。 */
  const plain = (paragraph: ParagraphId, words: string): void => {
    if (!words.trim() && top.attrs.level > 0) {
      changes.push({ kind: "level", paragraph, level: 0 });
    }
  };
  let [front, rear] = [idOf(top), idOf(bottom)];

  if (inside.length === 1) {
    if (lines.length === 1) {
      text(front, start, end, first);
      return { changes, caret: { paragraph: front, at: start + first.length } };
    }
    text(front, start, end, first + last);
    // 一条注的头一段总是它，正文里的号码认的是它。
    const kept =
      isBlank(head + first) && !isBlank(last + tail) && !heads.has(front)
        ? "rear"
        : "front";
    const added = randomId<ParagraphId>();
    changes.push({
      kind: "split",
      paragraph: front,
      at: start + first.length,
      new: added,
      kept,
    });
    if (kept === "front") rear = added;
    else front = added;
    plain(added, kept === "front" ? last + tail : head + first);
  } else {
    text(front, start, top.content.size, first);
    text(rear, 0, end, lines.length === 1 ? "" : last);
    for (const one of inside.slice(1, -1)) {
      changes.push({ kind: "remove", paragraph: idOf(one) });
    }
    if (lines.length === 1) {
      const kept =
        isBlank(head + first) && !isBlank(tail) && !heads.has(front)
          ? "rear"
          : "front";
      changes.push({ kind: "merge", front, rear, kept });
      const paragraph = kept === "front" ? front : rear;
      return { changes, caret: { paragraph, at: start + first.length } };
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
  return { changes, caret: { paragraph: rear, at: last.length } };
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
