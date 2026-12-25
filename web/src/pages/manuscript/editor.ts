import {
  Fragment,
  type Node as ProseMirrorNode,
  type ResolvedPos,
  Slice,
} from "prosemirror-model";
import {
  EditorState,
  type Plugin,
  TextSelection,
  type Transaction,
} from "prosemirror-state";
import { ReplaceStep } from "prosemirror-transform";
import { Decoration, DecorationSet, EditorView } from "prosemirror-view";
import "prosemirror-view/style/prosemirror.css";
import type { EditChange } from "../../generated/EditChange";
import type { ParagraphId } from "../../generated/ParagraphId";
import type { Position } from "../../generated/Position";
import {
  type Anchors,
  apply,
  docOf,
  eachParagraph,
  follow,
  idOf,
  idsOf,
  locate,
  moveAnchors,
  placeOf,
  type Shown,
  shownIn,
  textsOf,
} from "./document";
import "./editor.css";
import { type Edit, editsOf, linesOf, merge } from "./edits";
import { difference, type Unsaved } from "./merging";
import { ReadingLine } from "./readingLine";
import {
  type NotAllowed,
  type Rewrite,
  rewrite,
  seamBeside,
  selectedParagraphs,
} from "./structure";
import { widgetsOf, type WidgetsHost } from "./widgets";

export { placeOf } from "./document";

/** 停手多久，算一次编辑意图结束；一直不停手，最多攒多久。初值，由 R0 实测校准。 */
const PAUSE_MS = 400;
const LONGEST_MS = 3000;
/** 还没交出去的字，隔多久在本机记一次。窗口忽然没了，最多丢这么久的。 */
const SKETCH_MS = 200;
/** 停得比这短，又接着刚才的地方打，撤销时算同一步。比 `PAUSE_MS` 长，才接得上。 */
const SAME_STEP_MS = 600;
/** 要关窗口时，最多等组字结束多久。 */
const COMPOSITION_END_MS = 500;

/** 窗口上边有标题栏和工具栏盖着，光标滚到那下面就看不见了。数字和 `page.css` 的一致。 */
const COVERED = { top: 100, right: 0, bottom: 40, left: 0 };

/** 编辑器不让做、所以没有做的事。 */
export type Refusal = NotAllowed | "structure" | "drop";

export interface EditorEvents extends Pick<WidgetsHost, "image"> {
  /** 一次编辑意图结束了。组字没有结束时不会叫。`goesOn` 是接着上一次打的。 */
  onEdit(edit: Unsaved, goesOn: boolean): void;
  /** 手头还没交出去的有了变化。组字没有结束时不会叫。空的是又改回去了。 */
  onSketch(edit: Unsaved | undefined, goesOn: boolean): void;
  onRefused(what: Refusal): void;
  /** 手头有没有还没交出去的编辑，变了就叫。 */
  onPending(pending: boolean): void;
  onHistory(which: "undo" | "redo"): void;
  /** 光标所在那一段的标题层级。不能改的没有。 */
  onLevel(level: number | undefined): void;
}

const CHANGES = "ai7-changes";

/**
 * 这个事务做了哪几项改动，按先后。换成服务里的内容时没有：那时标记也该重新读。
 * 画标记的插件用它和 `follow` 挪位置。
 */
export const changesIn = (
  transaction: Transaction,
): readonly EditChange[] | undefined => transaction.getMeta(CHANGES);

/**
 * 稿件编辑器。只管编辑，不认识服务，也不依赖页面用什么框架：给它一个空的元素就能用，
 * 用完 `destroy`。
 */
export class Editor {
  readonly #view: EditorView;
  readonly #events: EditorEvents;
  readonly #line: ReadingLine;
  #anchors: Anchors;
  /** 图和注的号码。 */
  #widgets = DecorationSet.empty;
  /** 正在看的那一处查找结果。 */
  #found: Position | undefined;
  #decorations = DecorationSet.empty;
  #level: number | undefined;
  /** 还没结束的这次编辑意图。 */
  #pending: Edit[] = [];
  #before = new Map<ParagraphId, string>();
  #pendingSince = 0;
  #goesOn = false;
  /** 上一处打字，和打完的时候。 */
  #last: { edit: Edit; at: number } | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #sketch: ReturnType<typeof setTimeout> | undefined;

  constructor(
    element: HTMLElement,
    all: readonly Shown[],
    events: EditorEvents,
    /** 标记的底色这一类，由别的模块加进来。换稿件内容以后还是这一组。 */
    plugins: readonly Plugin[],
  ) {
    this.#events = events;
    const { doc, anchors } = docOf(all);
    this.#anchors = anchors;
    this.#redraw(doc);
    this.#view = new EditorView(element, {
      state: EditorState.create({ doc, plugins }),
      attributes: { class: "ai7-editor", spellcheck: "false" },
      decorations: () => this.#decorations,
      scrollThreshold: COVERED,
      scrollMargin: COVERED,
      // 段落之间只放一个换行，粘回来才还是这几段。
      clipboardTextSerializer: ({ content }) =>
        content.textBetween(0, content.size, "\n"),
      dispatchTransaction: (transaction) => this.#dispatch(transaction),
      handleKeyDown: (_, event) => this.#onKey(event),
      handlePaste: (_, event) => {
        const text = event.clipboardData?.getData("text/plain") ?? "";
        const lines = text
          .replace(/\r\n?|\u2029/g, "\n")
          .replace(/\n$/, "")
          .replace(/\p{Surrogate}/gu, "\ufffd")
          .split("\n");
        if (lines.length > 1 || lines[0]) this.#replaceSelection(lines);
        return true;
      },
      handleDrop: () => {
        events.onRefused("drop");
        return true;
      },
      handleDOMEvents: {
        // 组字算新的一次编辑，前面打的先交。
        compositionstart: () => {
          this.flush();
          // 选着几段就组字，浏览器会自己去拆段落，先照我们的办法删好。
          if (this.#crossing) this.#replaceSelection([""]);
          return false;
        },
        compositionend: () => {
          setTimeout(() => this.#tellPending());
          return false;
        },
        blur: () => {
          this.flush();
          return false;
        },
        beforeinput: (_, event) => this.#onInput(event),
      },
    });
    this.#line = new ReadingLine(this.#view, COVERED.top);
    this.#tellLevel();
  }

  /** 现在的全部段落，包括还没存的。 */
  paragraphs(): Shown[] {
    return shownIn(this.#view.state.doc, this.#anchors);
  }

  /**
   * 换成这份内容，只动不一样的段落。没交的编辑丢掉，由调用方先 `flush`。
   * 原来的段落还在，光标就留在原处；`toChange` 是把光标带到变了的地方，撤销用。
   */
  load(all: readonly Shown[], { toChange = false } = {}): void {
    clearTimeout(this.#timer);
    clearTimeout(this.#sketch);
    this.#sketch = undefined;
    this.#pending = [];
    this.#before.clear();
    this.#last = undefined;
    const { state } = this.#view;
    const { doc, anchors } = docOf(all);
    const tr = state.tr;
    replaceBlocks(tr, doc);
    this.#anchors = anchors;
    const caret = toChange ? changedPlace(state.doc, doc) : undefined;
    const selection = caret
      ? TextSelection.create(tr.doc, caret)
      : keptSelection(state, tr.doc);
    if (selection) tr.setSelection(selection);
    this.#redraw(tr.doc);
    this.#line.follow(tr);
    this.#view.updateState(state.apply(tr));
    this.#line.keep();
    if (caret !== undefined) this.#scrollTo(caret, false);
    this.#tellLevel();
  }

  /** 有没有还没交出去的编辑。组字没结束也算，这时不能换稿件内容。 */
  get hasPending(): boolean {
    return this.#pending.length > 0 || this.#view.composing;
  }

  /** 正在组字就等它自己结束，不打断。 */
  async quiet(): Promise<void> {
    while (!this.#view.isDestroyed && this.#view.composing) {
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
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

  /** 手头打好的现在就交出去，不等停手。正在组字就不交。 */
  flush(): void {
    if (!this.#view.composing) this.#submit();
  }

  focus(): void {
    this.#view.focus();
  }

  /** 选中的是稿件里的哪一处。没有选字时起止相同；跨了段的没有。 */
  selected(): Position | undefined {
    const { $from, $to } = this.#view.state.selection;
    if (!$from.sameParent($to) || !$from.parent.isTextblock) return undefined;
    return {
      paragraph: idOf($from.parent),
      start: $from.parentOffset,
      end: $to.parentOffset,
    };
  }

  /** 选中这一处，滚到看得见；`top` 是滚到最上面。那一段不在了就返回 `false`。 */
  reveal(position: Position, { top = false } = {}): boolean {
    const { state } = this.#view;
    const place = placeOf(state.doc, position);
    if (!place) return false;
    const selection = TextSelection.create(state.doc, place.from, place.to);
    this.#view.updateState(state.apply(state.tr.setSelection(selection)));
    this.#tellLevel();
    this.#scrollTo(place.from, top);
    return true;
  }

  /** 把这一处标出来，不选中，光标可以留在查找框里。空着就是不标了。 */
  highlight(position: Position | undefined): void {
    this.#found = position;
    const { state } = this.#view;
    this.#redraw(state.doc, this.#widgets);
    this.#view.updateState(state);
  }

  /** 这一处现在的文字。那一段不在了、没有这么长了，就没有。 */
  textAt(position: Position): string | undefined {
    const { doc } = this.#view.state;
    const place = placeOf(doc, position);
    return place && doc.textBetween(place.from, place.to);
  }

  /** 这一处是不是在光标前面。从光标往后找时用。 */
  isBeforeCaret({ paragraph, start }: Position): boolean {
    const { doc, selection } = this.#view.state;
    const found = locate(doc, paragraph);
    return !!found && found.position + 1 + start < selection.from;
  }

  /** 照这几项改稿件，单独算一次编辑，马上交出去。 */
  run(changes: EditChange[], caret?: Rewrite["caret"]): void {
    if (changes.length === 0) return;
    this.flush();
    const { state } = this.#view;
    const before = textsOf(state.doc, changes.flatMap(idsOf));
    const { tr } = state;
    for (const change of changes) apply(tr, this.#anchors, change);
    const place =
      caret &&
      placeOf(tr.doc, {
        paragraph: caret.paragraph,
        start: caret.at,
        end: caret.at,
      });
    if (place) tr.setSelection(TextSelection.create(tr.doc, place.from));
    if (caret) tr.scrollIntoView();
    this.#apply(tr, changes, true);
    this.#last = undefined;
    this.#events.onEdit({ changes, before }, false);
  }

  /** 把这一处换成 `text`，单独算一次编辑。 */
  replace({ paragraph, start, end }: Position, text: string): void {
    const place = placeOf(this.#view.state.doc, { paragraph, start, end });
    if (place) this.#rewrite(place.from, place.to, [text]);
  }

  /** 选中的各段改成这一级标题，0 是正文。 */
  setLevel(level: number): void {
    const { doc, selection } = this.#view.state;
    const all = selectedParagraphs(doc, selection.$from, selection.$to);
    if (all.length === 0) this.#events.onRefused("table");
    this.run(
      all
        .filter((one) => one.part === "body" && one.level !== level)
        .map(({ id }) => ({ kind: "level", paragraph: id, level })),
    );
    this.#tellLevel();
  }

  destroy(): void {
    clearTimeout(this.#timer);
    clearTimeout(this.#sketch);
    this.#line.destroy();
    this.#view.destroy();
  }

  #dispatch(transaction: Transaction): void {
    const { state } = this.#view;
    if (!transaction.docChanged) {
      this.#view.updateState(state.apply(transaction));
      this.#tellLevel();
      return;
    }
    const edits = editsOf(transaction);
    if (edits) {
      const before = textsBefore(transaction);
      this.#apply(transaction, edits.map(asChange), false);
      const source = transaction.getMeta("uiEvent");
      if (edits.length > 0) this.#take(edits, before, source === "cut");
      return;
    }
    // 动了段落。不照这个事务做，页面上已经变了的由编辑器画回去，再照我们的规则换。
    this.#view.updateState(state);
    if (transaction.getMeta("uiEvent") === "cut") {
      this.#replaceSelection([""]);
      return;
    }
    const asked = linesOf(transaction);
    if (asked) this.#rewrite(asked.from, asked.to, asked.lines);
    else this.#events.onRefused("structure");
  }

  #apply(
    tr: Transaction,
    changes: readonly EditChange[],
    anchorsMoved: boolean,
  ): void {
    tr.setMeta(CHANGES, changes);
    let redraw = false;
    for (const change of changes) {
      const text = change.kind === "text";
      // 标出来的那一处跟着挪；碰到了，或者动了段落，就不标了。
      this.#found &&= text
        ? follow(this.#view.state.doc, change, this.#found)
        : undefined;
      if (!text) redraw = true;
      else if (this.#anchors.has(change.paragraph)) {
        redraw = true;
        // `run` 已经一起挪过了；浏览器自己打进来的字，在这里挪。
        if (!anchorsMoved) moveAnchors(this.#anchors, change);
      }
    }
    this.#line.follow(tr);
    if (redraw && this.#anchors.size > 0) this.#redraw(tr.doc);
    else this.#redraw(tr.doc, this.#widgets.map(tr.mapping, tr.doc));
    this.#view.updateState(this.#view.state.apply(tr));
    this.#tellLevel();
  }

  /** 重新排图和注的号码。给了现成的就用现成的。 */
  #redraw(doc: ProseMirrorNode, widgets?: DecorationSet): void {
    const host: WidgetsHost = {
      image: (place) => this.#events.image(place),
      goTo: (paragraph) => {
        this.reveal({ paragraph, start: 0, end: 0 });
        this.focus();
      },
    };
    this.#widgets =
      widgets ?? DecorationSet.create(doc, widgetsOf(doc, this.#anchors, host));
    const place = this.#found && placeOf(doc, this.#found);
    this.#decorations =
      place && place.from < place.to
        ? this.#widgets.add(doc, [
            Decoration.inline(place.from, place.to, { class: "ai7-found" }),
          ])
        : this.#widgets;
  }

  get #crossing(): boolean {
    const { $from, $to } = this.#view.state.selection;
    return !$from.sameParent($to);
  }

  #replaceSelection(lines: readonly string[]): void {
    const { from, to } = this.#view.state.selection;
    this.#rewrite(from, to, lines);
  }

  #rewrite(from: number, to: number, lines: readonly string[]): void {
    const done = rewrite(this.#view.state.doc, this.#anchors, from, to, lines);
    if (typeof done === "string") this.#events.onRefused(done);
    else this.run(done.changes, done.caret);
  }

  #onKey(event: KeyboardEvent): boolean {
    const { key } = event;
    const command = event.ctrlKey || event.metaKey;
    const { doc, selection } = this.#view.state;
    const { $from, $to, empty } = selection;
    if (command && !event.altKey && ["z", "y"].includes(key.toLowerCase())) {
      const redo = key.toLowerCase() === "y" || event.shiftKey;
      this.#events.onHistory(redo ? "redo" : "undo");
      return true;
    }
    // 组字中的键归输入法。
    if (event.isComposing || this.#view.composing) return false;
    const removes = key === "Backspace" || key === "Delete";
    const writes = removes || key === "Enter" || (key.length === 1 && !command);
    if (writes && inTable($from, $to)) {
      this.#events.onRefused("table");
      return true;
    }
    if (key === "Enter") {
      this.#replaceSelection(["", ""]);
      return true;
    }
    if (event.keyCode === 229 && this.#crossing) {
      // 输入法开始前的那一下：选着的几段先删好。
      this.#replaceSelection([""]);
      return false;
    }
    if (!removes) return false;
    if (this.#crossing) {
      this.#replaceSelection([""]);
      return true;
    }
    if (!empty || !$from.parent.isTextblock) return false;
    const { parentOffset: at, pos } = $from;
    const text = $from.parent.textContent;
    if (at === (key === "Backspace" ? 0 : text.length)) {
      const side = key === "Backspace" ? "before" : "after";
      const seam = seamBeside(doc, $from, side);
      if (seam) this.#rewrite(seam.from, seam.to, [""]);
      return true;
    }
    // 光标紧挨着图或号码时，有的浏览器删的是它，不是字。自己删。
    if (command || this.#widgets.find(pos, pos).length === 0) return false;
    const [from, to] =
      key === "Backspace"
        ? [pos - lastCharacter(text.slice(0, at)).length, pos]
        : [pos, pos + firstCharacter(text.slice(at)).length];
    this.#view.dispatch(this.#view.state.tr.delete(from, to));
    return true;
  }

  /** 不经按键的输入：右键菜单、表情面板、听写。会动到段落的，照我们的规则做。 */
  #onInput(event: InputEvent): boolean {
    const { inputType: type, data } = event;
    if (type.startsWith("history")) {
      this.#events.onHistory(type === "historyUndo" ? "undo" : "redo");
      event.preventDefault();
      return true;
    }
    const breaks = type === "insertParagraph" || type === "insertLineBreak";
    if (!breaks && type !== "insertText" && !type.startsWith("delete")) {
      return false;
    }
    // 浏览器说的那一段最准：选区刚变过的话，编辑器可能还不知道。
    const [range] = event.getTargetRanges();
    if (!range) return false;
    const { doc } = this.#view.state;
    const [from, to] = [
      this.#view.posAtDOM(range.startContainer, range.startOffset),
      this.#view.posAtDOM(range.endContainer, range.endOffset),
    ];
    const inside = doc.resolve(from).sameParent(doc.resolve(to));
    if (inside && !breaks) return false;
    const lines = breaks ? ["", ""] : [type === "insertText" ? data! : ""];
    this.#rewrite(from, to, lines);
    event.preventDefault();
    return true;
  }

  #take(edits: Edit[], before: Map<ParagraphId, string>, alone: boolean): void {
    const now = Date.now();
    if (!this.#view.composing) {
      const last = this.#pending.at(-1);
      const goesOn =
        !alone && edits.length === 1 && last && merge(last, edits[0]!);
      if (!goesOn) this.#submit();
    }
    if (this.#pending.length === 0) {
      const last = this.#last;
      this.#goesOn =
        !alone &&
        !!last &&
        now - last.at < SAME_STEP_MS &&
        !!merge(last.edit, edits[0]!);
      this.#pendingSince = now;
    }
    const fresh = this.#pending.length === 0;
    for (const [id, text] of before) {
      if (!this.#before.has(id)) this.#before.set(id, text);
    }
    for (const edit of edits) {
      const last = this.#pending.at(-1);
      const merged = last && merge(last, edit);
      if (merged) this.#pending[this.#pending.length - 1] = merged;
      else this.#pending.push(edit);
    }
    this.#last = { edit: this.#pending.at(-1)!, at: now };
    if (fresh) this.#events.onPending(true);
    if (alone) {
      this.#submit();
      this.#last = undefined;
      return;
    }
    this.#sketch ??= setTimeout(() => {
      this.#sketch = undefined;
      if (this.#view.composing) return;
      this.#events.onSketch(this.#collected(), this.#goesOn);
    }, SKETCH_MS);
    this.#wait();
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
    clearTimeout(this.#sketch);
    this.#sketch = undefined;
    if (this.#pending.length === 0) return;
    const edit = this.#collected();
    this.#pending = [];
    this.#before.clear();
    if (edit) this.#events.onEdit(edit, this.#goesOn);
    else this.#events.onSketch(undefined, this.#goesOn);
    this.#events.onPending(false);
  }

  /** 手头的合成一次编辑。改了又改回去的不算。 */
  #collected(): Unsaved | undefined {
    const changes = this.#pending
      .filter(({ text, removed }) => text !== removed)
      .map(asChange);
    if (changes.length === 0) return undefined;
    const before = [...this.#before].map(([id, text]) => ({ id, text }));
    return { changes, before };
  }

  #tellPending(): void {
    if (!this.#view.isDestroyed) this.#events.onPending(this.hasPending);
  }

  #tellLevel(): void {
    const { attrs } = this.#view.state.selection.$from.parent;
    const fixed = attrs.part !== "body" || attrs.cell;
    const level = fixed ? undefined : (attrs.level as number);
    if (level === this.#level) return;
    this.#level = level;
    this.#events.onLevel(level);
  }

  /** 滚到看得见；`top` 是正好滚到标题栏下面。本来就看得见的不动。 */
  #scrollTo(position: number, top: boolean): void {
    if (this.#view.dom.offsetHeight === 0) return;
    const place = this.#view.coordsAtPos(position);
    const visible =
      place.top >= COVERED.top && place.bottom <= innerHeight - COVERED.bottom;
    if (visible && !top) return;
    const to = top ? COVERED.top + 8 : innerHeight / 3;
    scrollBy(0, place.top - to);
    // 原来在读的那一行不作数了，不然一折行又跳回去。
    this.#line.note();
  }
}

const asChange = ({ paragraph, start, end, text }: Edit) => ({
  kind: "text" as const,
  paragraph,
  start,
  end,
  text,
});

/** 一次打字动到的各段，打之前的文字。 */
function textsBefore({ steps, docs }: Transaction): Map<ParagraphId, string> {
  const before = new Map<ParagraphId, string>();
  steps.forEach((step, nth) => {
    if (!(step instanceof ReplaceStep)) return;
    const { parent } = docs[nth]!.resolve(step.from);
    if (!before.has(idOf(parent))) before.set(idOf(parent), parent.textContent);
  });
  return before;
}

function inTable($from: ResolvedPos, $to: ResolvedPos): boolean {
  return [$from, $to].some(
    ({ parent }) => !parent.isTextblock || !!parent.attrs.cell,
  );
}

const characters = new Intl.Segmenter("zh", { granularity: "grapheme" });
const firstCharacter = (text: string): string =>
  characters.segment(text)[Symbol.iterator]().next().value!.segment;
const lastCharacter = (text: string): string =>
  [...characters.segment(text.slice(-64))].at(-1)!.segment;

/** 把文档换成 `now`，一样的段落不碰。 */
function replaceBlocks(tr: Transaction, now: ProseMirrorNode): void {
  const old = tr.doc;
  const least = Math.min(old.childCount, now.childCount);
  let start = 0;
  while (start < least && old.child(start).eq(now.child(start))) start += 1;
  let same = 0;
  while (
    same < least - start &&
    old
      .child(old.childCount - 1 - same)
      .eq(now.child(now.childCount - 1 - same))
  ) {
    same += 1;
  }
  const oldEnd = old.childCount - same;
  const nowEnd = now.childCount - same;
  const positions: number[] = [0];
  old.forEach((node, offset) => positions.push(offset + node.nodeSize));
  const put = (from: number, to: number, nodes: ProseMirrorNode[]): void => {
    if (from === to && nodes.length === 0) return;
    const slice = new Slice(Fragment.from(nodes), 0, 0);
    tr.step(new ReplaceStep(positions[from]!, positions[to]!, slice));
  };
  const nodes = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, nth) => now.child(from + nth));
  const aligned =
    old.childCount === now.childCount &&
    nodes(start, nowEnd).every(
      (node, nth) => node.attrs.id === old.child(start + nth).attrs.id,
    );
  if (!aligned) {
    put(start, oldEnd, nodes(start, nowEnd));
    return;
  }
  // 段落没有增减，只是几处换了字：从后往前一段一段换，中间没动的留着。
  for (let nth = oldEnd - 1; nth >= start; nth -= 1) {
    const node = now.child(nth);
    if (!old.child(nth).eq(node)) put(nth, nth + 1, [node]);
  }
}

/** 光标还在原来那几段的原来位置。那一段不在了就没有，由编辑器自己找最近的。 */
function keptSelection(
  { selection: { $anchor, $head } }: EditorState,
  doc: ProseMirrorNode,
): TextSelection | undefined {
  const ends = [$anchor, $head].map((end) => {
    const found = end.parent.isTextblock && locate(doc, idOf(end.parent));
    if (!found) return undefined;
    const at = Math.min(end.parentOffset, found.node.content.size);
    return found.position + 1 + at;
  });
  const [anchor, head] = ends;
  if (anchor === undefined || head === undefined) return undefined;
  return TextSelection.create(doc, anchor, head);
}

/** 换过以后，头一处变了的地方在哪里。 */
function changedPlace(
  old: ProseMirrorNode,
  now: ProseMirrorNode,
): number | undefined {
  const texts = new Map<ParagraphId, string>();
  eachParagraph(old, (node) => texts.set(idOf(node), node.textContent));
  let place: number | undefined;
  eachParagraph(now, (node, position) => {
    const was = texts.get(idOf(node));
    const text = node.textContent;
    if (place !== undefined || was === text) return;
    const change = was === undefined ? undefined : difference(was, text);
    place =
      position + 1 + (change ? change.start + change.text.length : text.length);
  });
  return place;
}
