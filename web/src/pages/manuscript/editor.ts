import {
  Fragment,
  type Node as ProseMirrorNode,
  type ResolvedPos,
  Slice,
} from "prosemirror-model";
import {
  EditorState,
  type Plugin,
  type Selection,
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
  applyEach,
  docOf,
  eachParagraph,
  evenOut,
  follow,
  idOf,
  idsOf,
  inStretches,
  isSeen,
  locate,
  moveAnchors,
  placeOf,
  type Shown,
  shownIn,
  textsOf,
} from "./document";
import "./editor.css";
import {
  changesOf,
  type Edit,
  editsOf,
  linesOf,
  merge,
  take,
  type Typed,
} from "./edits";
import type { ReadingPlace } from "../../shell/memory";
import { withCommand } from "../../shell/keys";
import { difference, type Unsaved } from "./merging";
import { ReadingLine } from "./readingLine";
import {
  type NotAllowed,
  type Rewrite,
  rewrite,
  seamBeside,
  selectedParagraphs,
} from "./structure";
import {
  isOnWords,
  type Numbers,
  numbersOf,
  widgetsIn,
  type WidgetsHost,
} from "./widgets";

export { placeOf } from "./document";

/** 停手多久，算一次编辑意图结束；一直不停手，最多攒多久。初值，由 R0 实测校准。 */
const PAUSE_MS = 400;
const LONGEST_MS = 3000;
/**
 * 还没交出去的字，隔多久在本机记一次。窗口忽然没了，平常丢的是最后这么久打的；
 * 电脑忙时按键到得晚、本机写得慢，丢的会更久。
 */
const SKETCH_MS = 200;
/** 停得比这短，又接着刚才的地方打，撤销时算同一步。比 `PAUSE_MS` 长，才接得上。 */
const SAME_STEP_MS = 600;
/** 要关窗口时，最多等组字结束多久。 */
const COMPOSITION_END_MS = 500;
/** 按了到行首、行末的键，光标本来就在那里时，等多久算它不动了。 */
const EDGE_MS = 50;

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
  /**
   * 编辑又改了稿件：打的、正在组的、粘的、分段删段、换级别，都在这里说，在 `onEdit` 前面。换成服务里的
   * 内容不算。每按一下都叫，要快。
   */
  onChanged(): void;
  /** 手头有没有还没交出去的编辑，变了就叫。 */
  onPending(pending: boolean): void;
  onHistory(which: "undo" | "redo"): void;
  /** 光标所在那一段的标题层级。不能改的没有。 */
  onLevel(level: number | undefined): void;
  /** 删掉的段里有这几条注的号码，注文还留着。 */
  onLeftNotes(heads: ParagraphId[]): void;
  /** 滚到了别处读。 */
  onMoved(): void;
}

/** 稿件里的一个点。 */
interface Place {
  paragraph: ParagraphId;
  at: number;
}

const CHANGES = "ai7-changes";

/**
 * 这个事务做了哪几项改动，按先后。换成服务里的内容时没有：那时标记也该重新读。
 * 画标记的插件用它和 `follow` 挪位置。
 */
export const changesIn = (
  transaction: Transaction,
): readonly EditChange[] | undefined => transaction.getMeta(CHANGES);

const KEPT = "ai7-kept";

/**
 * 光标、选区是怎么到现在这里的：编辑自己点的、选的、查找带过去的，还是打字带着走的。
 * 换了内容放回原处的、打开时回到上次读的地方的，不是他选的，就没有。
 */
export type Moved = "chosen" | "typed" | undefined;
export const movedIn = (transaction: Transaction): Moved =>
  transaction.docChanged
    ? changesIn(transaction) && "typed"
    : transaction.selectionSet && !transaction.getMeta(KEPT)
      ? "chosen"
      : undefined;

/**
 * 稿件编辑器。只管编辑，不认识服务，也不依赖页面用什么框架：给它一个空的元素就能用，
 * 用完 `destroy`。
 */
export class Editor {
  readonly #view: EditorView;
  readonly #events: EditorEvents;
  readonly #line: ReadingLine;
  #anchors: Anchors;
  /** 图和注的号码，和标出来的看不见的字。 */
  #widgets = DecorationSet.empty;
  #numbers: Numbers = { labels: new Map(), heads: new Map() };
  readonly #host: WidgetsHost;
  /**
   * 光标（或者选区的末尾）停在注号、图的前面时，是哪一处；这里的画在光标后面，字也打在它们前面。
   * 没有就是停在后面，或者那里没有。
   */
  #ahead: Place | undefined;
  /** 按了 End、Home，或者刚点过：光标到了这个位置，是不是在前面。按了别的键才作废。 */
  #due: ((position: number) => boolean) | undefined;
  /** 鼠标按着时先不动画好的号码，点的就是它们。 */
  #pressing = false;
  #pressed = { x: 0, y: 0 };
  /** 正在组的字从哪到哪。组的途中不改在哪一边。 */
  #composed: { paragraph: ParagraphId; start: number; end: number } | undefined;
  /** 正在看的那一处查找结果。 */
  #found: Position | undefined;
  #decorations = DecorationSet.empty;
  #level: number | undefined;
  /** 还没结束的这次编辑意图。 */
  #pending: Typed[] = [];
  #before = new Map<ParagraphId, string>();
  #pendingSince = 0;
  #goesOn = false;
  /** 上一处打字，打完的时候，和是不是正在组的字。 */
  #last: { edit: Edit; at: number; composing: boolean } | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #sketch: ReturnType<typeof setTimeout> | undefined;
  /** 手头打的都给过 `onSketch`、`onEdit` 了。没给过的，本机还没有开始记。 */
  #handed = true;

  constructor(
    element: HTMLElement,
    all: readonly Shown[],
    events: EditorEvents,
    /** 标记的底色这一类，由别的模块加进来。换稿件内容以后还是这一组。 */
    plugins: readonly Plugin[],
  ) {
    this.#events = events;
    this.#host = {
      image: (place) => this.#events.image(place),
      images: new Map(),
      goTo: (paragraph) => {
        this.reveal({ paragraph, start: 0, end: 0 });
        this.focus();
      },
    };
    const { doc: flat, anchors } = docOf(all);
    const doc = inStretches(flat);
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
          this.#gather();
          this.flush();
          // 选着几段就组字，浏览器会自己去拆段落，先照我们的办法删好。
          if (this.#crossing) this.#replaceSelection([""]);
          this.#composed = undefined;
          return false;
        },
        mousedown: (_, event) => {
          this.#press(event);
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
    addEventListener("mouseup", this.#gather);
    this.#line = new ReadingLine(this.#view, COVERED.top, () =>
      events.onMoved(),
    );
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
    this.#handed = true;
    this.#pending = [];
    this.#before.clear();
    this.#last = undefined;
    const { state } = this.#view;
    const { doc, anchors } = docOf(all);
    const tr = state.tr.setMeta(KEPT, true);
    replaceBlocks(tr, doc);
    this.#anchors = anchors;
    const change = toChange ? changedPlace(state.doc, tr.doc) : undefined;
    const caret = change?.position;
    const selection = change
      ? TextSelection.create(tr.doc, change.position)
      : keptSelection(state, tr.doc);
    if (selection) tr.setSelection(selection);
    // 原来选着的字变过了，还选在老地方就是选着别的字：接着打字、加高亮都会弄错，只留光标。
    if (chosenText(tr.selection) !== chosenText(state.selection)) {
      tr.setSelection(TextSelection.near(tr.selection.$head));
    }
    this.#ahead = this.#placeAhead(
      tr.selection,
      !!this.#ahead || !!change?.typed,
    );
    this.#redraw(tr.doc);
    this.#line.follow(tr);
    this.#view.updateState(state.apply(tr));
    this.#line.keep();
    if (caret !== undefined) this.#scrollTo(caret, false);
    this.#tellLevel();
  }

  /** 正读到哪一行。读的是最前面就没有。 */
  get reading(): ReadingPlace | undefined {
    const place = this.#line.place;
    if (!place) return undefined;
    const { doc } = this.#view.state;
    const found = doc.resolve(Math.min(place.position, doc.content.size));
    const { parent, parentOffset: at } = found;
    return { paragraph: idOf(parent), at, top: place.top };
  }

  /** 从上次读的那一行接着读，光标也放在那里，接着打字才不会跳走。那一段不在了就不动。 */
  resume({ paragraph, at, top }: ReadingPlace): void {
    const { state } = this.#view;
    const found = locate(state.doc, paragraph);
    if (!found) return;
    const position = found.position + 1 + Math.min(at, found.node.content.size);
    const selection = TextSelection.create(state.doc, position);
    const tr = state.tr.setSelection(selection).setMeta(KEPT, true);
    this.#turn(state.apply(tr), true);
    this.#tellLevel();
    this.#line.resume(position, top);
  }

  /** 有多长。放在内存里占多少，照它估。 */
  get size(): { characters: number; paragraphs: number } {
    const { doc } = this.#view.state;
    let paragraphs = 0;
    doc.forEach((one) => (paragraphs += Math.max(1, one.childCount)));
    return { characters: doc.content.size, paragraphs };
  }

  /** 有没有还没交出去的编辑。组字没结束也算，这时不能换稿件内容。 */
  get hasPending(): boolean {
    return this.#pending.length > 0 || this.#view.composing;
  }

  /** 刚打的，还没有让本机开始记。 */
  get unhanded(): boolean {
    return !this.#handed;
  }

  /** 手头还没交出去的，在哪几段。组着的字也算。 */
  get typing(): ParagraphId[] {
    const ids = this.#pending.map(({ edit }) => edit.paragraph);
    const { $from } = this.#view.state.selection;
    if (this.#view.composing && $from.parent.isTextblock) {
      ids.push(idOf($from.parent));
    }
    return ids;
  }

  /** 正在组字就等它自己结束，不打断。换稿件内容以前都要等。 */
  async quiet(): Promise<void> {
    while (!this.#view.isDestroyed && this.#view.composing) {
      // 组字刚结束时，最后一次改动还要过一小会儿才到。
      await new Promise((resolve) => setTimeout(resolve, 50));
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
    this.#due = undefined;
    this.#turn(state.apply(state.tr.setSelection(selection)), true);
    this.#tellLevel();
    this.#scrollTo(place.from, top);
    return true;
  }

  /** 把这一处标出来，不选中，光标可以留在查找框里。空着就是不标了。 */
  highlight(position: Position | undefined): void {
    this.#found = position;
    const { state } = this.#view;
    this.#decorate(state.doc);
    this.#view.updateState(state);
  }

  /** 这一处现在的文字。那一段不在了、没有这么长了，就没有。 */
  textAt(position: Position): string | undefined {
    const { doc } = this.#view.state;
    const place = placeOf(doc, position);
    return place && doc.textBetween(place.from, place.to);
  }

  /** 这一段现在的全部文字。不在了就没有。 */
  textOf(paragraph: ParagraphId): string | undefined {
    return locate(this.#view.state.doc, paragraph)?.node.textContent;
  }

  /** 这一段已经交出去的文字：手头还在打的不算。不在了就没有。 */
  sentTextOf(paragraph: ParagraphId): string | undefined {
    return this.#before.get(paragraph) ?? this.textOf(paragraph);
  }

  /** 这是第几段，从 1 数起。不在了就没有。 */
  nthOf(paragraph: ParagraphId): number | undefined {
    let nth = 0;
    let found = false;
    eachParagraph(this.#view.state.doc, (node) => {
      nth += 1;
      found = idOf(node) === paragraph;
      return !found;
    });
    return found ? nth : undefined;
  }

  /** 看一处是不是在光标前面，从光标往后找时用。全书的段落只走一遍，后面每处都不用再找。 */
  beforeCaret(): (position: Position) => boolean {
    const { doc, selection } = this.#view.state;
    const starts = new Map<ParagraphId, number>();
    eachParagraph(doc, (node, position) => starts.set(idOf(node), position));
    return ({ paragraph, start }) =>
      (starts.get(paragraph) ?? Infinity) + 1 + start < selection.from;
  }

  /** 照这几项改稿件，单独算一次编辑，马上交出去。 */
  run(changes: readonly EditChange[], caret?: Rewrite["caret"]): void {
    if (changes.length === 0) return;
    this.flush();
    const { state } = this.#view;
    const before = textsOf(state.doc, changes.flatMap(idsOf));
    const pointed = notesIn(this.#anchors, changes);
    const { tr } = state;
    applyEach(tr, this.#anchors, changes);
    if (changes.some(({ kind }) => kind !== "text")) evenOut(tr);
    const place =
      caret &&
      placeOf(tr.doc, {
        paragraph: caret.paragraph,
        start: caret.at,
        end: caret.at,
      });
    if (place) tr.setSelection(TextSelection.create(tr.doc, place.from));
    if (caret) tr.scrollIntoView();
    this.#ahead = this.#placeAhead(tr.selection, caret?.ahead ?? !!this.#ahead);
    this.#apply(tr, changes);
    this.#last = undefined;
    this.#handed = false;
    this.#events.onChanged();
    this.#handed = true;
    this.#events.onEdit({ changes, before }, false);
    const left = pointed.filter((note) => this.#numbers.heads.has(note));
    const gone = pointed.filter((note) => !left.includes(note));
    if (gone.length > 0) this.#events.onLeftNotes(gone);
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
    removeEventListener("mouseup", this.#onMouseUp);
    removeEventListener("mouseup", this.#gather);
    this.#line.destroy();
    this.#view.destroy();
  }

  #dispatch(transaction: Transaction): void {
    const { state } = this.#view;
    if (!transaction.docChanged) {
      const before = state.selection;
      const now = state.apply(transaction);
      if (now.selection.eq(before) || this.#view.composing || this.#pressing) {
        this.#view.updateState(now);
      } else {
        this.#turn(now, cameFromLeft(before, now.selection));
        // 按键连着按时，光标可能分几次才到，所以留着，下一次按键或者点才作废。
        this.#decide();
      }
      this.#tellLevel();
      return;
    }
    const edits = editsOf(transaction);
    if (edits) {
      const before = textsBefore(transaction);
      const { $from: caret } = transaction.selection;
      const typed = edits.map((edit) =>
        this.#type(edit, state.selection, caret.parentOffset),
      );
      this.#apply(
        transaction,
        typed.map(({ edit: { removed: _, ...change } }) => ({
          kind: "text",
          ...change,
        })),
      );
      const source = transaction.getMeta("uiEvent");
      if (edits.length > 0) this.#take(typed, before, source === "cut");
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

  /** 一处改动写在注号的哪一边，做完以后光标又在哪一边；锚点跟着挪好。 */
  #type(edit: Edit, selection: Selection, caret: number): Typed {
    const { paragraph, start, end, text } = edit;
    const was = this.#anchors.get(paragraph) ?? [];
    const range = this.#typedIn(edit, selection);
    const wasAhead =
      this.#ahead?.paragraph === paragraph && this.#ahead.at === range.end;
    const seenAt = (at: number) =>
      was.some((one) => one.at === at && isSeen(one));
    // 紧接在选着的、正组着的字后面的，就在后面那处注号的前面。
    const ahead =
      start === end &&
      seenAt(start) &&
      (range.start === range.end ? wasAhead : start === range.end);
    const done = { ...edit, before_anchors: ahead };
    moveAnchors(this.#anchors, done);

    let at = start + text.length;
    let stays = true;
    if (this.#view.composing) {
      range.end = Math.max(range.end, end) + at - end;
      range.start = Math.min(range.start, start);
      at = range.end;
      this.#composed = { paragraph, ...range };
      if (range.start === range.end) stays = wasAhead;
    } else if (caret !== at) {
      // 光标没有停在刚改完的地方。
      at = caret;
    } else if (!text) {
      if (range.start !== range.end) stays = !seenAt(start);
      // 退格删到注号跟前，光标还在它前面；从它后面往回删的，还在后面。
      else if (range.end === end) stays = seenAt(end) && wasAhead;
      else stays = !seenAt(start) || wasAhead;
    }
    const place = { paragraph, at };
    this.#ahead = stays && this.#seenAt(place) ? place : undefined;
    return { edit: done, was, now: this.#anchors.get(paragraph) ?? [] };
  }

  /** 改动以前，正组着的字、选着的字或者光标在这一段的哪里。 */
  #typedIn(
    { paragraph, start, end }: Edit,
    { empty, from, $from, $to }: Selection,
  ): { start: number; end: number } {
    const range = { start: $from.parentOffset, end: $to.parentOffset };
    if (this.#view.composing) {
      const { start, end } = this.#composed ?? range;
      return { start, end };
    }
    if (!empty || start !== end) return range;
    const moved = start !== range.start || idOf($from.parent) !== paragraph;
    if (this.#due || moved) {
      // 打得快时，光标挪过去了，编辑器还没有收到。
      const found = locate(this.#view.state.doc, paragraph)!;
      const position = found.position + 1 + start;
      const ahead = this.#due?.(position) ?? position > from;
      this.#ahead = ahead ? { paragraph, at: start } : undefined;
    }
    return { start, end };
  }

  /** 光标或者选区末尾停在这里的，是哪一处的前面。那里没有注号和图，就没有。 */
  #placeAhead({ $to, empty }: Selection, ahead: boolean): Place | undefined {
    if ((!ahead && empty) || !$to.parent.isTextblock) return undefined;
    const place = { paragraph: idOf($to.parent), at: $to.parentOffset };
    return this.#seenAt(place) ? place : undefined;
  }

  #seenAt({ paragraph, at }: Place): boolean {
    const all = this.#anchors.get(paragraph) ?? [];
    return all.some((one) => one.at === at && isSeen(one));
  }

  /** 换成这个状态，光标在注号的这一边。要换边画的重新画。 */
  #turn(state: EditorState, ahead: boolean): void {
    const old = this.#ahead;
    const now = this.#placeAhead(state.selection, ahead);
    if (old?.paragraph !== now?.paragraph || old?.at !== now?.at) {
      this.#ahead = now;
      this.#refresh(state.doc, [old, now]);
    }
    this.#view.updateState(state);
  }

  /** 光标到了再照 `due` 定在哪一边。过一会儿还没有动，就是本来就在那里，只换一边。 */
  #decideLater(due: (position: number) => boolean, wait: number): void {
    this.#due = due;
    setTimeout(() => {
      // 光标也可能只是来得慢，先留着，到了再定一次。
      if (this.#due === due && !this.#view.isDestroyed) this.#decide();
    }, wait);
  }

  #decide(): void {
    if (!this.#due || this.#pressing || this.#view.composing) return;
    const { state } = this.#view;
    this.#turn(state, this.#due(state.selection.from));
  }

  /** 点在注号、图的左半边算前面，右半边算后面。松开鼠标、光标到了再算数。 */
  #press({ clientX: x, clientY: y }: MouseEvent): void {
    this.#pressing = true;
    this.#pressed = { x, y };
    addEventListener("mouseup", this.#onMouseUp, { once: true });
  }

  readonly #onMouseUp = (): void => {
    this.#pressing = false;
    const { x, y } = this.#pressed;
    this.#decideLater((position) => this.#isLeftOf(position, x, y), 0);
  };

  /**
   * 从稿件旁边的空白处拖进来的，选区有一头在编辑器外面，中间隔着后面的整部稿件：这时不管怎么打字，
   * 浏览器都会写到别处去。松开鼠标就收回编辑器原来的光标那里；鼠标没松就组字的，组字以前收。
   */
  readonly #gather = (): void => {
    if (!this.#view.hasFocus()) return;
    const { anchorNode, focusNode } = getSelection()!;
    const { dom } = this.#view;
    if (dom.contains(anchorNode) && dom.contains(focusNode)) return;
    this.#view.focus();
  };

  #isLeftOf(position: number, x: number, y: number): boolean {
    const { node } = this.#view.domAtPos(position);
    const line = (node instanceof Element ? node : node.parentElement)?.closest(
      "p",
    );
    const all = [
      ...(line?.querySelectorAll(".ai7-note-number, .ai7-image") ?? []),
    ].filter((one) => this.#view.posAtDOM(one, 0) === position);
    if (all.length === 0) return true;
    const [first, last] = [all[0]!, all.at(-1)!].map((one) =>
      one.getBoundingClientRect(),
    ) as [DOMRect, DOMRect];
    // 号码写得小，比它所在的那一行矮。
    const around = 24;
    if (y < first.top - around) return true;
    if (y > last.bottom + around) return false;
    return x < (first.left + last.right) / 2;
  }

  #apply(tr: Transaction, changes: readonly EditChange[]): void {
    tr.setMeta(CHANGES, changes);
    this.#due = undefined;
    const typed = changes.every(({ kind }) => kind === "text");
    for (const change of changes) {
      // 标出来的那一处跟着挪；碰到了，或者动了段落，就不标了。
      this.#found &&= typed
        ? follow(this.#view.state.doc, change, this.#found)
        : undefined;
    }
    this.#line.follow(tr);
    if (typed) {
      this.#widgets = this.#widgets.map(tr.mapping, tr.doc);
      const ids = new Set(changes.flatMap(idsOf));
      this.#refresh(
        tr.doc,
        [...ids].map((paragraph) => ({ paragraph })),
      );
    } else {
      this.#redraw(tr.doc);
    }
    this.#view.updateState(this.#view.state.apply(tr));
    this.#tellLevel();
  }

  /** 从头排图和注的号码。改字只用 `#refresh` 动到的那几段。 */
  #redraw(doc: ProseMirrorNode): void {
    const all: Decoration[] = [];
    if (this.#anchors.size > 0 || this.#numbers.heads.size > 0) {
      this.#numbers = numbersOf(doc, this.#anchors);
      eachParagraph(doc, (node, position) => {
        const id = idOf(node);
        if (this.#anchors.has(id) || this.#numbers.labels.has(id)) {
          all.push(...this.#widgetsOf(node, position));
        }
      });
    }
    // 已经不在稿件里的图不留着。
    for (const key of this.#host.images.keys()) {
      const paragraph = key.split(" ")[1] as ParagraphId;
      if (!this.#anchors.has(paragraph)) this.#host.images.delete(key);
    }
    this.#widgets = DecorationSet.create(doc, all);
    this.#decorate(doc);
  }

  /** 只重排这几段的。 */
  #refresh(
    doc: ProseMirrorNode,
    places: Iterable<{ paragraph: ParagraphId } | undefined>,
  ): void {
    for (const place of places) {
      if (!place || !this.#anchors.has(place.paragraph)) continue;
      const found = locate(doc, place.paragraph);
      if (!found) continue;
      const { node, position } = found;
      const old = this.#widgets.find(position, position + node.nodeSize);
      this.#widgets = this.#widgets
        .remove(old)
        .add(doc, this.#widgetsOf(node, position));
    }
    this.#decorate(doc);
  }

  #widgetsOf(node: ProseMirrorNode, position: number): Decoration[] {
    const id = idOf(node);
    const ahead = this.#ahead?.paragraph === id ? this.#ahead.at : undefined;
    const anchors = this.#anchors.get(id) ?? [];
    return widgetsIn(node, position, anchors, this.#numbers, this.#host, ahead);
  }

  /** 画的东西里加上正在看的那一处查找结果。 */
  #decorate(doc: ProseMirrorNode): void {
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
    const { doc } = this.#view.state;
    const caret = doc.resolve(from);
    const ahead =
      this.#ahead?.paragraph === caret.parent.attrs.id &&
      this.#ahead?.at === caret.parentOffset;
    const done = rewrite(doc, this.#anchors, from, to, lines, ahead);
    if (typeof done === "string") this.#events.onRefused(done);
    else this.run(done.changes, done.caret);
  }

  #onKey(event: KeyboardEvent): boolean {
    const { key } = event;
    // 两个都看：按着哪一个都不是在打字。是不是本平台的快捷键，另由 `withCommand` 认。
    const command = event.ctrlKey || event.metaKey;
    const { doc, selection } = this.#view.state;
    const { $from, $to, empty } = selection;
    if (withCommand(event) && ["z", "y"].includes(key.toLowerCase())) {
      const redo = key.toLowerCase() === "y" || event.shiftKey;
      this.#events.onHistory(redo ? "redo" : "undo");
      return true;
    }
    // 组字中的键归输入法。
    if (event.isComposing || this.#view.composing) return false;
    this.#pressing = false;
    this.#decide();
    // 走开了就不算了；打字时光标可能还没有到，留着。
    if (/^(Arrow|Page)/.test(key)) this.#due = undefined;
    if (this.#stepOver(event)) return true;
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
    const beside = this.#widgets.find(pos, pos, (spec) => !isOnWords(spec));
    if (command || beside.length === 0) return false;
    const [from, to] =
      key === "Backspace"
        ? [pos - lastCharacter(text.slice(0, at)).length, pos]
        : [pos, pos + firstCharacter(text.slice(at)).length];
    this.#view.dispatch(this.#view.state.tr.delete(from, to));
    return true;
  }

  /** 光标左右走，注号和图算一步：先停在这一边，再到那一边。到行首、行末的，落在最外面。 */
  #stepOver({ key, shiftKey, altKey, ctrlKey, metaKey }: KeyboardEvent) {
    if (shiftKey) return false;
    const [left, right] = [key === "ArrowLeft", key === "ArrowRight"];
    const edge =
      key === "Home" || key === "End" || (metaKey && (left || right));
    if (edge) {
      const ahead = key === "Home" || left;
      this.#decideLater(() => ahead, EDGE_MS);
      return false;
    }
    if ((!left && !right) || altKey || ctrlKey || metaKey) return false;
    const { selection } = this.#view.state;
    const { empty, $from } = selection;
    if (!empty || !$from.parent.isTextblock) return false;
    const ahead = !!this.#ahead;
    const here = { paragraph: idOf($from.parent), at: $from.parentOffset };
    if (ahead !== right || !this.#seenAt(here)) return false;
    this.#turn(this.#view.state, !ahead);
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
    const lines = breaks ? ["", ""] : [type === "insertText" ? data! : ""];
    if (from < 0 || to < 0) {
      // 鼠标还没松开，选区有一头在编辑器外面（见 `#gather`），不能照它换。字写在原来的光标那里。
      const { head } = this.#view.state.selection;
      this.#gather();
      if (!type.startsWith("delete")) this.#rewrite(head, head, lines);
      event.preventDefault();
      return true;
    }
    const inside = doc.resolve(from).sameParent(doc.resolve(to));
    if (inside && !breaks) return false;
    this.#rewrite(from, to, lines);
    event.preventDefault();
    return true;
  }

  #take(all: Typed[], before: Map<ParagraphId, string>, alone: boolean): void {
    const now = Date.now();
    const first = all[0]!.edit;
    if (!this.#view.composing) {
      const last = this.#pending.at(-1);
      // 停过手的早该交了。页面忙，定时的还没有轮到，按钟点补上，不能并成一次。
      // 前面是正在组的字就不算：停得再久也不交，拼音得等着换成最后的字。
      const { at = now, composing = false } = this.#last ?? {};
      const paused = !composing && now - at >= PAUSE_MS;
      const goesOn =
        !alone &&
        !paused &&
        all.length === 1 &&
        last &&
        merge(last.edit, first);
      if (!goesOn) this.#submit();
    }
    if (this.#pending.length === 0) {
      const last = this.#last;
      this.#goesOn =
        !alone &&
        !!last &&
        now - last.at < SAME_STEP_MS &&
        !!merge(last.edit, first);
      this.#pendingSince = now;
    }
    const fresh = this.#pending.length === 0;
    for (const [id, text] of before) {
      if (!this.#before.has(id)) this.#before.set(id, text);
    }
    this.#pending = all.reduce(take, this.#pending);
    const { composing } = this.#view;
    this.#last = { edit: this.#pending.at(-1)!.edit, at: now, composing };
    this.#handed = false;
    this.#events.onChanged();
    if (fresh) this.#events.onPending(true);
    if (alone) {
      this.#submit();
      this.#last = undefined;
      return;
    }
    this.#sketch ??= setTimeout(() => {
      this.#sketch = undefined;
      if (this.#view.composing) return;
      this.#handed = true;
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
    this.#handed = true;
    const edit = this.#collected();
    this.#pending = [];
    this.#before.clear();
    if (edit) this.#events.onEdit(edit, this.#goesOn);
    else this.#events.onSketch(undefined, this.#goesOn);
    this.#events.onPending(false);
  }

  /** 手头的合成一次编辑。改了又改回去的不算。 */
  #collected(): Unsaved | undefined {
    const changes = changesOf(this.#pending);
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

/** 光标从左边走到这里的：停在注号前面。 */
function cameFromLeft(old: Selection, now: Selection): boolean {
  if (old.empty) return now.from > old.from;
  // 选着的字收起来，到了选区的末尾，注号在选着的字后面。
  return now.from >= old.to;
}

/** 这几项改动里要删掉的段，里面有哪几条注的号码。 */
function notesIn(
  anchors: Anchors,
  changes: readonly EditChange[],
): ParagraphId[] {
  return changes.flatMap((change) =>
    change.kind !== "remove"
      ? []
      : (anchors.get(change.paragraph) ?? []).flatMap((one) =>
          one.what === "note" ? [one.note] : [],
        ),
  );
}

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

const chosenText = ({ $from, from, to }: Selection): string =>
  $from.doc.textBetween(from, to, "\n");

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

/** 把文档换成 `now`，一样的段落不碰。`now` 是没有分成一截一截的。 */
function replaceBlocks(tr: Transaction, now: ProseMirrorNode): void {
  const old: Block[] = [];
  const oldNotes: Block[] = [];
  tr.doc.forEach((node, from) => {
    if (node.type.name === "notes") oldNotes.push({ node, from });
    else
      node.forEach((one, at) => old.push({ node: one, from: from + 1 + at }));
  });
  const isNotes = ({ type }: ProseMirrorNode) => type.name === "notes";
  const body = now.children.filter((one) => !isNotes(one));
  // 从后往前换，前面的位置不动。
  replaceAmong(tr, oldNotes, tr.doc.content.size, now.children.filter(isNotes));
  // 正文加在最后的，加在最后一截里面。
  let end = 0;
  tr.doc.forEach((node, from) => {
    if (!isNotes(node)) end = from + node.nodeSize - 1;
  });
  replaceAmong(tr, old, end, body);
  evenOut(tr);
}

interface Block {
  node: ProseMirrorNode;
  from: number;
}

/** 见 `replaceBlocks`。`end` 是最后一块的后面。 */
function replaceAmong(
  tr: Transaction,
  old: readonly Block[],
  end: number,
  now: readonly ProseMirrorNode[],
): void {
  const least = Math.min(old.length, now.length);
  let start = 0;
  while (start < least && old[start]!.node.eq(now[start]!)) start += 1;
  let same = 0;
  while (
    same < least - start &&
    old[old.length - 1 - same]!.node.eq(now[now.length - 1 - same]!)
  ) {
    same += 1;
  }
  const oldEnd = old.length - same;
  const put = (first: number, last: number, all: ProseMirrorNode[]): void => {
    if (first === last && all.length === 0) return;
    const from = old[first]?.from ?? end;
    const { node, from: at } = old[last - 1] ?? {};
    const to = first === last ? from : at! + node!.nodeSize;
    tr.step(new ReplaceStep(from, to, new Slice(Fragment.from(all), 0, 0)));
  };
  const nodes = now.slice(start, now.length - same);
  const aligned =
    old.length === now.length &&
    nodes.every(
      ({ attrs }, nth) => attrs.id === old[start + nth]!.node.attrs.id,
    );
  if (!aligned) {
    put(start, oldEnd, nodes);
    return;
  }
  // 段落没有增减，只是几处换了字：从后往前一段一段换，中间没动的留着。
  for (let nth = oldEnd - 1; nth >= start; nth -= 1) {
    const node = now[nth]!;
    if (!old[nth]!.node.eq(node)) put(nth, nth + 1, [node]);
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

/** 换过以后，头一处变了的地方在哪里；`typed` 是那里多出了字，光标在字的后面。 */
function changedPlace(
  old: ProseMirrorNode,
  now: ProseMirrorNode,
): { position: number; typed: boolean } | undefined {
  const texts = new Map<ParagraphId, string>();
  eachParagraph(old, (node) => texts.set(idOf(node), node.textContent));
  let place: { position: number; typed: boolean } | undefined;
  eachParagraph(now, (node, position) => {
    const was = texts.get(idOf(node));
    const text = node.textContent;
    if (was === text) return true;
    const change = difference(was ?? "", text);
    const end = change.start + change.text.length;
    place = { position: position + 1 + end, typed: !!change.text };
    return false;
  });
  return place;
}
