// 一部打开着的稿件里，标记这一边的状态。底色和右栏都看它。
//
// 手里只有两份标记：视野附近几段的（`near`），和右栏列表翻到的那一页（`listed`）。
// 稿件里有多少标记都一样，打一个字不会把它们走一遍。

import type { Mark } from "../../generated/Mark";
import type { MarkChange } from "../../generated/MarkChange";
import type { MarkCounts } from "../../generated/MarkCounts";
import type { MarkFilter } from "../../generated/MarkFilter";
import type { MarkId } from "../../generated/MarkId";
import type { MarkKind } from "../../generated/MarkKind";
import type { MarkReply } from "../../generated/MarkReply";
import type { NewMark } from "../../generated/NewMark";
import type { Page } from "../../generated/Page";
import type { ParagraphId } from "../../generated/ParagraphId";
import type { Position } from "../../generated/Position";
import type { ReplyId } from "../../generated/ReplyId";
import type { WhichMarks } from "../../generated/WhichMarks";
import type { WriteOp } from "../../generated/WriteOp";
import {
  type HalfComment,
  type HalfPlace,
  LocalDrafts,
} from "../../pages/manuscript/localDrafts";
import { beginning } from "../../pages/manuscript/document";
import type { Session } from "../../pages/manuscript/session";
import { Store } from "../../shell/store";
import { randomId } from "../../transport/id";

/** 右栏在看哪一份。`follow` 跟着正文，别的是整部稿件里的。 */
export type Scope = "follow" | "all" | "unplaced" | "conflicts" | "unreviewed";

export interface State {
  counts: MarkCounts | undefined;
  scope: Scope;
  filter: MarkFilter;
  near: readonly Mark[];
  listed: readonly Mark[];
  /** 现在这一页之前翻过的各页从哪里起，和下一页从哪里起。 */
  pages: readonly (string | null)[];
  next: string | null;
  current: MarkId | undefined;
  /** 整组接受前要先看一遍的。 */
  review: Review | undefined;
  busy: boolean;
  /** 在等输入法里的字选好，这一步还没做。 */
  waiting: boolean;
  /** 哪几段定位不上的卡片多摆了几条。 */
  unfolded: ReadonlyMap<ParagraphId, number>;
  /** 列表和计数各读各的，一样读成了盖不掉另一样没读成。 */
  failed: boolean;
  countsFailed: boolean;
  /** 编辑几次说了要接着写新加的那条。每多一次，光标就放回那个框里。 */
  asked: number;
}

/** 选中的一段里的字。 */
export interface Selected {
  position: Position;
  /** 在表格里，不能改。 */
  cell: boolean;
  text: string;
}

export interface Review {
  mark: Mark;
  /** 整组的全部，看得见看不见的都在。 */
  members: readonly Mark[];
  /** 改过再接受的，这一条实际要写的字。 */
  applied: string | null;
}

/** 卡片里写到一半的。 */
export interface Draft {
  form: "edit" | "reply" | "rewrite";
  value: string;
  /** 交上去以后那条回复的号。 */
  id?: ReplyId;
  /** 卡片在哪一段。滚远了手里就没有那条标记了，回去时照它找。 */
  paragraph?: ParagraphId;
  /** 点开时先填着的字。没有动过的不算写了。 */
  start?: string;
}

/** 正要新加、写到一半的那一条。 */
export interface Adding {
  /** 交上去以后那条批注的号。跨段的是头一条的。 */
  id: MarkId;
  kind: MarkKind;
  value: string;
  /** 写的时候选中的是哪几处。 */
  places: readonly HalfPlace[];
  /** 从本机找回来的：稿件里的选区已经没有了，编辑没有另选，就照 `places` 加。 */
  found: boolean;
}

/** 写到一半的批注：各是怎么开头的，本机都记下了没有。 */
export interface HalfWritten {
  written: string[];
  stored: boolean;
}

/** 新加的那条在本机没有卡片的号。 */
const NEW = null;
type Where = MarkId | typeof NEW;

/** 插件交给模型的几样稿件里的事。 */
export interface Text {
  /** 稿件摆在页面上。收起来的不读任何东西。 */
  shown(): boolean;
  /** 视野附近的段，按先后。没摆出来就是空的。 */
  visible(): ParagraphId[];
  selection(): Selected[];
  /** 把这一段滚到看得见。不动光标。 */
  show(paragraph: ParagraphId): void;
}

/** 一段上定位不上的，先摆这几张；点一次多摆这么多。整段删掉以后，一处能堆几千条。 */
const FEW = 5;
export const MORE = 50;

/** 右栏这时列出来的，和收起了几条：记在每处摆出来的最后一张后面。 */
export interface Listing {
  cards: readonly Mark[];
  /** 连收着的在内，按先后。走查和“处置完到下一张”照它数，收着的也不跳过。 */
  all: readonly Mark[];
  folds: ReadonlyMap<MarkId, Fold>;
}

export interface Fold {
  paragraph: ParagraphId;
  shown: number;
  hidden: number;
}

/** 写之前等手头的字存好，最多等这么久。 */
const SETTLE_MS = 5000;

export class Model {
  readonly state = new Store<State>({
    counts: undefined,
    scope: "follow",
    filter: { states: ["open"], kinds: [], origins: [] },
    near: [],
    listed: [],
    pages: [null],
    next: null,
    current: undefined,
    review: undefined,
    busy: false,
    waiting: false,
    unfolded: new Map(),
    failed: false,
    countsFailed: false,
    asked: 0,
  });
  text: Text | undefined;
  /** 按卡片记着：卡片滚出视野拆掉了，滚回来写的字还在。 */
  readonly drafts = new Map<MarkId, Draft>();
  /** 正要新加的那一条。开着小表单就有。 */
  readonly adding = new Store<Adding | undefined>(undefined);
  readonly #local = new LocalDrafts();
  /** 本机没有记下来的那几条。 */
  readonly #unstored = new Set<Where>();
  #storing: Promise<unknown> = Promise.resolve();
  /** 正往视野外的这一条走，它还没读出来。 */
  going: MarkId | undefined;
  #dirty = false;
  #reading = false;
  #retry: ReturnType<typeof setTimeout> | undefined;
  /** 上一次读的是哪几段。 */
  #asked: ReadonlySet<ParagraphId> = new Set();
  #stop: (() => void) | undefined;

  constructor(readonly session: Session) {}

  get #manuscript() {
    return this.session.book.value.manuscript;
  }

  set(change: Partial<State>): void {
    this.state.set({ ...this.state.value, ...change });
  }

  attach(text: Text): void {
    this.text = text;
  }

  detach(): void {
    this.show(false);
    this.text = undefined;
  }

  /** 稿件摆出来了、收起来了。收起来就不再看计数，通知来了也不读。 */
  show(shown: boolean): void {
    if (!shown) {
      this.#stop?.();
      this.#stop = undefined;
      clearTimeout(this.#retry);
      this.#retry = undefined;
      return;
    }
    if (this.#stop) return;
    const params = { manuscript: this.#manuscript };
    this.#stop = this.session.app.cache.watch(
      { name: "marks.counts", params },
      ({ value, error }) => {
        const first = !this.#answered;
        this.set({ countsFailed: !!error });
        // 头一次就读不成，眼前的标记照样读。再回话读不成的不为它多读一次。
        if (error && first && this.#dirty) void this.#fetch();
        // 按给没给新的一份看，不比版本号：服务恢复过库，版本号可能碰巧一样。
        if (!value || value === this.state.value.counts) return;
        this.set({ counts: value });
        this.stale();
      },
    );
    if (this.#dirty) void this.#fetch();
  }

  /** 手里的可能旧了：标记变了，或者稿件整个换过。 */
  stale(): void {
    this.#dirty = true;
    void this.#fetch();
  }

  /** 没读成，编辑点了再来。计数和列表都重读。 */
  retry(): void {
    const params = { manuscript: this.#manuscript };
    this.session.app.cache.check({ name: "marks.counts", params });
    this.stale();
  }

  /**
   * 视野可能换了地方。露出了没读过的段才读：段变少了不算，比如打开时字体晚换上，每段变高，
   * 看得见的段比头一次少。
   */
  looked(): void {
    if (!this.text?.shown()) return;
    if (this.text.visible().some((one) => !this.#asked.has(one))) this.stale();
  }

  get #answered(): boolean {
    const { counts, countsFailed } = this.state.value;
    return !!counts || countsFailed;
  }

  async #fetch(): Promise<void> {
    if (this.#reading) return;
    this.#reading = true;
    let again = false;
    try {
      // 头一次计数还没回话就不读：它一到总要读一遍，抢在前面读的就白读了。
      while (this.#dirty && this.text?.shown() && this.#answered) {
        // 还有没存好的字时，服务里的位置对不上眼前的字，等存好了再读。
        if (this.session.unsaved) {
          this.#retry ??= setTimeout(() => {
            this.#retry = undefined;
            void this.#fetch();
          }, 150);
          return;
        }
        this.#dirty = false;
        const paragraphs = this.text.visible();
        this.#asked = new Set(paragraphs);
        const near =
          paragraphs.length > 0
            ? await this.#all({ by: "paragraphs", paragraphs })
            : [];
        const page = await this.#page();
        // 读的途中又打了字：读到的位置可能对不上眼前的，不用它。
        if (this.session.unsaved) this.#dirty = true;
        else {
          this.set({ near, ...page, failed: false });
          this.going = undefined;
        }
      }
    } catch {
      // 没读成的不记成欠着：收起来再摆出来不自己重读，等下一次变动，或者编辑点“再试一次”。
      // 读的途中来过新的变动，那一次还是要读。
      again = this.#dirty;
      this.set({ failed: true });
    } finally {
      this.#reading = false;
    }
    if (again) void this.#fetch();
  }

  async #read(which: WhichMarks, after: string | null) {
    const params = { manuscript: this.#manuscript, which, after };
    const read = await this.session.app.client.read({
      name: "marks.page",
      params,
    });
    return read!.value;
  }

  /** 一种要法的全部标记。 */
  async #all(which: WhichMarks): Promise<Mark[]> {
    const all: Mark[] = [];
    let after: string | null = null;
    do {
      const page = await this.#read(which, after);
      all.push(...page.items);
      after = page.next;
    } while (after !== null);
    return all;
  }

  /** 右栏那一页。跟着正文时用不着。 */
  async #page(): Promise<Pick<State, "listed" | "next">> {
    const { scope, filter, pages } = this.state.value;
    if (scope === "follow") return { listed: [], next: null };
    const which: WhichMarks =
      scope === "all" ? { by: "matching", filter } : { by: scope };
    const page = await this.#read(which, pages.at(-1)!);
    return { listed: page.items, next: page.next };
  }

  /** 卡片里写到了这里；没有 `draft` 是交出去了、不要了。本机跟着记下、清掉。 */
  keep(mark: Mark, draft?: Pick<Draft, "form" | "value">): void {
    const { id, position, replacement } = mark;
    if (!draft) {
      this.drafts.delete(id);
      return this.#forget([id]);
    }
    const start = draft.form === "edit" ? (replacement ?? "") : "";
    const { paragraph } = position;
    const reply = this.drafts.get(id)?.id ?? randomId<ReplyId>();
    this.drafts.set(id, { ...draft, id: reply, paragraph, start });
    const { value } = draft;
    if (!value.trim() || value === start) return this.#forget([id]);
    const place = { position, text: "", whole: "", cell: false };
    this.#store(id, { ...draft, id: reply }, [place]);
  }

  /** 新加的那条写到了这里；空着是加好了、不要了。 */
  write(adding: Pick<Adding, "kind" | "value"> | undefined): void {
    if (!adding) {
      this.adding.set(undefined);
      return this.#forget([NEW]);
    }
    const old = this.adding.value;
    const chosen = this.chosen();
    // 找回来的，编辑没有另选以前，还是原来那几处。
    const found = !!old?.found && !chosen.some(hasText);
    const places = found
      ? old.places
      : chosen.map((one) => ({
          ...one,
          whole: this.session.editor?.textOf(one.position.paragraph) ?? "",
        }));
    const { kind, value } = adding;
    const id = old?.id ?? randomId<MarkId>();
    this.adding.set({ id, kind, value, places, found });
    if (!value.trim()) return this.#forget([NEW]);
    this.#store(NEW, { id, form: kind, value }, places);
  }

  /** 稿件里现在选中的。 */
  chosen(): readonly Selected[] {
    return this.text?.selection() ?? [];
  }

  /**
   * 找回来的那条原来要加在哪几处。那几段变过一个字，就说不准还是不是那里，返回空的，
   * 以后照编辑重新选的来。
   */
  foundPlaces(): readonly HalfPlace[] | undefined {
    const adding = this.adding.value!;
    const { editor } = this.session;
    const same = adding.places.every(
      ({ position: { paragraph }, whole }) =>
        editor?.textOf(paragraph) === whole,
    );
    if (same && adding.places.length > 0) return adding.places;
    this.adding.set({ ...adding, places: [], found: false });
    return undefined;
  }

  /** 上次写到一半的，从本机找回来。这边已经在写的不动。读不出来就抛错。 */
  async findHalfWritten(): Promise<void> {
    const all = await this.#local.halfComments(this.session.book.value.id);
    for (const one of all) {
      const { mark, form, value, places } = one;
      if (mark === NEW ? this.adding.value : this.drafts.has(mark)) continue;
      if (await this.#received(one)) {
        this.#forget([mark]);
      } else if (mark === NEW) {
        const [id, kind] = [one.id as MarkId, form as MarkKind];
        this.adding.set({ id, kind, value, places, found: true });
      } else {
        const paragraph = places[0]?.position.paragraph;
        const id = one.id as ReplyId;
        const draft = { id, form: form as Draft["form"], value };
        this.drafts.set(mark, paragraph ? { ...draft, paragraph } : draft);
      }
    }
    if (all.length > 0) this.set({});
  }

  /** 上次交上去、没等到回音就没了的，服务是不是已经收下。问不出来就当没有，留着给编辑看。 */
  async #received({ mark, id, form, places }: HalfComment): Promise<boolean> {
    try {
      if (mark === NEW) {
        const paragraphs = places.map(({ position }) => position.paragraph);
        const marks = await this.#all({ by: "paragraphs", paragraphs });
        return marks.some((one) => one.id === id);
      }
      let after: string | null = null;
      while (form === "reply") {
        const params = { manuscript: this.#manuscript, mark, after };
        const read: { value: Page<MarkReply> } | undefined =
          await this.session.app.client.read({
            name: "marks.replies",
            params,
          });
        const page: Page<MarkReply> = read!.value;
        if (page.items.some((one) => one.id === id)) return true;
        if (page.next === null) break;
        after = page.next;
      }
    } catch {
      // 没读成。
    }
    return false;
  }

  get halfWritten(): HalfWritten {
    const { value: adding } = this.adding;
    const all = [...(adding ? [adding] : []), ...this.drafts.values()];
    const written = all.filter(isWritten).map(({ value }) => beginning(value));
    return { written, stored: this.#unstored.size === 0 };
  }

  /** 正往本机记的都有了结果。 */
  async settle(): Promise<void> {
    await this.#storing;
  }

  async dropHalfWritten(): Promise<void> {
    const all: Where[] = [NEW, ...this.drafts.keys()];
    this.drafts.clear();
    this.adding.set(undefined);
    this.set({});
    this.#forget(all);
    await this.#storing;
  }

  /** 回到写到一半的那一条。 */
  resumeWriting(): void {
    if (this.adding.value && isWritten(this.adding.value)) {
      this.set({ asked: this.state.value.asked + 1 });
      return;
    }
    const [id, draft] =
      [...this.drafts].find(([, one]) => isWritten(one)) ?? [];
    if (!id) return;
    const { near, listed } = this.state.value;
    const mark = [...near, ...listed].find((one) => one.id === id);
    const paragraph = mark?.position.paragraph ?? draft!.paragraph;
    if (paragraph) this.text?.show(paragraph);
    this.select(id);
  }

  #store(
    mark: Where,
    draft: Pick<HalfComment, "id" | "form" | "value">,
    places: readonly HalfPlace[],
  ): void {
    const { id: book } = this.session.book.value;
    const kept = this.#local.keepHalf({
      book,
      mark,
      id: draft.id,
      form: draft.form,
      value: draft.value,
      places,
    });
    this.#storing = kept.then((stored) => {
      if (stored) this.#unstored.delete(mark);
      else this.#unstored.add(mark);
    });
  }

  #forget(marks: readonly Where[]): void {
    for (const mark of marks) this.#unstored.delete(mark);
    this.#storing = this.#local.dropHalf(this.session.book.value.id, marks);
  }

  look(scope: Scope): void {
    this.set({ scope, pages: [null], listed: [], next: null });
    this.stale();
  }

  filterBy(filter: MarkFilter): void {
    this.set({ filter, pages: [null], listed: [], next: null });
    this.stale();
  }

  turn(forward: boolean): void {
    const { pages, next } = this.state.value;
    this.set({
      pages: forward ? [...pages, next] : pages.slice(0, -1),
    });
    this.stale();
  }

  select(mark: MarkId | undefined): void {
    if (mark !== this.state.value.current) this.set({ current: mark });
  }

  /** 右栏这时列出来的。 */
  cards(state = this.state.value): readonly Mark[] {
    return this.listing(state).cards;
  }

  listing(state = this.state.value): Listing {
    const folds = new Map<MarkId, Fold>();
    // 别的几种是一页一页读的，本来就摆不多。
    if (state.scope !== "follow") {
      return { cards: state.listed, all: state.listed, folds };
    }
    const { states, kinds, origins } = state.filter;
    const piles = new Map<ParagraphId, Fold & { last: MarkId }>();
    const all = state.near.filter(
      (one) =>
        (states.length === 0 || states.includes(one.state)) &&
        (kinds.length === 0 || kinds.includes(one.kind)) &&
        (origins.length === 0 || origins.includes(one.source.from)),
    );
    const cards = all.filter((one) => {
      if (one.placed || one.state !== "open") return true;
      const { paragraph } = one.position;
      let pile = piles.get(paragraph);
      if (!pile) {
        pile = { paragraph, shown: 0, hidden: 0, last: one.id };
        piles.set(paragraph, pile);
      }
      const few = state.unfolded.get(paragraph) ?? FEW;
      // 选中的那一张总摆着。
      if (pile.shown < few || one.id === state.current) {
        pile.shown += 1;
        pile.last = one.id;
        return true;
      }
      pile.hidden += 1;
      return false;
    });
    for (const { last, ...fold } of piles.values()) {
      if (fold.hidden > 0) folds.set(last, fold);
    }
    return { cards, all, folds };
  }

  unfold({ paragraph, shown }: Fold): void {
    const unfolded = new Map(this.state.value.unfolded);
    this.set({ unfolded: unfolded.set(paragraph, shown + MORE) });
  }

  /** 整部稿件里符合这个要法的，批量处理前列出来用。 */
  async everyMatching(filter: MarkFilter): Promise<Mark[]> {
    return this.#all({ by: "matching", filter });
  }

  /**
   * 没复审的标记不在按段、按条件的读法里，只能从它们自己那份清单里找。找够 `count` 条就停。
   */
  async #unreviewed(
    wanted: (one: Mark) => boolean,
    count: number,
  ): Promise<Mark[]> {
    const found: Mark[] = [];
    let after: string | null = null;
    do {
      const page = await this.#read({ by: "unreviewed" }, after);
      found.push(...page.items.filter(wanted));
      after = page.next;
    } while (after !== null && found.length < count);
    return found;
  }

  /** 整组接受前，把整组读出来摆给编辑看。 */
  async review(mark: Mark, applied: string | null): Promise<void> {
    try {
      const { id, size } = mark.bundle!;
      const of = (one: Mark) => one.bundle?.id === id;
      const all = await this.everyMatching({
        states: [],
        kinds: [mark.kind],
        origins: [],
      });
      const members = all.filter(of);
      if (members.length < size) {
        members.push(...(await this.#unreviewed(of, size - members.length)));
        // 两份清单拼起来的，照稿件里的先后排。
        const paragraphs = this.session.editor?.paragraphs() ?? [];
        const at = new Map(paragraphs.map((one, nth) => [one.id, nth]));
        const where = ({ position }: Mark) => at.get(position.paragraph) ?? 0;
        members.sort(
          (a, b) => where(a) - where(b) || a.position.start - b.position.start,
        );
      }
      this.set({ review: { mark, members, applied } });
    } catch (caught) {
      this.session.fail(caught);
    }
  }

  /** 视野里走到头了：问服务往前往后的下一条，到它那里去。 */
  async beyond(from: Mark, backwards: boolean): Promise<void> {
    const { filter } = this.state.value;
    try {
      let { position } = from;
      let mark: Mark;
      // 报在页面上没有的段上的，走不过去：从它接着往下问。它在“位置待确认”里照样看得到。
      do {
        const params = {
          manuscript: this.#manuscript,
          filter,
          from: position,
          backwards,
        };
        const read = await this.session.app.client.read({
          name: "marks.next",
          params,
        });
        if (!read?.value) return;
        mark = read.value;
        position = mark.position;
      } while (
        !this.session.element.querySelector(
          `p[data-id="${position.paragraph}"]`,
        )
      );
      this.going = mark.id;
      this.select(mark.id);
      this.text?.show(mark.position.paragraph);
    } catch (caught) {
      this.session.fail(caught);
    }
  }

  /**
   * 处置和改动，一次写。`seen` 是编辑看着点的那几条：接受前再读一次，和看到的不一样了就不做。
   * 做成了返回 `true`。
   */
  async change(
    changes: () => MarkChange[] | undefined,
    seen: readonly Mark[] = [],
  ): Promise<boolean> {
    return this.#write(async (base, text) => {
      if (await this.#rewritten(seen)) {
        this.session.say("这一条刚才在别处改过了，看一下现在的样子再决定。");
        return undefined;
      }
      const made = changes();
      if (!made) return undefined;
      const manuscript = this.#manuscript;
      const intent = randomId<never>();
      return {
        name: "marks.change",
        params: { manuscript, base, text, intent, changes: made },
      };
    });
  }

  /** 加几条，跨段的连成一组。`marks` 轮到它时才叫，那时位置才对得上稿件的版本。 */
  async add(marks: () => NewMark[] | undefined): Promise<boolean> {
    return this.#write(async (_, text) => {
      const made = marks();
      if (!made) return undefined;
      const params = {
        manuscript: this.#manuscript,
        text,
        intent: randomId<never>(),
        bundle: made.length > 1 ? randomId<never>() : null,
        marks: made,
      };
      return { name: "marks.add", params };
    });
  }

  /** 要接受的这几条，服务里的改法和原文还是不是编辑看到的那样。 */
  async #rewritten(seen: readonly Mark[]): Promise<boolean> {
    if (seen.length === 0) return false;
    const paragraphs = [...new Set(seen.map((one) => one.position.paragraph))];
    const now = await this.#all({ by: "paragraphs", paragraphs });
    const byId = new Map(now.map((one) => [one.id, one]));
    const missing = new Set(
      seen.filter((one) => !byId.has(one.id)).map((one) => one.id),
    );
    if (missing.size > 0) {
      const wanted = (one: Mark) => missing.has(one.id);
      for (const one of await this.#unreviewed(wanted, missing.size)) {
        byId.set(one.id, one);
      }
    }
    return seen.some((one) => {
      const found = byId.get(one.id);
      return (
        !found ||
        found.quote !== one.quote ||
        found.replacement !== one.replacement ||
        found.state !== one.state
      );
    });
  }

  async #write(
    make: (base: never, text: never) => Promise<WriteOp | undefined>,
  ): Promise<boolean> {
    if (this.state.value.busy) return false;
    this.set({ busy: true });
    const { session } = this;
    try {
      // 正在组字就等它自己结束，不打断：打断了，拼音会原样留在稿件里。
      // 马上就好的不提，等得久一点才说在等什么。
      const slow = setTimeout(() => this.set({ waiting: true }), 100);
      try {
        await session.editor?.quiet();
      } finally {
        clearTimeout(slow);
        this.set({ waiting: false });
      }
      await session.settle(SETTLE_MS);
      if (session.unsaved) {
        session.say("还有字没有存好，这一步先没做。等显示“已保存”以后再试。");
        return false;
      }
      const receipt = await session.perform(async () => {
        const read = await session.app.client.read({
          name: "marks.counts",
          params: { manuscript: this.#manuscript },
        });
        const text = session.version;
        if (!read || text === undefined) return undefined;
        return make(read.version as never, text as never);
      });
      return !!receipt;
    } catch (caught) {
      session.fail(caught);
      return false;
    } finally {
      this.set({ busy: false });
      this.stale();
    }
  }
}

/** 真写了字，不只是开着。 */
const isWritten = ({ value, start }: { value: string; start?: string }) =>
  !!value.trim() && value !== start;

export const hasText = ({ position }: Pick<Selected, "position">): boolean =>
  position.start !== position.end;

const models = new WeakMap<Session, Model>();

export function modelOf(session: Session): Model {
  const known = models.get(session);
  if (known) return known;
  const model = new Model(session);
  models.set(session, model);
  return model;
}
