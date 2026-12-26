// 一部打开着的稿件里，标记这一边的状态。底色和右栏都看它。
//
// 手里只有两份标记：视野附近几段的（`near`），和右栏列表翻到的那一页（`listed`）。
// 稿件里有多少标记都一样，打一个字不会把它们走一遍。

import type { Mark } from "../../generated/Mark";
import type { MarkChange } from "../../generated/MarkChange";
import type { MarkCounts } from "../../generated/MarkCounts";
import type { MarkFilter } from "../../generated/MarkFilter";
import type { MarkId } from "../../generated/MarkId";
import type { NewMark } from "../../generated/NewMark";
import type { ParagraphId } from "../../generated/ParagraphId";
import type { Position } from "../../generated/Position";
import type { WhichMarks } from "../../generated/WhichMarks";
import type { WriteOp } from "../../generated/WriteOp";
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
}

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
  });
  text: Text | undefined;
  /** 按卡片记着：卡片滚出视野拆掉了，滚回来写的字还在。 */
  readonly drafts = new Map<MarkId, Draft>();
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

const models = new WeakMap<Session, Model>();

export function modelOf(session: Session): Model {
  const known = models.get(session);
  if (known) return known;
  const model = new Model(session);
  models.set(session, model);
  return model;
}
