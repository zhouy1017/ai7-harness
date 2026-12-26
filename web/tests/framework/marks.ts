// 标记还没有正式实现，这里用编辑器的装饰模拟：稿件里画底色，视野里的那几条另出卡片。

import { Plugin, PluginKey, type EditorState } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import { Store } from "../../src/shell/store";

export interface Card {
  id: string;
  text: string;
}

export interface Cards {
  total: number;
  visible: Card[];
}

interface Marks {
  all: DecorationSet;
  total: number;
  /** 视野加缓冲，稿件里的起止位置。 */
  from: number;
  to: number;
}

const NEAR = 20;
const LENGTH = 4;
const key = new PluginKey<Marks>("marks");

export const cards = new Store<Cards>({ total: 0, visible: [] });

/** 视野里固定 20 条，其余的都在视野外，一共 `total` 条。 */
export function setMarks(view: EditorView, total: number): void {
  const box = view.dom.parentElement!.closest(".view")!;
  const { doc } = view.state;
  // 从开头数起，两屏以内算视野加缓冲。
  const near: number[] = [];
  const far: number[] = [];
  let to = 0;
  const top = view.dom.getBoundingClientRect().top;
  doc.descendants((node, offset) => {
    // 段落一截一截地包着，往里走到段。
    if (!node.isTextblock) return true;
    const element = view.nodeDOM(offset) as HTMLElement;
    const isNear =
      element.getBoundingClientRect().top - top < 2 * box.clientHeight;
    if (isNear) to = offset + node.nodeSize;
    const step = LENGTH + 1;
    for (let at = 1; at + LENGTH <= node.content.size; at += step) {
      (isNear ? near : far).push(offset + 1 + at);
    }
    return false;
  });
  const starts = [...spread(near, NEAR), ...spread(far, total - NEAR)];
  const all = DecorationSet.create(
    doc,
    starts.map((from, index) =>
      Decoration.inline(
        from,
        from + LENGTH,
        { class: "mark", "data-mark": String(index) },
        { id: String(index) },
      ),
    ),
  );
  const marks: Marks = { all, total, from: 0, to };
  // 先全撤掉：同一个键的状态，直接换插件时会沿用旧的。
  const bare = view.state.reconfigure({ plugins: [] });
  view.updateState(bare.reconfigure({ plugins: [plugin(marks)] }));
}

/** 处理掉一条。 */
export function removeMark(view: EditorView, id: string): void {
  view.dispatch(view.state.tr.setMeta(key, id));
}

function plugin(marks: Marks): Plugin<Marks> {
  return new Plugin<Marks>({
    key,
    state: {
      init: () => marks,
      apply(transaction, { all, total, from, to }) {
        const { mapping } = transaction;
        all = all.map(mapping, transaction.doc);
        const removed = transaction.getMeta(key) as string | undefined;
        if (removed !== undefined) {
          const found = all.find(undefined, undefined, (one) => {
            return one.id === removed;
          });
          all = all.remove(found);
          total -= found.length;
        }
        return { all, total, from: mapping.map(from, -1), to: mapping.map(to) };
      },
    },
    props: {
      // 视野外的不画：画了的话，每次按键浏览器自己就要多花时间。
      decorations(state) {
        const { all, from, to } = key.getState(state)!;
        return DecorationSet.create(state.doc, all.find(from, to));
      },
    },
    view(view) {
      publish(view.state);
      return { update: (view) => publish(view.state) };
    },
  });
}

/** 每次按键都换一份新的卡片，让框架每次都要重画，照最费的情形量。 */
function publish(state: EditorState): void {
  const { all, total, from, to } = key.getState(state)!;
  const visible = all.find(from, to).map((one) => ({
    id: one.spec.id as string,
    text: state.doc.textBetween(one.from, one.to),
  }));
  cards.set({ total, visible });
}

function spread(from: number[], count: number): number[] {
  if (count > from.length) throw new Error("稿件太短，放不下这么多标记");
  return Array.from(
    { length: count },
    (_, index) => from[Math.floor((index * from.length) / count)]!,
  );
}
