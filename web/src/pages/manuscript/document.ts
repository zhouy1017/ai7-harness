import { type Node as ProseMirrorNode, Schema, Slice } from "prosemirror-model";
import { ReplaceStep, Transform } from "prosemirror-transform";
import type { Anchor } from "../../generated/Anchor";
import type { DraftParagraph } from "../../generated/DraftParagraph";
import type { EditChange } from "../../generated/EditChange";
import type { Paragraph } from "../../generated/Paragraph";
import type { ParagraphId } from "../../generated/ParagraphId";
import type { Part } from "../../generated/Part";
import type { Position } from "../../generated/Position";
import type { TableCell } from "../../generated/TableCell";
import type { TextChange } from "../../generated/TextChange";
import type { TextChanges } from "../../generated/TextChanges";

// 稿件在编辑器里的样子，和 `EditChange` 作用在上面的结果。规则照 `crates/ai7-manuscript/src/edit/`，
// 两边用同一份随机序列核对（`tests/fast/edit/carried.json`）。这里不碰页面。

/** 编辑器里的一段。分章不归编辑器管。 */
export interface Shown extends Pick<
  Paragraph,
  "id" | "text" | "level" | "anchors" | "cell"
> {
  part: Part;
}

/**
 * 夹在字中间的东西，只记有的那几段。不放进编辑器的文档：放进去要占位置，和服务数的就对不上了。
 */
export type Anchors = Map<ParagraphId, Anchor[]>;

/** 脚注、尾注排在正文后面，各成一块。 */
const NOTES: Part[] = ["footnote", "endnote"];

export const schema = new Schema({
  nodes: {
    doc: { content: "(stretch | paragraph | table)* notes*" },
    // 正文挨着的一百来段。只为浏览器省事，和稿件的意思没有关系，见 `inStretches`。
    stretch: {
      content: "(paragraph | table)*",
      toDOM: () => ["div", { class: "ai7-stretch" }, 0],
    },
    paragraph: {
      content: "text*",
      whitespace: "pre",
      attrs: {
        id: {},
        level: { default: 0 },
        part: { default: "body" },
        cell: { default: null },
      },
      parseDOM: [
        {
          tag: "p[data-id]",
          preserveWhitespace: "full",
          getAttrs: ({ dataset }) => ({
            id: dataset.id,
            level: Number(dataset.level ?? 0),
          }),
        },
      ],
      toDOM: ({ attrs: { id, level } }) => [
        "p",
        { "data-id": id, ...(level > 0 && { "data-level": level }) },
        0,
      ],
    },
    // 只能看：表格的字由导出原样带回去，服务也不收对它的改动。
    table: {
      content: "row*",
      isolating: true,
      toDOM: () => [
        "table",
        { class: "ai7-table", contenteditable: "false" },
        ["tbody", 0],
      ],
    },
    row: { content: "cell*", toDOM: () => ["tr", 0] },
    cell: {
      content: "paragraph*",
      attrs: { rowspan: { default: 1 }, colspan: { default: 1 } },
      toDOM: ({ attrs }) => ["td", attrs, 0],
    },
    notes: {
      content: "paragraph*",
      isolating: true,
      attrs: { part: {} },
      toDOM: ({ attrs: { part } }) => [
        "section",
        { class: "ai7-notes", "data-part": part },
        0,
      ],
    },
    text: {},
  },
});

export const idOf = (node: ProseMirrorNode) => node.attrs.id as ParagraphId;

/** 从头排出一份文档。编辑器里用的还要过一遍 `inStretches`。 */
export function docOf(all: readonly Shown[]): {
  doc: ProseMirrorNode;
  anchors: Anchors;
} {
  const anchors: Anchors = new Map();
  for (const one of all) {
    if (one.anchors.length > 0) anchors.set(one.id, one.anchors);
  }
  const blocks: ProseMirrorNode[] = [];
  const body = all.filter(({ part }) => part === "body");
  for (let nth = 0; nth < body.length;) {
    const table = body[nth]!.cell?.table;
    if (table === undefined) {
      blocks.push(paragraphOf(body[nth]!));
      nth += 1;
      continue;
    }
    const from = nth;
    while (body[nth]?.cell?.table === table) nth += 1;
    blocks.push(tableOf(body.slice(from, nth)));
  }
  for (const part of NOTES) {
    const notes = all.filter((one) => one.part === part).map(paragraphOf);
    if (notes.length > 0) blocks.push(schema.node("notes", { part }, notes));
  }
  return { doc: schema.node("doc", null, blocks), anchors };
}

/** 一截最多分到几段。改来改去会多会少，多过一倍才重新分。 */
const STRETCH = 128;

/**
 * 把正文一截一截地包起来，编辑器里的文档都是这样。
 *
 * 一万多段都挨着放，按一个字浏览器就要把它们挨个看一遍，百万字的稿子一次要 20 多毫秒。包起来以后，
 * 它只看字所在的那一截。段落一段不少，都在页面上，看起来也一样。
 */
export function inStretches(
  doc: ProseMirrorNode,
  size = STRETCH,
): ProseMirrorNode {
  const body = doc.children.filter(({ type }) => type.name !== "notes");
  const all: ProseMirrorNode[] = [];
  // 一段也没有时也要有一截，加的段才有地方放。
  for (let nth = 0; nth === 0 || nth < body.length; nth += size) {
    all.push(schema.node("stretch", null, body.slice(nth, nth + size)));
  }
  return schema.node("doc", null, [...all, ...doc.children.slice(body.length)]);
}

/** 哪一截太长了就分开。每次动过段落以后叫。 */
export function evenOut(tr: Transform, size = STRETCH): void {
  const seams: number[] = [];
  tr.doc.forEach((node, offset) => {
    if (node.type.name !== "stretch" || node.childCount <= 2 * size) return;
    node.forEach((_, inside, nth) => {
      if (nth > 0 && nth % size === 0) seams.push(offset + 1 + inside);
    });
  });
  for (const seam of seams.reverse()) tr.split(seam);
}

function paragraphOf({ id, level, part, cell, text }: Shown): ProseMirrorNode {
  const content = text ? [schema.text(text)] : [];
  return schema.node("paragraph", { id, level, part, cell }, content);
}

/** 没有字的格子不在稿件里，照行数、列数补上空的。 */
function tableOf(all: readonly Shown[]): ProseMirrorNode {
  const { rows, columns } = all[0]!.cell!;
  const cells = new Map<number, { at: TableCell; inside: Shown[] }>();
  const taken = new Set<number>();
  for (const one of all) {
    const at = one.cell!;
    const spot = at.row * columns + at.column;
    const known = cells.get(spot);
    if (known) {
      known.inside.push(one);
      continue;
    }
    cells.set(spot, { at, inside: [one] });
    for (let row = at.row; row < at.row + at.row_span; row += 1) {
      for (let nth = at.column; nth < at.column + at.column_span; nth += 1) {
        taken.add(row * columns + nth);
      }
    }
  }
  const lines = Array.from({ length: rows }, (_, row) => {
    const line: ProseMirrorNode[] = [];
    for (let spot = row * columns; spot < (row + 1) * columns; spot += 1) {
      const cell = cells.get(spot);
      if (cell) {
        const { row_span: rowspan, column_span: colspan } = cell.at;
        const inside = cell.inside.map(paragraphOf);
        line.push(schema.node("cell", { rowspan, colspan }, inside));
      } else if (!taken.has(spot)) {
        line.push(schema.node("cell"));
      }
    }
    return schema.node("row", null, line);
  });
  return schema.node("table", null, lines);
}

/** 按先后走过每一段，`position` 是段前的位置。`each` 返回 `false` 就到此为止。 */
export function eachParagraph(
  doc: ProseMirrorNode,
  each: (node: ProseMirrorNode, position: number) => unknown,
): void {
  const walk = (parent: ProseMirrorNode, start: number): boolean => {
    let position = start;
    for (let nth = 0; nth < parent.childCount; nth += 1) {
      const node = parent.child(nth);
      const goesOn = node.isTextblock
        ? each(node, position) !== false
        : walk(node, position + 1);
      if (!goesOn) return false;
      position += node.nodeSize;
    }
    return true;
  };
  walk(doc, 0);
}

/** 现在的全部段落。 */
export function shownIn(doc: ProseMirrorNode, anchors: Anchors): Shown[] {
  const all: Shown[] = [];
  eachParagraph(doc, (node) => {
    const id = idOf(node);
    all.push({
      id,
      text: node.textContent,
      level: node.attrs.level as number,
      part: node.attrs.part as Part,
      cell: node.attrs.cell as TableCell | null,
      anchors: anchors.get(id) ?? [],
    });
  });
  return all;
}

/** 这一段在哪里。 */
export function locate(
  doc: ProseMirrorNode,
  id: ParagraphId | null,
): { node: ProseMirrorNode; position: number } | undefined {
  let found: { node: ProseMirrorNode; position: number } | undefined;
  eachParagraph(doc, (node, position) => {
    if (node.attrs.id !== id) return true;
    found = { node, position };
    return false;
  });
  return found;
}

/** 稿件里的一处，在编辑器的文档里从哪到哪。那一段不在，或者位置超出了，就没有。 */
export function placeOf(
  doc: ProseMirrorNode,
  { paragraph, start, end }: Position,
): { from: number; to: number } | undefined {
  const found = locate(doc, paragraph);
  if (!found || end > found.node.content.size) return undefined;
  const { position } = found;
  return { from: position + 1 + start, to: position + 1 + end };
}

/** 依次做完几项改动。挨着的几段一起删，不然删一段就要把全书走一遍。 */
export function applyEach(
  tr: Transform,
  anchors: Anchors,
  changes: readonly EditChange[],
): void {
  for (let nth = 0; nth < changes.length;) {
    const change = changes[nth]!;
    const many = change.kind === "remove" ? together(tr.doc, changes, nth) : 1;
    if (many > 1) {
      const from = locate(tr.doc, idsOf(change)[0]!)!.position;
      const last = locate(tr.doc, idsOf(changes[nth + many - 1]!)[0]!)!;
      tr.delete(from, last.position + last.node.nodeSize);
      for (const one of changes.slice(nth, nth + many)) {
        anchors.delete(idsOf(one)[0]!);
      }
    } else {
      apply(tr, anchors, change);
    }
    nth += many;
  }
}

/** 从第 `nth` 项起，有几项是依次删掉挨着的几段。 */
function together(
  doc: ProseMirrorNode,
  changes: readonly EditChange[],
  nth: number,
): number {
  const { position } =
    locate(doc, idsOf(changes[nth]!)[0]!) ?? ({ position: -1 } as const);
  if (position < 0) return 1;
  const $first = doc.resolve(position);
  let count = 0;
  for (let index = $first.index(); index < $first.parent.childCount;) {
    const change = changes[nth + count];
    const node = $first.parent.child(index);
    if (change?.kind !== "remove" || node.attrs.id !== change.paragraph) break;
    count += 1;
    index += 1;
  }
  return Math.max(count, 1);
}

/**
 * 把一项改动做到文档和锚点上，正文分没分成一截一截的都行。
 * 稿件里没有那一段时抛错：改动不是照这份稿件排的。
 */
export function apply(
  tr: Transform,
  anchors: Anchors,
  change: EditChange,
): void {
  const at = (id: ParagraphId | null) => {
    const found = locate(tr.doc, id);
    if (!found) throw new Error("没有这一段");
    return found;
  };
  /** 新段放在哪一段后面。不能放进表格里，放在整个表格后面。 */
  const behind = (after: ParagraphId | null) => {
    if (after === null) {
      const whole = tr.doc.firstChild?.type.name === "stretch";
      return { position: whole ? 1 : 0, part: "body" };
    }
    const { node, position } = at(after);
    const { part, cell } = node.attrs as Shown;
    if (!cell) return { position: position + node.nodeSize, part };
    const $after = tr.doc.resolve(position);
    let depth = $after.depth;
    while ($after.node(depth).type.name !== "table") depth -= 1;
    return { position: $after.after(depth), part };
  };
  switch (change.kind) {
    case "text": {
      const { paragraph, start, end, text } = change;
      const from = at(paragraph).position + 1;
      if (text) tr.replaceWith(from + start, from + end, schema.text(text));
      else tr.delete(from + start, from + end);
      moveAnchors(anchors, change);
      break;
    }
    case "split": {
      const { paragraph, at: seam, new: id, kept, before_anchors } = change;
      const { node, position } = at(paragraph);
      tr.split(position + 1 + seam, 1, [
        {
          type: node.type,
          attrs: { ...node.attrs, id: kept === "front" ? id : paragraph },
        },
      ]);
      if (kept === "rear") tr.setNodeAttribute(position, "id", id);
      const old = anchors.get(paragraph);
      if (!old) break;
      const front: Anchor[] = [];
      const rear: Anchor[] = [];
      /** 停在接缝上的归不归前一半：注号和图看光标，从这里盖起的不归，别的跟着原来的段号。 */
      const stopsInFront = (one: Anchor): boolean => {
        if (isSeen(one)) return !before_anchors;
        if (covers(one) && one.end > seam) return false;
        return kept === "front";
      };
      for (const one of old) {
        const stays = one.at === seam ? stopsInFront(one) : one.at < seam;
        if (!stays) rear.push(one);
        else if (!covers(one) || one.end <= seam) front.push(one);
        else {
          // 跨过接缝的域截到接缝为止；看不见的字两半都还标着，不然后一半就成了看得见的普通字。
          front.push({ ...one, end: seam });
          if (one.what === "hidden") rear.push({ ...one, at: seam });
        }
      }
      put(anchors, kept === "front" ? paragraph : id, front);
      const moved = shifted(rear, (spot) => spot - seam);
      put(anchors, kept === "front" ? id : paragraph, moved);
      break;
    }
    case "merge": {
      const front = at(change.front);
      const rear = at(change.rear);
      const seam = front.node.content.size;
      const [from, to] = [front.position + 1 + seam, rear.position + 1];
      let count = 0;
      tr.doc.nodesBetween(from, to, ({ isTextblock }) => {
        if (isTextblock) count += 1;
        return !isTextblock;
      });
      if (count !== 2) throw new Error("两段不挨着");
      // 两段可能分在两截里，那就连这两截也并起来。
      tr.step(new ReplaceStep(from, to, Slice.empty));
      const kept = change.kept === "front" ? front.node : rear.node;
      for (const name of ["id", "level"]) {
        if (front.node.attrs[name] !== kept.attrs[name]) {
          tr.setNodeAttribute(front.position, name, kept.attrs[name]);
        }
      }
      const all = rejoined(
        anchors.get(change.front) ?? [],
        shifted(anchors.get(change.rear) ?? [], (spot) => spot + seam),
        seam,
      );
      anchors.delete(change.front);
      anchors.delete(change.rear);
      put(anchors, idOf(kept), all);
      break;
    }
    case "insert": {
      const { position, part } = behind(change.after);
      const all = change.paragraphs.map(({ id, text, level }) =>
        schema.node(
          "paragraph",
          { id, level, part },
          text ? [schema.text(text)] : [],
        ),
      );
      tr.insert(position, all);
      break;
    }
    case "remove": {
      const { node, position } = at(change.paragraph);
      tr.delete(position, position + node.nodeSize);
      anchors.delete(change.paragraph);
      break;
    }
    case "move": {
      const { node, position } = at(change.paragraph);
      const { position: to } = behind(change.after);
      tr.delete(position, position + node.nodeSize);
      tr.insert(to > position ? to - node.nodeSize : to, node);
      break;
    }
    case "level":
      tr.setNodeAttribute(at(change.paragraph).position, "level", change.level);
      break;
    case "chapter":
      break;
  }
}

/** 依次做完几份改动，给出做完的样子，和每一份动到的各段在它之前的文字。 */
export function applyAll(
  all: readonly Shown[],
  edits: readonly (readonly EditChange[])[],
): { all: Shown[]; befores: DraftParagraph[][] } {
  const { doc, anchors } = docOf(all);
  const tr = new Transform(doc);
  const befores = edits.map((changes) => {
    const before = textsOf(tr.doc, changes.flatMap(idsOf));
    applyEach(tr, anchors, changes);
    return before;
  });
  return { all: shownIn(tr.doc, anchors), befores };
}

/** 一段的头几个字，让编辑认得出是哪一段。 */
export const beginning = (text: string): string => {
  const all = [...text];
  return all.length > 20 ? `${all.slice(0, 20).join("")}…` : text;
};

/** 一项改动动到的段，包括新加的。 */
export function idsOf(change: EditChange): ParagraphId[] {
  switch (change.kind) {
    case "merge":
      return [change.front, change.rear];
    case "insert":
      return change.paragraphs.map(({ id }) => id);
    case "split":
      return [change.paragraph, change.new];
    default:
      return [change.paragraph];
  }
}

/** 一段里换了几个字，这一段的锚点跟着挪。 */
export function moveAnchors(anchors: Anchors, change: TextChange): void {
  const old = anchors.get(change.paragraph);
  if (old) put(anchors, change.paragraph, anchorsAfter(old, change));
}

/** 看得见的锚点。光标要分清在它哪一边，字才写在对的一边。 */
export const isSeen = ({ what }: Anchor): boolean =>
  what === "note" || what === "image";

/**
 * 盖着一截字的锚点：域，和原件里看不见的字。改字时两种的规矩一样，从中间拆开、再并回来时不一样，
 * 见 `apply`。别的只停在一处。
 */
export const covers = (
  one: Anchor,
): one is Extract<Anchor, { what: "field" | "hidden" }> =>
  one.what === "field" || one.what === "hidden";

/** 换了几个字以后，这一段的锚点各在哪里。夹在换掉的字里的挪到新字后面，不丢。 */
export function anchorsAfter(
  all: readonly Anchor[],
  {
    start,
    end,
    text,
    before_anchors,
  }: Pick<TextChange, "start" | "end" | "text" | "before_anchors">,
): Anchor[] {
  const after = start + text.length;
  const to = (spot: number) =>
    spot <= start ? spot : Math.max(spot, end) - end + after;
  const moved = shifted(all, to);
  if (text) {
    moved.forEach((one, nth) => {
      if (all[nth]!.at !== start) return;
      // 在它开头以前打的字不算它盖着的。
      const opens = covers(one) && start === end && one.end > after;
      if (opens || (before_anchors && isSeen(one))) one.at = after;
    });
  }
  return moved.sort((one, other) => one.at - other.at);
}

/**
 * 两段的锚点并到一起。看不见的字被拆成两截的，接成一截：前一截到接缝为止、后一截从接缝开始，藏法又
 * 一样的才接。
 */
function rejoined(
  front: readonly Anchor[],
  rear: readonly Anchor[],
  seam: number,
): Anchor[] {
  const left = [...rear];
  const all = front.map((one) => {
    if (one.what !== "hidden" || one.at === seam || one.end !== seam) {
      return one;
    }
    const nth = left.findIndex(
      (other) =>
        other.what === "hidden" &&
        other.at === seam &&
        other.end > seam &&
        other.why === one.why,
    );
    return nth < 0 ? one : { ...left.splice(nth, 1)[0]!, at: one.at };
  });
  return [...all, ...left];
}

function put(anchors: Anchors, id: ParagraphId, all: Anchor[]): void {
  if (all.length > 0) anchors.set(id, all);
  else anchors.delete(id);
}

function shifted(all: readonly Anchor[], to: (at: number) => number): Anchor[] {
  return all.map((one) =>
    covers(one)
      ? { ...one, at: to(one.at), end: to(one.end) }
      : { ...one, at: to(one.at) },
  );
}

/**
 * 一处位置跟着一项改动挪到哪里；改动碰到了它，就没有。`doc` 是改之前的。
 * 编辑器的每个事务都带着做了哪几项（`editor.ts` 的 `changesIn`），标记照着挪就和服务一样。
 */
export function follow(
  doc: ProseMirrorNode,
  change: EditChange,
  position: Position,
): Position | undefined {
  const { paragraph, start, end } = position;
  switch (change.kind) {
    case "text": {
      if (change.paragraph !== paragraph || change.start >= end) {
        // 空的位置正好在加字的地方，跟着后面的字走。
        const behind = change.paragraph === paragraph && change.end <= start;
        if (!behind) return position;
      } else if (change.end > start) return undefined;
      const by = change.text.length + change.start - change.end;
      return { paragraph, start: start + by, end: end + by };
    }
    case "split": {
      if (change.paragraph !== paragraph) return position;
      const { at, kept } = change;
      const ids = { front: paragraph, rear: paragraph };
      ids[kept === "front" ? "rear" : "front"] = change.new;
      if (end <= at) return { paragraph: ids.front, start, end };
      if (start < at) return undefined;
      return { paragraph: ids.rear, start: start - at, end: end - at };
    }
    case "merge": {
      const { front, rear, kept } = change;
      if (paragraph !== front && paragraph !== rear) return position;
      const by = paragraph === rear ? locate(doc, front)!.node.content.size : 0;
      return {
        paragraph: kept === "front" ? front : rear,
        start: start + by,
        end: end + by,
      };
    }
    case "remove":
      return change.paragraph === paragraph ? undefined : position;
    default:
      return position;
  }
}

/** 这几项改动动到的、本来就有的各段，现在的文字。 */
export function textsOf(
  doc: ProseMirrorNode,
  ids: Iterable<ParagraphId>,
): DraftParagraph[] {
  const wanted = new Set(ids);
  const all: DraftParagraph[] = [];
  eachParagraph(doc, (node) => {
    const id = idOf(node);
    if (wanted.has(id)) all.push({ id, text: node.textContent });
  });
  return all;
}

/** 把服务说的“动过哪几段”并进手里的全部段落。 */
export function changed(
  all: readonly Shown[],
  { removed, changed }: Extract<TextChanges, { kind: "some" }>,
): Shown[] {
  const gone = new Set([
    ...removed,
    ...changed.map(({ paragraph }) => paragraph.id),
  ]);
  const left = all.filter(({ id }) => !gone.has(id));
  // 排在同一段后面的，先来的在前；它们自己后面也可能还排着别的。
  const after = new Map<ParagraphId | Part, Shown[]>();
  for (const { part, after: id, paragraph } of changed) {
    const key = id ?? part;
    const { text, level, anchors, cell } = paragraph;
    const one = { id: paragraph.id, text, level, anchors, cell, part };
    after.set(key, [...(after.get(key) ?? []), one]);
  }
  const now: Shown[] = [];
  const add = (one: Shown): void => {
    now.push(one);
    after.get(one.id)?.forEach(add);
  };
  for (const part of ["body", ...NOTES] as const) {
    after.get(part)?.forEach(add);
    left.filter((one) => one.part === part).forEach(add);
  }
  return now;
}
