import { type Node as ProseMirrorNode, Schema } from "prosemirror-model";
import { EditorState, type Plugin, TextSelection } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import "prosemirror-view/style/prosemirror.css";
import type { EditChange } from "../../generated/EditChange";
import type { Paragraph } from "../../generated/Paragraph";
import type { ParagraphId } from "../../generated/ParagraphId";
import type { Position } from "../../generated/Position";
import "./editor.css";
import { type Edit, editsOf, merge } from "./edits";

/** 停手多久，算一次编辑意图结束；一直不停手，最多攒多久。初值，由 R0 实测校准。 */
const PAUSE_MS = 400;
const LONGEST_MS = 3000;
/** 要关窗口时，最多等组字结束多久。 */
const COMPOSITION_END_MS = 500;

/** 窗口上边有标题栏和工具栏盖着，光标滚到那下面就看不见了。数字和 `page.css` 的一致。 */
const COVERED = { top: 100, right: 0, bottom: 40, left: 0 };

/** 编辑器现在做不了、所以没有做的事。 */
export type Refusal = "structure" | "undo" | "drop";

export interface EditorEvents {
  /** 一次编辑意图结束了。组字没有结束时不会叫。 */
  onEdit(changes: EditChange[]): void;
  onRefused(what: Refusal): void;
  /** 手头有没有还没交出去的编辑。变了才叫。 */
  onPending(pending: boolean): void;
}

const schema = new Schema({
  nodes: {
    doc: { content: "paragraph*" },
    paragraph: {
      content: "text*",
      whitespace: "pre",
      attrs: { id: {} },
      parseDOM: [
        {
          tag: "p[data-id]",
          preserveWhitespace: "full",
          getAttrs: (element) => ({ id: element.dataset.id }),
        },
      ],
      toDOM: (node) => ["p", { "data-id": node.attrs.id }, 0],
    },
    text: {},
  },
});

/**
 * 稿件编辑器。只管编辑，不认识服务，也不依赖页面用什么框架：给它一个空的元素就能用，
 * 用完 `destroy`。
 */
export class Editor {
  readonly #view: EditorView;
  readonly #events: EditorEvents;
  /** 还没结束的这次编辑意图。 */
  #pending: Edit[] = [];
  #pendingSince = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    element: HTMLElement,
    paragraphs: readonly Paragraph[],
    events: EditorEvents,
    /** 标记的底色这一类，由别的模块加进来。换稿件内容以后还是这一组。 */
    plugins: readonly Plugin[],
  ) {
    this.#events = events;
    const refuse = (what: Refusal) => {
      events.onRefused(what);
      return true;
    };
    this.#view = new EditorView(element, {
      state: stateOf(paragraphs, plugins),
      attributes: { class: "ai7-editor", spellcheck: "false" },
      scrollThreshold: COVERED,
      scrollMargin: COVERED,
      dispatchTransaction: (transaction) => {
        const edits = editsOf(transaction);
        if (!edits) {
          // 不改状态，页面上已经变了的由编辑器画回去。
          this.#view.updateState(this.#view.state);
          refuse("structure");
          return;
        }
        this.#view.updateState(this.#view.state.apply(transaction));
        const source = transaction.getMeta("uiEvent");
        if (edits.length > 0) {
          this.#take(edits, source === "paste" || source === "cut");
        }
      },
      handleKeyDown: (view, event) => {
        if (event.key === "Enter" || joins(view.state, event.key)) {
          return refuse("structure");
        }
        const command = event.ctrlKey || event.metaKey;
        // 撤销由服务做（R2）。浏览器自带的那种会和稿件对不上，先挡住。
        if (command && ["z", "y"].includes(event.key.toLowerCase())) {
          return refuse("undo");
        }
        return false;
      },
      handlePaste: (view, event) => {
        const text = event.clipboardData?.getData("text/plain") ?? "";
        const line = text.replace(/\r?\n$/, "");
        if (/[\r\n]/.test(line)) return refuse("structure");
        if (line) {
          view.dispatch(
            view.state.tr
              .insertText(line)
              .setMeta("uiEvent", "paste")
              .scrollIntoView(),
          );
        }
        return true;
      },
      handleDrop: () => refuse("drop"),
      handleDOMEvents: {
        // 组字算新的一次编辑，前面打的先交。
        compositionstart: () => {
          this.#submit();
          return false;
        },
        beforeinput: (_, event) => {
          if (!event.inputType.startsWith("history")) return false;
          event.preventDefault();
          return refuse("undo");
        },
      },
    });
  }

  /** 现在的全部段落，包括还没存的。 */
  paragraphs(): Pick<Paragraph, "id" | "text">[] {
    const all: Pick<Paragraph, "id" | "text">[] = [];
    this.#view.state.doc.forEach((node) => {
      all.push({ id: node.attrs.id as ParagraphId, text: node.textContent });
    });
    return all;
  }

  /** 换成服务里的内容。原来的段落还在，光标就留在原处。没交的编辑丢掉，由调用方先问过编辑。 */
  load(paragraphs: readonly Paragraph[]): void {
    clearTimeout(this.#timer);
    this.#pending = [];
    const { $head } = this.#view.state.selection;
    const state = stateOf(paragraphs, this.#view.state.plugins);
    let position: number | undefined;
    state.doc.forEach((node, offset) => {
      if (node.attrs.id === $head.parent.attrs.id) {
        position = offset + 1 + Math.min($head.parentOffset, node.content.size);
      }
    });
    this.#view.updateState(
      position === undefined
        ? state
        : state.apply(
            state.tr.setSelection(TextSelection.create(state.doc, position)),
          ),
    );
  }

  /** 有没有还没交出去的编辑。 */
  get hasPending(): boolean {
    return this.#pending.length > 0;
  }

  /** 把手头的都交出去，正在组字就先结束组字。要关窗口时用。 */
  async settle(): Promise<void> {
    if (this.#view.composing) {
      this.#view.dom.blur();
      const until = Date.now() + COMPOSITION_END_MS;
      while (this.#view.composing && Date.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }
    // 组字刚结束时，最后一次改动还要过一小会儿才到。
    await new Promise((resolve) => setTimeout(resolve, 50));
    this.#submit();
  }

  focus(): void {
    this.#view.focus();
  }

  /** 选中的是稿件里的哪一处。没有选字时起止相同；跨了段的没有。 */
  selected(): Position | undefined {
    const { $from, $to } = this.#view.state.selection;
    if (!$from.sameParent($to)) return undefined;
    return {
      paragraph: $from.parent.attrs.id as ParagraphId,
      start: $from.parentOffset,
      end: $to.parentOffset,
    };
  }

  /** 选中这一处，滚到看得见。那一段不在了就返回 `false`。 */
  reveal(position: Position): boolean {
    const { state } = this.#view;
    const place = placeOf(state.doc, position);
    if (!place) return false;
    const selection = TextSelection.create(state.doc, place.from, place.to);
    this.#view.dispatch(state.tr.setSelection(selection).scrollIntoView());
    return true;
  }

  destroy(): void {
    clearTimeout(this.#timer);
    this.#view.destroy();
  }

  #take(edits: Edit[], alone: boolean): void {
    if (!this.#view.composing) {
      const last = this.#pending.at(-1);
      const goesOn =
        !alone && edits.length === 1 && last && merge(last, edits[0]!);
      if (!goesOn) this.#submit();
    }
    if (this.#pending.length === 0) {
      this.#pendingSince = Date.now();
      this.#events.onPending(true);
    }
    for (const edit of edits) {
      const last = this.#pending.at(-1);
      const merged = last && merge(last, edit);
      if (merged) this.#pending[this.#pending.length - 1] = merged;
      else this.#pending.push(edit);
    }
    if (alone) this.#submit();
    else this.#wait();
  }

  #wait(): void {
    clearTimeout(this.#timer);
    const left = this.#pendingSince + LONGEST_MS - Date.now();
    this.#timer = setTimeout(
      () => {
        // 组字没结束就接着等，拼音不能当成稿件交出去。
        if (this.#view.composing) this.#wait();
        else this.#submit();
      },
      this.#view.composing ? PAUSE_MS : Math.min(PAUSE_MS, Math.max(0, left)),
    );
  }

  #submit(): void {
    clearTimeout(this.#timer);
    if (this.#pending.length === 0) return;
    const changes = this.#pending
      .filter(({ text, removed }) => text !== removed)
      .map(({ paragraph, start, end, text, before_anchors }) => ({
        kind: "text" as const,
        paragraph,
        start,
        end,
        text,
        before_anchors,
      }));
    this.#pending = [];
    if (changes.length > 0) this.#events.onEdit(changes);
    this.#events.onPending(false);
  }
}

/** 按这个键会不会把段落并起来。 */
function joins(
  { doc, selection: { empty, $from, $to } }: EditorState,
  key: string,
): boolean {
  if (key !== "Backspace" && key !== "Delete") return false;
  if (!empty) return !$from.sameParent($to);
  return key === "Backspace"
    ? $from.parentOffset === 0 && $from.index(0) > 0
    : $from.parentOffset === $from.parent.content.size &&
        $from.index(0) < doc.childCount - 1;
}

function stateOf(
  paragraphs: readonly Paragraph[],
  plugins: readonly Plugin[],
): EditorState {
  const nodes = paragraphs.map(({ id, text }) =>
    schema.node("paragraph", { id }, text ? [schema.text(text)] : []),
  );
  const doc = schema.node("doc", null, nodes);
  return EditorState.create({ doc, plugins });
}

/** 稿件里的一处，在编辑器的文档里从哪到哪。那一段不在，或者位置超出了，就没有。 */
export function placeOf(
  doc: ProseMirrorNode,
  { paragraph, start, end }: Position,
): { from: number; to: number } | undefined {
  let found: { from: number; to: number } | undefined;
  doc.forEach((node, offset) => {
    if (node.attrs.id !== paragraph || end > node.content.size) return;
    found = { from: offset + 1 + start, to: offset + 1 + end };
  });
  return found;
}
