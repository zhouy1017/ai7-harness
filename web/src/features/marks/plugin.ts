// 稿件里的底色。只画模型手里视野附近那几段的标记；打字时跟着字挪，只碰改到的那一段。

import type { Node as ProseMirrorNode } from "prosemirror-model";
import { type EditorState, Plugin, PluginKey } from "prosemirror-state";
import type { Mapping } from "prosemirror-transform";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import type { EditChange } from "../../generated/EditChange";
import type { Mark } from "../../generated/Mark";
import type { MarkId } from "../../generated/MarkId";
import type { ParagraphId } from "../../generated/ParagraphId";
import { follow } from "../../pages/manuscript/document";
import {
  changesIn,
  type Moved,
  movedIn,
  placeOf,
} from "../../pages/manuscript/editor";
import type { HalfPlace } from "../../pages/manuscript/localDrafts";
import type { Model } from "./model";

interface Drawn {
  /** 按段放，打字时只看改到的那一段。 */
  marks: ReadonlyMap<ParagraphId, readonly Mark[]>;
  current: MarkId | undefined;
  set: DecorationSet;
  /** 手里的几次不作数了：稿件整个换过，或者改字碰到了标记。不作数了就要重新读。 */
  stale: number;
  /** 最近一次改动里，光标和选区是怎么动的。 */
  moved: Moved;
}

const key = new PluginKey<Drawn>("ai7-marks");

export function plugin(model: Model): Plugin<Drawn> {
  return new Plugin<Drawn>({
    key,
    state: {
      init: () => ({
        marks: new Map(),
        current: undefined,
        set: DecorationSet.empty,
        stale: 0,
        moved: undefined,
      }),
      apply(tr, was, before) {
        const old = { ...was, moved: movedIn(tr) };
        const given = tr.getMeta(key) as Given | undefined;
        if (given) {
          // 只换了选中的：照现在挪好了的位置重画，不用模型手里那份旧的。
          const marks = given.marks ? byParagraph(given.marks) : old.marks;
          const set = drawn(tr.doc, marks.values(), given.current);
          return {
            ...old,
            marks,
            current: given.current,
            set: DecorationSet.create(tr.doc, set),
          };
        }
        if (!tr.docChanged) return old;
        const changes = changesIn(tr);
        // 换成了服务里的稿件：手里的位置不作数了。
        if (!changes) {
          return {
            ...old,
            marks: new Map(),
            set: DecorationSet.empty,
            stale: old.stale + 1,
          };
        }
        const next = moved(before.doc, tr.doc, changes, old, tr.mapping);
        const { marks, set, lost } = next;
        return { ...old, marks, set, stale: old.stale + (lost ? 1 : 0) };
      },
    },
    props: {
      decorations: (state) => key.getState(state)?.set,
      handleClick(_, __, event) {
        const found = (event.target as Element).closest?.("[data-mark]");
        if (found) model.select(found.getAttribute("data-mark") as MarkId);
        return false;
      },
    },
    view: (view) => watch(model, view),
  });
}

type Held = Drawn["marks"];

/** 模型交给插件的。没有 `marks` 就是只换了选中的那一条。 */
interface Given {
  marks?: readonly Mark[];
  current: MarkId | undefined;
}

function byParagraph(marks: readonly Mark[]): Held {
  const all = new Map<ParagraphId, Mark[]>();
  for (const mark of marks) {
    if (mark.state !== "open" || mark.conflict) continue;
    const list = all.get(mark.position.paragraph);
    if (list) list.push(mark);
    else all.set(mark.position.paragraph, [mark]);
  }
  return all;
}

/** 这几段的装饰。原文和现在的字对不上的不画。 */
function drawn(
  doc: ProseMirrorNode,
  groups: Iterable<readonly Mark[]>,
  current: MarkId | undefined,
): Decoration[] {
  const all: Decoration[] = [];
  for (const marks of groups) {
    const { paragraph } = marks[0]!.position;
    const whole = placeOf(doc, { paragraph, start: 0, end: 0 });
    if (!whole) continue;
    const size = doc.resolve(whole.from).parent.content.size;
    // 定位不上的画在段末，一段一个记号：整段删掉以后能堆几千条。
    const lost = marks.filter((one) => !one.placed);
    const sign = lost.find((one) => one.id === current) ?? lost[0];
    for (const mark of marks) {
      const { start, end } = mark.position;
      const here = mark.id === current ? " ai7-mark-current" : "";
      const attrs = { "data-mark": mark.id };
      if (!mark.placed) {
        if (mark !== sign) continue;
        const at = whole.from + size;
        all.push(widget(at, mark, `ai7-mark-lost${here}`, "位置待确认"));
        continue;
      }
      if (end > size) continue;
      const [from, to] = [whole.from + start, whole.from + end];
      if (doc.textBetween(from, to) !== mark.quote) continue;
      const kind = `ai7-mark ai7-mark-${mark.kind}${here}`;
      if (from === to) {
        all.push(widget(from, mark, `${kind} ai7-mark-insert`, "‸"));
        continue;
      }
      all.push(
        Decoration.inline(from, to, { class: kind, ...attrs }, { id: mark.id }),
      );
    }
  }
  return all;
}

/** 画在注号后面：插进去的字也落在那里。 */
function widget(at: number, mark: Mark, name: string, text: string) {
  return Decoration.widget(
    at,
    () => {
      const span = document.createElement("span");
      span.className = name;
      span.dataset.mark = mark.id;
      span.contentEditable = "false";
      span.textContent = text;
      return span;
    },
    { side: 2, key: `${mark.id} ${name}`, id: mark.id },
  );
}

/** 改了字以后：照 `follow` 挪位置，只重画改到的那几段。 */
function moved(
  before: ProseMirrorNode,
  doc: ProseMirrorNode,
  changes: readonly EditChange[],
  old: Drawn,
  mapping: Mapping,
): Pick<Drawn, "marks" | "set"> & { lost: boolean } {
  let set = old.set.map(mapping, doc);
  let marks: Map<ParagraphId, readonly Mark[]> | undefined;
  let lost = false;
  const touched = new Set<ParagraphId>();
  for (const change of changes) {
    const current = marks ?? old.marks;
    // 在所有底色后面打字，段内位置没变，后面各段的偏移已由 map 更新。
    // 空标记和段末的待确认记号仍走下面的重画。
    if (change.kind === "text") {
      const group = current.get(change.paragraph);
      if (
        !group ||
        group.every(
          ({ placed, position: { start, end } }) =>
            placed && start < end && end <= change.start,
        )
      )
        continue;
    }
    const ids = paragraphsOf(change);
    const held = ids.flatMap((id) => current.get(id) ?? []);
    if (held.length === 0) continue;
    marks ??= new Map(old.marks);
    for (const id of ids) {
      marks.delete(id);
      touched.add(id);
    }
    const groups = new Map<ParagraphId, Mark[]>();
    for (const mark of held) {
      // 碰到了原文的先不画，存好以后再读：改回去了的还是原样。位置待确认的画在段末，不用挪。
      const position = mark.placed
        ? follow(before, change, mark.position)
        : mark.position;
      if (!position) {
        lost = true;
        continue;
      }
      const list = groups.get(position.paragraph) ?? [];
      list.push({ ...mark, position });
      groups.set(position.paragraph, list);
      touched.add(position.paragraph);
    }
    for (const [id, group] of groups) marks.set(id, group);
  }
  if (!marks) return { marks: old.marks, set, lost };
  for (const paragraph of touched) {
    const whole = placeOf(doc, { paragraph, start: 0, end: 0 });
    if (!whole) continue;
    const end = whole.from + doc.resolve(whole.from).parent.content.size;
    set = set.remove(set.find(whole.from, end));
    const held = marks.get(paragraph);
    if (held) set = set.add(doc, drawn(doc, [held], old.current));
  }
  return { marks, set, lost };
}

function paragraphsOf(change: EditChange): ParagraphId[] {
  switch (change.kind) {
    case "split":
      return [change.paragraph, change.new];
    case "merge":
      return [change.front, change.rear];
    case "insert":
      return [];
    default:
      return [change.paragraph];
  }
}

/** 选中的文字，跨段的一段一份。没有选字时只有起止相同的一份。 */
function selection(view: EditorView): Omit<HalfPlace, "whole">[] {
  const { from, to, empty } = view.state.selection;
  const parts: Omit<HalfPlace, "whole">[] = [];
  view.state.doc.nodesBetween(from, to, (node, position) => {
    if (!node.isTextblock) return true;
    const start = Math.max(0, from - position - 1);
    const end = Math.min(node.content.size, to - position - 1);
    if (empty || start < end) {
      parts.push({
        position: { paragraph: node.attrs.id as ParagraphId, start, end },
        cell: !!node.attrs.cell,
        text: node.textContent.slice(start, end),
      });
    }
    return false;
  });
  return parts;
}

/** 视野上下各多画这么多屏。 */
const AROUND = 1;

function watch(model: Model, view: EditorView) {
  let frame = 0;
  let stale = 0;
  const later = () => {
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      model.looked();
    });
  };
  let shown = model.state.value;
  let fresh = false;
  const push = () => {
    if (view.isDestroyed) return;
    // 正在组字时不碰编辑器。
    if (view.composing) {
      setTimeout(push, 200);
      return;
    }
    const { current } = model.state.value;
    const given: Given = { current };
    if (fresh) {
      fresh = false;
      given.marks = model.forText();
    }
    view.dispatch(view.state.tr.setMeta(key, given));
  };
  const stop = model.state.subscribe((state) => {
    const marks = state.near !== shown.near || state.listed !== shown.listed;
    const current = state.current !== shown.current;
    shown = state;
    fresh ||= marks;
    if (marks || current) push();
  });
  const shows = () => model.session.shown && view.dom.offsetHeight > 0;
  const sizes = new ResizeObserver(() => {
    model.show(shows());
    later();
  });
  sizes.observe(view.dom);
  addEventListener("scroll", later, { passive: true });
  addEventListener("resize", later);
  model.attach({
    shown: shows,
    visible: () => visible(view),
    selection: () => selection(view),
    show(paragraph) {
      const found = view.dom.querySelector(`p[data-id="${paragraph}"]`);
      if (!found) return;
      const box = found.getBoundingClientRect();
      // 上边有标题栏盖着。
      if (box.top >= 100 && box.bottom <= innerHeight) return;
      found.scrollIntoView({ block: "center" });
    },
  });
  return {
    update(_: EditorView, { doc, selection }: EditorState) {
      const { stale: now, moved } = key.getState(view.state)!;
      const same = view.state.doc === doc && view.state.selection.eq(selection);
      if (!same) model.moved(moved);
      if (now === stale) return;
      stale = now;
      queueMicrotask(() => model.stale());
    },
    destroy() {
      stop();
      sizes.disconnect();
      removeEventListener("scroll", later);
      removeEventListener("resize", later);
      cancelAnimationFrame(frame);
      model.detach();
    },
  };
}

/** 视野和上下各一屏里的段。段落从上到下排着，两头用二分找。 */
function visible(view: EditorView): ParagraphId[] {
  if (view.dom.offsetHeight === 0) return [];
  const all = view.dom.getElementsByTagName("p");
  const first = (past: (box: DOMRect) => boolean): number => {
    let [low, high] = [0, all.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (past(all[middle]!.getBoundingClientRect())) high = middle;
      else low = middle + 1;
    }
    return low;
  };
  const margin = innerHeight * AROUND;
  const from = first((box) => box.bottom >= -margin);
  const to = first((box) => box.top > innerHeight + margin);
  return Array.from(
    { length: Math.max(0, to - from) },
    (_, nth) => all[from + nth]!.dataset.id as ParagraphId,
  );
}

/** 视野最上面的那一段。 */
export function topParagraph(element: HTMLElement): ParagraphId | undefined {
  for (const one of element.getElementsByTagName("p")) {
    if (one.getBoundingClientRect().bottom > 110) {
      return one.dataset.id as ParagraphId;
    }
  }
  return undefined;
}
