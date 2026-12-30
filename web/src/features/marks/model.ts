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
import type { ReplyId } from "../../generated/ReplyId";
import type { WhichMarks } from "../../generated/WhichMarks";
import type { WriteOp } from "../../generated/WriteOp";
import {
  type HalfComment,
  type HalfPlace,
  type Kept,
  LocalDrafts,
} from "../../pages/manuscript/localDrafts";
import { beginning } from "../../pages/manuscript/document";
import type { Moved } from "../../pages/manuscript/editor";
import type { Session, Step } from "../../pages/manuscript/session";
import type { Notice } from "../../shell/nextStep";
import { Store } from "../../shell/store";
import { toFailure } from "../../transport/host";
import { randomId } from "../../transport/id";
import { hasText, placesNow } from "./places";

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
  /** 编辑说了要接着写的那一条：它的框一摆出来，光标就放进去。 */
  resuming: Where | undefined;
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
  /** 卡片里点开的小表单。别的种类是新加的那条，见 `Model.adding`。 */
  form: "edit" | "reply" | "rewrite" | MarkKind;
  value: string;
  /** 交上去以后那条回复的号。 */
  id?: string;
  /** 正交着，还没有回音。又写的就是下一条。 */
  sent?: boolean;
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
  /** 要加在哪几处，跟着稿件挪。空的是原来那几处认不准了，等编辑重新选。 */
  places: readonly HalfPlace[];
  /** 正交着，还没有回音。又写的就是下一条。 */
  sent?: boolean;
}

/** 写到一半的批注：各是怎么开头的，本机记得怎么样。 */
export interface HalfWritten {
  written: string[];
  /** 各写了什么，全的。 */
  words: string[];
  kept: Kept;
}

/** 新加的那条在本机没有卡片的号。 */
const NEW = null;
type Where = MarkId | typeof NEW;

/** 插件交给模型的几样稿件里的事。 */
export interface Text {
  /** 稿件摆在页面上。收起来的不读任何东西。 */
  shown(): boolean;
  /** 本次编辑器里的不可变正文。改字或换稿就换一份，与库里版本号无关。 */
  revision(): object;
  /** 视野附近的段，按先后。没摆出来就是空的。 */
  visible(): ParagraphId[];
  selection(): Omit<HalfPlace, "whole">[];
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
/** 前一步过了这么久还没有做完，才说。连着点的在这以内排着等。 */
const BUSY_MS = 300;
/** 说了哪一下没有做，至少摆这么久：前一步紧接着就做完了，话一闪就没，等于没说。 */
const SEEN_MS = 3000;

const FILTER: MarkFilter = { states: ["open"], kinds: [], origins: [] };

/** 还在列出来的时候那一处。 */
const sameSpot = (one: Mark, other: Mark): boolean =>
  one.placed === other.placed &&
  one.position.paragraph === other.position.paragraph &&
  one.position.start === other.position.start &&
  one.position.end === other.position.end;

export class Model {
  readonly state = new Store<State>({
    counts: undefined,
    scope: "follow",
    filter: FILTER,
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
    resuming: undefined,
  });
  text: Text | undefined;
  /** 按卡片记着：卡片滚出视野拆掉了，滚回来写的字还在。 */
  readonly drafts = new Map<MarkId, Draft>();
  /** 正要新加的那一条。开着小表单就有。 */
  readonly adding = new Store<Adding | undefined>(undefined);
  readonly #local = new LocalDrafts();
  /** 本机没有记下来的那几条。 */
  readonly #unstored = new Set<Where>();
  /** 正往本机写、还没有结果的，各是最近的哪一次。 */
  readonly #writing = new Map<Where, symbol>();
  /** 该在本机记着的那几条，各是怎么记的。 */
  readonly #kept = new Map<Where, HalfComment>();
  /** 编辑说了不要、窗口正要关。没关成就 `stay`。 */
  #leaving = false;
  /** 正交着、让出了位置、在本机另记着的那几条。 */
  readonly #asides = new Map<MarkId, string>();
  /** 交了还没轮到，编辑又取消了的。 */
  readonly #withdrawn = new Set<string>();
  /** 服务说这个号早就收下过别的内容的。再交要换一个号，不然怎么交都不收。 */
  readonly #used = new Set<string>();
  /** 换过的号，头一个是什么。 */
  readonly #first = new Map<string, string>();
  #storing: Promise<unknown> = Promise.resolve();
  /** 正摆着的“上一步还没有做完”，和最早什么时候收。 */
  #told: Notice | undefined;
  #toldUntil = 0;
  /** 正在写的那一下：做的是哪几件，见 `#write`；`done` 写完了才有回音。 */
  #doing: { what: ReadonlySet<string>; done: Promise<void> } | undefined;
  /** 刚处置完、列表还没有重读的，手里的那份还摆着它们。 */
  readonly handled = new Set<MarkId>();
  /** 正往视野外的这一条走，它还没读出来。 */
  going: MarkId | undefined;
  #dirty = false;
  #reading = false;
  #retry: ReturnType<typeof setTimeout> | undefined;
  /** 上一次读的是哪几段。 */
  #asked: ReadonlySet<ParagraphId> = new Set();
  /** 手里的 `near` 是哪几段的。 */
  #read: ReadonlySet<ParagraphId> = new Set();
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
    this.#dirty = true;
    this.text = undefined;
  }

  /** 稿件摆出来了、收起来了。收起来就不再看计数，通知来了也不读。 */
  show(shown: boolean): void {
    if (!shown) {
      if (this.#reading) this.#dirty = true;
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
  looked(): ParagraphId[] | undefined {
    if (!this.text?.shown()) return;
    const paragraphs = this.text.visible();
    if (paragraphs.some((one) => !this.#asked.has(one))) this.stale();
    return paragraphs;
  }

  get #answered(): boolean {
    const { counts, countsFailed } = this.state.value;
    return !!counts || countsFailed;
  }

  async #fetch(): Promise<void> {
    if (this.#reading) return;
    this.#reading = true;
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
        // 两次读取共用发起时的正文、视野和右栏范围。回话前可能已经打字又存好了，
        // 甚至恢复过同版本号的备份，不能只看现在有没有欠着的字。
        const text = this.text;
        const revision = text.revision();
        const state = this.state.value;
        const manuscript = this.#manuscript;
        const paragraphs = text.visible();
        this.#asked = new Set(paragraphs);
        const current = () => {
          const now = this.state.value;
          return (
            !this.#dirty &&
            this.text === text &&
            text.shown() &&
            text.revision() === revision &&
            !this.session.unsaved &&
            manuscript === this.#manuscript &&
            state.scope === now.scope &&
            state.filter === now.filter &&
            state.pages === now.pages
          );
        };
        try {
          const near = paragraphs.length
            ? await this.#all({ by: "paragraphs", paragraphs }, current)
            : [];
          if (!current()) {
            this.#dirty = true;
            continue;
          }
          const page = await this.#page(state);
          if (!current()) {
            this.#dirty = true;
            continue;
          }
          this.#read = this.#asked;
          this.handled.clear();
          this.set({ near, ...page, failed: false });
          this.going = undefined;
          this.#sweep();
        } catch {
          // 旧请求的失败不盖住新的范围。当前请求失败则等下一次变动或手动重试。
          if (!current()) this.#dirty = true;
          else this.set({ failed: true });
        }
      }
    } finally {
      this.#reading = false;
    }
  }

  async #ask(which: WhichMarks, after: string | null) {
    const params = { manuscript: this.#manuscript, which, after };
    const read = await this.session.app.client.read({
      name: "marks.page",
      params,
    });
    return { ...read!.value, version: read!.version };
  }

  /** 一种要法的全部标记。 */
  async #all(which: WhichMarks, current?: () => boolean): Promise<Mark[]> {
    const all: Mark[] = [];
    let after: string | null = null;
    do {
      const page = await this.#ask(which, after);
      all.push(...page.items);
      after = page.next;
    } while (after !== null && (!current || current()));
    return all;
  }

  /** 右栏那一页。跟着正文时用不着。 */
  async #page({
    scope,
    filter,
    pages,
  }: State): Promise<Pick<State, "listed" | "next">> {
    if (scope === "follow") return { listed: [], next: null };
    const which: WhichMarks =
      scope === "all" ? { by: "matching", filter } : { by: scope };
    const page = await this.#ask(which, pages.at(-1)!);
    return { listed: page.items, next: page.next };
  }

  /** 卡片里写到了这里；没有 `typed` 是不要了。本机跟着记下、清掉。 */
  keep(mark: Mark, typed?: Pick<Draft, "form" | "value">): void {
    const { id, position, replacement } = mark;
    const old = this.drafts.get(id);
    if (!typed) return this.drop(id);
    this.session.app.edited();
    const { form } = typed;
    const breaks = hasBreaks(mark);
    const draft = { form, value: fitting(form, typed.value, breaks) };
    const start =
      form === "edit" ? fitting(form, replacement ?? "", breaks) : "";
    const goesOn = this.#goesOn(old, draft);
    this.drafts.set(id, {
      ...draft,
      id: (goesOn && old!.id) || randomId<ReplyId>(),
      sent: goesOn && old!.sent,
      paragraph: position.paragraph,
      start,
    });
    const place = { position, text: "", whole: "", cell: false };
    if (!goesOn) this.#setAside(old, [place], id);
    const { value } = draft;
    if (!isWritten({ value, start })) {
      if (goesOn) this.#gaveUp(old);
      return this.#forget([id]);
    }
    this.#store(id, { ...draft, id: this.drafts.get(id)!.id! }, [place]);
  }

  /** 卡片上写了一半的不要了。`stored` 是写的已经存成了，用不着了。 */
  drop(id: MarkId, stored = false): void {
    const old = this.drafts.get(id);
    if (!stored) this.#gaveUp(old);
    if (old?.sent) this.#withdrawn.add(old.id!);
    this.drafts.delete(id);
    this.#forget([id]);
    this.set({});
  }

  /** 写着字的不要了，关窗口的问话不能把它说成存好的。交出去了的另记着一份，还算在手里。 */
  #gaveUp(old: { value: string; start?: string } | undefined): void {
    if (old && isWritten(old)) this.session.app.gaveUp();
  }

  /** 新加的那条写到了这里；空着是不要了，`stored` 是存成了。 */
  write(
    adding: Pick<Adding, "kind" | "value"> | undefined,
    stored = false,
  ): void {
    const old = this.adding.value;
    if (!adding) {
      if (!stored) this.#gaveUp(old);
      if (old?.sent) this.#withdrawn.add(old.id);
      this.adding.set(undefined);
      return this.#forget([NEW]);
    }
    this.session.app.edited();
    const { kind } = adding;
    const value = fitting(kind, adding.value, false);
    const goesOn = this.#goesOn(old && { ...old, form: old.kind }, {
      form: kind,
      value,
    });
    const places = goesOn ? old!.places : this.#chosenOver(old?.places ?? []);
    const id = goesOn ? old!.id : randomId<MarkId>();
    this.adding.set({ id, kind, value, places, sent: goesOn && old!.sent });
    if (old && !goesOn) {
      this.#setAside({ ...old, form: old.kind }, old.places, NEW);
    }
    if (!value.trim()) {
      if (goesOn) this.#gaveUp(old);
      return this.#forget([NEW]);
    }
    this.#store(NEW, { id, form: kind, value }, places);
  }

  /** 接着写的还是不是原来那一条。交出去了又改了字的，是下一条，另有一个号。 */
  #goesOn(
    old: Pick<Draft, "form" | "value" | "sent"> | undefined,
    { form, value }: Pick<Draft, "form" | "value">,
  ): boolean {
    return !!old && !(old.sent && (old.value !== value || old.form !== form));
  }

  /** 正交着的那一条在本机让出了位置，另记一份：没有回音窗口就没了，写的字还找得回来。 */
  #setAside(
    old: Pick<Draft, "id" | "form" | "value" | "sent"> | undefined,
    places: readonly HalfPlace[],
    on: Where,
  ): void {
    if (!old?.sent) return;
    const id = old.id as MarkId;
    this.#asides.set(id, old.value);
    this.#store(id, { ...old, id, on }, places);
  }

  /** 稿件里现在选中的，连所在那几段的全文。 */
  picked(): readonly HalfPlace[] {
    const { editor } = this.session;
    return (this.text?.selection() ?? []).map((one) => ({
      ...one,
      whole: editor?.textOf(one.position.paragraph) ?? "",
    }));
  }

  /** 编辑又选了一回，要加在哪里。只是在别处点了一下的，原来选着字的那几处还算数。 */
  #chosenOver(places: readonly HalfPlace[]): readonly HalfPlace[] {
    const picked = this.picked();
    return picked.some(hasText) || !places.some(hasText) ? picked : places;
  }

  /** 这几处现在在哪里。认不准了就没有。 */
  placesNow(places: readonly HalfPlace[]): readonly HalfPlace[] | undefined {
    const { editor } = this.session;
    return placesNow(places, (paragraph) => editor?.textOf(paragraph));
  }

  /** 稿件或者选区变过了，新加的那条要加在哪里跟着变。正交着的已经定了，不变。 */
  moved(how: Moved): void {
    const { value: adding } = this.adding;
    if (!adding || adding.sent) return;
    const { places: old } = adding;
    // 打字时光标跟着走，本来就加在光标处的也跟着走。
    const caret = old.length > 0 && !old.some(hasText);
    const follows = how === "chosen" || (how === "typed" && caret);
    const places = follows
      ? this.#chosenOver(old)
      : (this.placesNow(old) ?? []);
    if (follows && places !== old && adding.value.trim()) {
      const { id, kind, value } = adding;
      const one = this.#note(NEW, { id, form: kind, value }, places);
      // 窗口正要关，编辑没有再写，刚清掉的不能又添回去；不关了自会补上。
      if (!this.#leaving) this.#put(one);
    }
    const same = places.length === old.length;
    if (same && places.every((one, nth) => one === old[nth])) return;
    this.adding.set({ ...adding, places });
  }

  /** 卡片里写的交上去了。返回交的是哪一份，有了回音再叫 `heard`；正交着的不再交一遍，没有。 */
  hand(mark: MarkId): Draft | undefined {
    const draft = this.drafts.get(mark);
    if (!draft || draft.sent) return undefined;
    this.drafts.set(mark, { ...draft, sent: true });
    return draft;
  }

  /** 交上去的有了回音。做成了，而且框里还是交的那些字，才清。 */
  heard(mark: MarkId, handed: Draft, done: boolean): void {
    const now = this.drafts.get(mark);
    const same = now?.value === handed.value && now.form === handed.form;
    if (now && done && same) {
      this.drafts.delete(mark);
      this.#forget([mark]);
    } else if (now && now.id === handed.id) {
      const id = this.#unusedOr(now.id!);
      this.drafts.set(mark, { ...now, id, sent: false });
      const kept = this.#kept.get(mark);
      if (kept && id !== now.id) this.#store(mark, { ...now, id }, kept.places);
    }
    if (handed.id !== now?.id) this.#settleAside(handed, done);
    this.set({});
  }

  /** 见 `hand` 和 `heard`：新加的那条。 */
  handNew(): Adding | undefined {
    const { value: adding } = this.adding;
    if (!adding || adding.sent) return undefined;
    this.adding.set({ ...adding, sent: true });
    return adding;
  }

  heardNew(handed: Adding, done: boolean): void {
    const now = this.adding.value;
    const same = now?.value === handed.value && now.kind === handed.kind;
    if (now && done && same) this.write(undefined, true);
    else if (now && now.id === handed.id) {
      const id = this.#unusedOr(now.id);
      this.adding.set({ ...now, id, sent: false });
      if (id !== now.id && isWritten(now)) {
        this.#store(NEW, { id, form: now.kind, value: now.value }, now.places);
      }
      // 等的时候稿件动过的，补上。
      this.moved(undefined);
    }
    if (handed.id !== now?.id) {
      const { id, kind: form, value, places } = handed;
      const paragraph = places[0]?.position.paragraph;
      const aside = { id, form, value };
      this.#settleAside(paragraph ? { ...aside, paragraph } : aside, done);
    }
  }

  /** 还是这个号；早就收下过别的内容的，换一个。 */
  #unusedOr<Id extends string>(id: Id): Id {
    if (!this.#used.delete(id)) return id;
    const fresh = randomId<Id>();
    this.#first.set(fresh, this.#first.get(id) ?? id);
    return fresh;
  }

  /** 让出了位置的那一条有了回音：做成了就清掉，没做成的摆出来，写的字不丢。 */
  #settleAside(handed: Draft, done: boolean): void {
    const id = handed.id as MarkId;
    if (this.#withdrawn.delete(handed.id!)) return;
    this.#asides.delete(id);
    const texts = [this.adding.value, ...this.drafts.values()];
    const again = texts.some((one) => one?.value.includes(handed.value));
    if (done || again) return this.#forget([id]);
    this.drafts.set(id, handed);
    this.set({});
  }

  /** 写了字、卡片却已经不在了的：别处办掉了、删掉了。 */
  get strays(): readonly (Draft & { mark: MarkId })[] {
    return [...this.drafts]
      .filter(([id, draft]) => isWritten(draft) && this.#isStray(id, draft))
      .map(([mark, draft]) => ({ ...draft, mark }));
  }

  #isStray(id: MarkId, { id: own, paragraph }: Draft): boolean {
    // 让出了位置又没做成的，本来就没有卡片。
    if (own === id) return true;
    if (this.#read.size === 0) return false;
    const { near, listed } = this.state.value;
    if (this.cards().some((one) => one.id === id)) return false;
    const mark = [...near, ...listed].find((one) => one.id === id);
    if (mark) return mark.state !== "open";
    // 滚远了的手里没有，不算不在。
    return (
      !paragraph ||
      this.#read.has(paragraph) ||
      this.session.editor?.textOf(paragraph) === undefined
    );
  }

  /** 卡片不在了、又没有写字的，不留着：那本书会一直放不掉。 */
  #sweep(): void {
    for (const [id, draft] of this.drafts) {
      if (!isWritten(draft) && this.#isStray(id, draft)) this.drafts.delete(id);
    }
  }

  /** 上次写到一半的，从本机找回来。这边已经在写的不动。读不出来就抛错。 */
  async findHalfWritten(): Promise<void> {
    const all = await this.#local.halfComments(this.session.book.value.id);
    for (const one of all) {
      const { mark, form, places } = one;
      // 记下以前就理过了，还有换行的是本来就许有的。
      const value = fitting(form, one.value, true);
      if (!this.#kept.has(mark)) this.#kept.set(mark, one);
      // 让出了位置的那一条，字都已经在接着写的那一条里了。
      const again =
        mark === one.id &&
        all.some((other) => other !== one && other.value.includes(value));
      if (again) {
        this.#forget([mark]);
        continue;
      }
      if (mark === NEW ? this.adding.value : this.drafts.has(mark)) continue;
      if (await this.#received(one)) {
        this.#forget([mark]);
      } else if (mark === NEW) {
        const [id, kind] = [one.id as MarkId, form as MarkKind];
        this.adding.set({ id, kind, value, places });
      } else {
        const paragraph = places[0]?.position.paragraph;
        const draft = { id: one.id, form: form as Draft["form"], value };
        this.drafts.set(mark, paragraph ? { ...draft, paragraph } : draft);
      }
    }
    if (all.length > 0) this.set({});
  }

  /** 上次交上去、没等到回音就没了的，服务是不是已经收下。问不出来就当没有，留着给编辑看。 */
  async #received(one: HalfComment): Promise<boolean> {
    const { id, form, places, on = one.mark } = one;
    try {
      if (on === NEW) {
        const paragraphs = places.map(({ position }) => position.paragraph);
        const marks = await this.#all({ by: "paragraphs", paragraphs });
        return marks.some((one) => one.id === id);
      }
      let after: string | null = null;
      while (form === "reply") {
        const params = { manuscript: this.#manuscript, mark: on, after };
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
    const written = all.filter(isWritten).map(({ value }) => value);
    // 正交着、又接着写了别的，那一条也还没做成。
    for (const one of this.#asides.values()) {
      if (!written.some((other) => other.includes(one))) written.push(one);
    }
    return { written: written.map(beginning), words: written, kept: this.kept };
  }

  /** 写到一半的，本机记得怎么样。 */
  get kept(): Kept {
    if (this.#unstored.size > 0) return "lost";
    return this.#writing.size > 0 ? "storing" : "stored";
  }

  /** 正往本机记的都有了结果。 */
  async settle(): Promise<void> {
    await this.#storing;
  }

  /** 都不要了、窗口正要关。本机真清掉了才返回 `true`，没有就可以再叫一次。手里的还留着。 */
  leave(): Promise<boolean> {
    this.#leaving = true;
    const { id } = this.session.book.value;
    const gone = [NEW, ...this.drafts.keys(), ...this.#kept.keys()];
    return this.#local.dropHalf(id, gone);
  }

  /** 窗口不关了：本机可能已经清掉几条，重新记一遍。 */
  stay(): void {
    if (!this.#leaving) return;
    this.#leaving = false;
    for (const one of this.#kept.values()) this.#put(one);
  }

  /** 回到写到一半的那一条：把它摆到眼前，光标放进去。 */
  resumeWriting(): void {
    // 卡片可能还没读出来。先离开稿件，免得接着打的字进了稿件。
    (document.activeElement as HTMLElement | null)?.blur();
    if (this.adding.value && isWritten(this.adding.value)) {
      return this.set({ resuming: NEW });
    }
    const [id, draft] =
      [...this.drafts].find(([, one]) => isWritten(one)) ?? [];
    if (!id) return;
    this.set({ resuming: id });
    if (this.#isStray(id, draft!)) return;
    const { near, listed } = this.state.value;
    // 正筛着别的，它就摆不出来。
    if (!this.cards().some((one) => one.id === id)) {
      this.filterBy(FILTER);
      this.look("follow");
    }
    const mark = [...near, ...listed].find((one) => one.id === id);
    const paragraph = mark?.position.paragraph ?? draft!.paragraph;
    if (paragraph) this.text?.show(paragraph);
    this.select(id);
  }

  #store(
    mark: Where,
    draft: Pick<HalfComment, "id" | "form" | "value" | "on">,
    places: readonly HalfPlace[],
  ): void {
    this.#put(this.#note(mark, draft, places));
    this.session.typed();
  }

  #note(
    mark: Where,
    draft: Pick<HalfComment, "id" | "form" | "value" | "on">,
    places: readonly HalfPlace[],
  ): HalfComment {
    const { id: book } = this.session.book.value;
    const one = {
      book,
      mark,
      id: draft.id,
      form: draft.form,
      value: draft.value,
      ...(draft.on !== undefined && { on: draft.on }),
      places,
    };
    this.#kept.set(mark, one);
    return one;
  }

  #put(one: HalfComment): void {
    const { mark } = one;
    // 同一条再记一次也要是新的一份：排在清掉前面的旧的那次不能顶掉它。
    const kept = this.#local.keepHalf({ ...one }, () => {
      this.#unstored.delete(mark);
      this.session.tellKept();
    });
    const mine = Symbol();
    this.#writing.set(mark, mine);
    this.#storing = kept.then((stored) => {
      // 又写了一遍的，成没成看后面那一次；已经清掉了的，再记上就没有哪次写能去掉它。
      if (this.#writing.get(mark) !== mine) return;
      this.#writing.delete(mark);
      if (stored) this.#unstored.delete(mark);
      else this.#unstored.add(mark);
      this.session.tellKept();
    });
    this.session.tellKept();
  }

  #forget(marks: readonly Where[]): void {
    for (const mark of marks) {
      this.#unstored.delete(mark);
      this.#writing.delete(mark);
      this.#kept.delete(mark);
    }
    this.#storing = this.#local.dropHalf(this.session.book.value.id, marks);
    this.session.tellKept();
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

  /** 列表这一页也交给编辑器跟着改字挪位置，滚到那几段才画。 */
  forText(): readonly Mark[] {
    const { near, listed } = this.state.value;
    if (!listed.length) return near;
    const known = new Set(near.map((one) => one.id));
    return [...near, ...listed.filter((one) => !known.has(one.id))];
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

  /**
   * 整部稿件里符合这个要法的，批量处理前列出来用。各页取自同一时刻：翻页中间标记变过，会重也会漏，从头再读。
   * 读不出来的不在里面，编号告诉 `lost`。`wanted` 说不要了（页面切走、换了一轮）就不再往下问，返回空的。
   */
  async everyMatching(
    filter: MarkFilter,
    {
      lost,
      wanted = () => true,
    }: {
      lost?: (ids: readonly string[]) => void;
      wanted?: () => boolean;
    } = {},
  ): Promise<Mark[] | undefined> {
    const which = { by: "matching", filter } as const;
    while (wanted()) {
      let page = await this.#ask(which, null);
      const { version } = page;
      const all = [...page.items];
      const unreadable = [...page.unreadable];
      while (page.next !== null && page.version === version) {
        if (!wanted()) return undefined;
        page = await this.#ask(which, page.next);
        all.push(...page.items);
        unreadable.push(...page.unreadable);
      }
      if (page.version !== version) continue;
      lost?.(unreadable);
      return all;
    }
    return undefined;
  }

  /** 从一份清单里找，找够 `count` 条就停。没复审的不在按段、按条件的读法里，只在它们自己那份里。 */
  async #find(
    which: WhichMarks,
    wanted: (one: Mark) => boolean,
    count: number,
  ): Promise<Mark[]> {
    const found: Mark[] = [];
    let after: string | null = null;
    do {
      const page = await this.#ask(which, after);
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
      const members = all!.filter(of);
      if (members.length < size) {
        const rest = size - members.length;
        members.push(...(await this.#find({ by: "unreviewed" }, of, rest)));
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
   * 处置和改动，一次写。`seen` 是编辑看着点的那几条：轮到它时再读一次，和看到的不一样了就不做。
   * `places` 是点下去时选中的，轮到它时还认得准才做，`changes` 拿到的是那时的位置。`id` 是写好的字
   * 的号，等的时候取消了就不做。`verb` 是对 `seen` 做什么：手抖点的第二下照它认出来。`sent` 拿到这一步
   * 的号，以后单退这一步要用；做成以前可能重交，以最后一次给的为准。`listed` 是先列出来、照着清单做的：
   * 位置也要和列的时候一样，换了地方就不是编辑看过的那一处。做成了返回 `true`。
   */
  async change(
    changes: (places: readonly HalfPlace[]) => MarkChange[],
    seen: readonly Mark[],
    {
      places = [],
      id,
      verb = "",
      listed = false,
      sent,
    }: {
      places?: readonly HalfPlace[];
      id?: string;
      verb?: string;
      listed?: boolean;
      sent?: (intent: string) => void;
    } = {},
  ): Promise<boolean> {
    const what = verb ? seen.map((one) => `${verb} ${one.id}`) : [];
    return this.#write(
      async (base, text) => {
        if (await this.#rewritten(seen, listed)) {
          this.session.say("这一条刚才在别处改过了，看一下现在的样子再决定。");
          return undefined;
        }
        const now = places.length > 0 ? this.#placesToWrite(places) : places;
        if (!now) return undefined;
        const intent = randomId<never>();
        const params = {
          manuscript: this.#manuscript,
          base,
          text,
          intent,
          changes: changes(now),
        };
        sent?.(intent);
        return { name: "marks.change", params };
      },
      {
        id,
        what,
        step: this.session.begin(
          verb === "accepted" ? "接受建议" : id ? "记下批注" : "处理批注",
          { rewrites: verb === "accepted", of: this.#sameThing(id, what) },
        ),
      },
    );
  }

  /**
   * 加几条，跨段的连成一组。`places` 是点下去时选中的那几处，等的时候编辑又选了别处也不跟着走；
   * `marks` 拿到的是轮到它时各在哪里。
   */
  async add(
    places: readonly HalfPlace[],
    marks: (places: readonly HalfPlace[]) => NewMark[],
    id?: string,
  ): Promise<boolean> {
    // 写了字的有自己的号，交过的不会再交一遍；高亮没有写字，看是不是同一处。
    const what = id
      ? []
      : places.map(({ position: { paragraph, start, end } }) =>
          ["add", paragraph, start, end].join(" "),
        );
    return this.#write(
      async (_, text) => {
        const now = this.#placesToWrite(places);
        if (!now) return undefined;
        const made = marks(now);
        const params = {
          manuscript: this.#manuscript,
          text,
          intent: randomId<never>(),
          bundle: made.length > 1 ? randomId<never>() : null,
          marks: made,
        };
        return { name: "marks.add", params };
      },
      {
        id,
        what,
        step: this.session.begin(id ? "记下批注" : "加标记", {
          of: this.#sameThing(id, what),
        }),
      },
    );
  }

  /** 做的是哪一件事，见 `Step.of`：写了字的认那一条，换过号也还是它；没写字的看做了什么。 */
  #sameThing(id: string | undefined, what: readonly string[]): string {
    return id ? (this.#first.get(id) ?? id) : what.join("\n");
  }

  /** 这几处在要写的那一版稿件里的位置。后来又打的字还没交，不能算进去。 */
  #placesToWrite(
    places: readonly HalfPlace[],
  ): readonly HalfPlace[] | undefined {
    const { session } = this;
    const now = placesNow(places, (one) => session.textAtVersion(one));
    if (!now) session.say(`${CHANGED}写了字的，字还在。`);
    return now;
  }

  /** 这几条，服务里的改法、原文和处置还是不是编辑看到的那样。`listed` 连位置也比，见 `change`。 */
  async #rewritten(seen: readonly Mark[], listed: boolean): Promise<boolean> {
    if (seen.length === 0) return false;
    // 刚拆过、并过段的，标记可能换到了旁边的段上，眼前的几段也一起问。
    const around = this.text?.visible() ?? [];
    const at = seen.map((one) => one.position.paragraph);
    const paragraphs = [...new Set([...at, ...around])];
    const now = await this.#all({ by: "paragraphs", paragraphs });
    const byId = new Map(now.map((one) => [one.id, one]));
    const missing = () => seen.filter((one) => !byId.has(one.id));
    const find = async (which: WhichMarks, lost: readonly Mark[]) => {
      if (lost.length === 0) return;
      const ids = new Set(lost.map((one) => one.id));
      const wanted = (one: Mark) => ids.has(one.id);
      for (const one of await this.#find(which, wanted, ids.size)) {
        byId.set(one.id, one);
      }
    };
    // 办完的，段整个删掉以后按段就问不到了，要按条件找。处置变了的找不到，正好算改过了。
    const done = missing().filter((one) => one.state !== "open");
    const states = [...new Set(done.map((one) => one.state))];
    const kinds = [...new Set(done.map((one) => one.kind))];
    await find(
      { by: "matching", filter: { states, kinds, origins: [] } },
      done,
    );
    await find({ by: "unreviewed" }, missing());
    return seen.some((one) => {
      const found = byId.get(one.id);
      return (
        !found ||
        found.kind !== one.kind ||
        found.quote !== one.quote ||
        found.replacement !== one.replacement ||
        found.state !== one.state ||
        (listed && !sameSpot(found, one))
      );
    });
  }

  /** 同一下又点了一回，头一下还在做。马上就好的不提：多半是手抖点了两下。 */
  tellBusy(text: string): void {
    setTimeout(() => this.state.value.busy && this.#tell(text, 0), BUSY_MS);
  }

  /**
   * 断开那条提示会盖住书自己的，所以放在它上面；至少摆 `least` 毫秒，等着的做完了就收掉。
   * 正摆着别的，不顶掉它，返回 `false`。
   */
  #tell(text: string, least: number): boolean {
    const { notice } = this.session.app;
    if (notice.value && notice.value !== this.#told) return false;
    this.#told = {
      text,
      buttons: [["知道了", () => notice.set(undefined)]],
    };
    this.#toldUntil = performance.now() + least;
    notice.set(this.#told);
    return true;
  }

  /** 等着的做完了，那句话收掉。 */
  #untell(): void {
    const told = this.#told;
    if (!told) return;
    const { notice } = this.session.app;
    const close = () => notice.value === told && notice.set(undefined);
    const left = this.#toldUntil - performance.now();
    if (left > 0) setTimeout(close, left);
    else close();
  }

  /**
   * 一次只写一下。前一下还在写，后点的排着，照点的先后接着做；等久了就说清楚没有做，不悄悄丢掉。
   * `what` 是这一下做的哪几件：和正在写的一样，就是手抖点了两下，不再做一遍。
   * `step` 见 `Session.begin`，从点下去起就算，等前一下、等字存好的时候也在。
   */
  async #write(
    make: (base: never, text: never) => Promise<WriteOp | undefined>,
    {
      id = "",
      what,
      step,
    }: { id: string | undefined; what: readonly string[]; step: Step },
  ): Promise<boolean> {
    const done = await this.#writeNow(make, id, what, step);
    // 手抖点了两下的，头一下还在做，不算没做成。
    const again =
      what.length > 0 && what.every((one) => this.#doing?.what.has(one));
    this.session.end(step, { refused: !done && !again });
    return done;
  }

  async #writeNow(
    make: (base: never, text: never) => Promise<WriteOp | undefined>,
    id: string,
    what: readonly string[],
    step: Step,
  ): Promise<boolean> {
    if (this.#doing) {
      let late = false;
      const long = new Promise<void>((done) => {
        setTimeout(() => done(void (late = true)), BUSY_MS);
      });
      while (this.#doing) {
        const { what: now, done } = this.#doing;
        if (what.length > 0 && what.every((one) => now.has(one))) {
          this.tellBusy(AGAIN);
          return false;
        }
        if (late) {
          if (!this.#tell(BUSY, SEEN_MS)) this.session.say(BUSY);
          return false;
        }
        await Promise.race([done, long]);
      }
    }
    let finish = () => {};
    const done = new Promise<void>((resolve) => (finish = resolve));
    this.#doing = { what: new Set(what), done };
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
      const receipt = await session.perform(
        async () => {
          const read = await session.app.client.read({
            name: "marks.counts",
            params: { manuscript: this.#manuscript },
          });
          const text = session.version;
          if (!read || text === undefined) return undefined;
          if (this.#withdrawn.has(id)) return undefined;
          return make(read.version as never, text as never);
        },
        { step },
      );
      return !!receipt;
    } catch (caught) {
      const { code } = toFailure(caught).error;
      if (code === "WRITE_ID_REUSED") this.#used.add(id);
      session.fail(caught);
      return false;
    } finally {
      this.#doing = undefined;
      finish();
      this.set({ busy: false });
      this.#untell();
      this.stale();
    }
  }
}

/**
 * 跨几段的一条批注，后面几部分的号。从头一部分的号数出来，不各自随机：没等到回音、重开以后再交一遍，
 * 每一部分都还是原来的号，服务才认得出是收下过的那一条。
 */
export function partOf(first: MarkId, nth: number): MarkId {
  const last = (parseInt(first.slice(-8), 16) + nth) >>> 0;
  return `${first.slice(0, -8)}${last.toString(16).padStart(8, "0")}` as MarkId;
}

/** 要加在哪里、改指哪里，认不准了。 */
export const CHANGED =
  "原来选的那一处，文字变过了，这一步没有做。请在稿件里重新选一下。";

/** 前一步还没有做完，又点了别的。 */
const BUSY =
  "上一步还没有做完，刚点的这一下没有做。等它做完，还要做就再点一次，写好的字都在。";

/** 又点了一下，头一下还没有做完。 */
export const AGAIN = "刚才那一下还没有做完，做完了会自己收起来，不用再点。";

/** 换行，和编辑看不见的行分隔符、段分隔符。 */
const LINE_BREAKS = /\r\n|[\n\r\u2028\u2029]/g;

/** 原文或改法里本来就有软回车的：改的时候留着，也能再添。 */
export const hasBreaks = ({ quote, replacement }: Mark): boolean =>
  `${quote}${replacement ?? ""}`.search(LINE_BREAKS) >= 0;

/**
 * 框里的字交上去以前理一遍，编辑在框里看得见。改法要落进一段里，换行换成空格；`breaks` 是这一条本来就
 * 有软回车，照样留成软回车。批注和回复里的换行不动。落单的半个字符存不进去，和稿件里粘贴时一样先换掉。
 */
function fitting(form: string, value: string, breaks: boolean): string {
  const whole = value.replace(/\p{Surrogate}/gu, "\ufffd");
  return form === "edit" || form === "rewrite" || form === "suggestion"
    ? whole.replace(LINE_BREAKS, breaks ? "\n" : " ")
    : whole;
}

/** 真写了字，不只是开着。 */
const isWritten = ({ value, start }: { value: string; start?: string }) =>
  !!value.trim() && value !== start;

const models = new WeakMap<Session, Model>();

export function modelOf(session: Session): Model {
  const known = models.get(session);
  if (known) return known;
  const model = new Model(session);
  models.set(session, model);
  return model;
}
