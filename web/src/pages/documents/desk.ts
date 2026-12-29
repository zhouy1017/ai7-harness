// 一本书的文档页手里的东西，放在页面之外：开着哪一篇、没发出去的话、和 AI 说过的、手改的字。
// 切页、换书、这一页被放掉再装，都还在。

import type { BookId } from "../../generated/BookId";
import type { Channel } from "../../generated/Channel";
import type { DocumentId } from "../../generated/DocumentId";
import type { DocumentKind } from "../../generated/DocumentKind";
import type { TaskId } from "../../generated/TaskId";
import type { App } from "../../shell/app";
import { Held } from "../../shell/held";
import { Store } from "../../shell/store";
import { libraryOf } from "../tasks/swaps";
import { HandEdits } from "./edits";
import type { Doubt } from "./intent";

/** 要新写的一篇：写哪一种、给谁看、发到哪。 */
export interface Wanted {
  what: DocumentKind;
  audience: string | null;
  channel: Channel;
}

/** “新建”里填的。`asked` 是编辑提的要求。 */
export interface Written {
  wanted: Wanted;
  asked: string;
}

const FIRST: Written = {
  wanted: { what: "press", audience: null, channel: "external" },
  asked: "",
};

/** “新建”那个框里正填着的。`again` 是上回没有开始写的，又摆出来的。 */
export interface Filling extends Written {
  again: boolean;
}

/** 和刚打开时一样，什么也没有填。 */
const isBlank = ({ wanted, asked }: Written): boolean =>
  !asked.trim() &&
  !wanted.audience?.trim() &&
  wanted.what === FIRST.wanted.what &&
  wanted.channel === FIRST.wanted.channel;

/** 叫 AI 写、改，没有等到回话的：有没有开始还说不准，查清以前一直写着。 */
export interface Pending {
  task: TaskId;
  /** 叫它做的是什么，编辑提的要求也在里面。 */
  words: string;
  /** 交出去时是第几个书库。 */
  library: number;
  /** 另写一篇的，写的是哪一种。 */
  writes?: DocumentKind;
  /** 查一下。只看，不会再开始一次。 */
  check: () => Promise<void>;
}

/** 追问里能点的一样。按钮上的字由画的时候照清单现写，写着的是哪一版，做的就是哪一版。 */
export type Choice =
  | { do: "revise"; document: DocumentId }
  /** 把框换成“另写一篇”。 */
  | { do: "write" }
  /** 只是打开旧版看。 */
  | { do: "open"; document: DocumentId; version: number };

/** 报告里填了、还没有定下的分。`name` 是那一项的名字：换了一版没有这一项了，也说得出是哪一项。 */
export type TypedScores = Readonly<
  Record<string, { name: string; text: string }>
>;

export interface Place {
  book: BookId;
  document: DocumentId;
  rail?: "ai" | "versions";
}

export interface Message {
  from: "me" | "ai";
  text: string;
  /** 追问：为什么问，编辑原来说的话，能点的几样。 */
  ask?: { about: Doubt["about"]; text: string; choices: Choice[] };
  /** 这句话开了哪个任务。 */
  task?: TaskId;
  /** 要配模型的，给一个去设置的按钮。 */
  settings?: boolean;
}

export class Desk {
  readonly edits: HandEdits;
  /** 变了就加一。 */
  readonly tick = new Store(0);
  /** 没发出去的话，各篇各记。 */
  readonly #typed = new Map<DocumentId, Held<string>>();
  readonly #pending = new Map<BookId, Held<readonly Pending[]>>();
  /** 正填着的版本名字。 */
  readonly #names = new Map<DocumentId, Held<string>>();
  /** 报告里填了、还没有定下的分，照项目的代号。 */
  readonly #scores = new Map<DocumentId, Held<TypedScores>>();
  readonly #creating = new Map<BookId, Held<Filling>>();
  /** 框里要做的是另写一篇。没有的就是改开着的这一篇。 */
  readonly #drafts = new Map<DocumentId, Held<Wanted>>();
  /** “新建”里填好了、没有开始写的，各书各记。不放进哪一篇的框里：那里可能有别的话，也可能没有框。 */
  readonly #unstarted = new Map<BookId, Held<readonly Written[]>>();
  readonly #messages = new Map<DocumentId, Message[]>();
  /** 正在发的那几篇。连点、连着说两句，第二下不收。 */
  readonly #busy = new Set<DocumentId>();
  readonly #current = new Map<BookId, DocumentId>();
  /** 要看的那一篇不在了，顶上来摆着的那一篇。 */
  readonly #stead = new Map<BookId, DocumentId>();
  /** 点过了的追问。 */
  readonly #answered = new WeakSet<Message>();
  /** 外壳要编辑回来接着填的那一处：哪一篇，右边开哪一栏。这一页摆好了就清掉。 */
  readonly place = new Store<Place | undefined>(undefined);

  constructor(private readonly app: App) {
    this.edits = new HandEdits(app);
  }

  /** 这本书开着哪一篇。每本书各记各的。 */
  current(book: BookId): DocumentId | undefined {
    let one = this.#current.get(book);
    if (!one) {
      one = (localStorage.getItem(`ai7-documents ${book}`) ?? undefined) as
        DocumentId | undefined;
      if (one) this.#current.set(book, one);
    }
    return one;
  }

  stead(book: BookId): DocumentId | undefined {
    return this.#stead.get(book);
  }

  /**
   * 顶上来的那一篇也要认住，清单头上再多出别的不能换走。
   * 要看的那一篇的号照旧记着：清单是旧的话，它到了还开它。
   */
  standIn(book: BookId, document: DocumentId): void {
    this.#stead.set(book, document);
    this.#changed();
  }

  select(book: BookId, document: DocumentId): void {
    this.#stead.delete(book);
    this.#current.set(book, document);
    try {
      localStorage.setItem(`ai7-documents ${book}`, document);
    } catch {
      // 记不下就下回从头一篇看起。
    }
    this.#changed();
  }

  typed(document: DocumentId): string {
    return this.#typed.get(document)?.value ?? "";
  }

  type(book: BookId, document: DocumentId, text: string): void {
    this.#box(book, document).set(text || undefined);
    this.#changed();
  }

  #at(place: Place) {
    const { book, document } = place;
    return {
      route: { page: "documents", book, document } as const,
      open: () => this.place.set(place),
    };
  }

  #box(book: BookId, document: DocumentId): Held<string> {
    let box = this.#typed.get(document);
    if (!box) {
      box = new Held<string>(
        this.app,
        this.#at({ book, document, rail: "ai" }),
        (text) =>
          text.trim() ? ["写给 AI、没有发出去的那句话", text] : undefined,
      );
      this.#typed.set(document, box);
    }
    return box;
  }

  draft(document: DocumentId): Wanted | undefined {
    return this.#drafts.get(document)?.value;
  }

  /** 框旁边改成写这样一篇；空着是改回开着的这一篇。 */
  aim(book: BookId, document: DocumentId, draft?: Wanted): void {
    let one = this.#drafts.get(document);
    if (!one) {
      one = new Held<Wanted>(
        this.app,
        this.#at({ book, document, rail: "ai" }),
        (wanted) =>
          wanted.audience?.trim()
            ? ["“另写一篇”里填的给谁看", wanted]
            : undefined,
      );
      this.#drafts.set(document, one);
    }
    one.set(draft);
    this.#changed();
  }

  /** 照选的那样去写了，不是不要了。 */
  aimed(document: DocumentId): void {
    this.#drafts.get(document)?.stored();
    this.#changed();
  }

  /** 没开始成的放回框里，不用重打、重选。编辑已经又写了别的，就不去动它。 */
  back(book: BookId, document: DocumentId, text: string, draft?: Wanted): void {
    if (this.typed(document) || this.draft(document)) return;
    this.#box(book, document).set(text || undefined);
    this.aim(book, document, draft);
  }

  /** “新建”那个框里正填着的。空着是没有开着。 */
  creating(book: BookId): Held<Filling> {
    let one = this.#creating.get(book);
    if (!one) {
      const route = { page: "documents", book } as const;
      one = new Held<Filling>(this.app, { route }, (filling) =>
        isBlank(filling) ? undefined : ["“新建”文档的框里填的", filling],
      );
      this.#creating.set(book, one);
    }
    return one;
  }

  /** 打开“新建”。上回没有开始写的，拿头一份出来接着填。 */
  openNew(book: BookId): void {
    if (this.creating(book).value) return;
    const [first, ...rest] = this.unstarted(book);
    this.creating(book).set({ ...(first ?? FIRST), again: !!first });
    // 挪到框里去了，不是不要了。
    if (rest.length > 0) this.#unstartedOf(book).set(rest);
    else this.#unstartedOf(book).stored();
    this.#changed();
  }

  /** 编辑收起了“新建”，或者拿去开始写了。`sent` 是拿去写了，不是不要了。 */
  closeNew(book: BookId, sent = false): void {
    if (sent) this.creating(book).stored();
    else this.creating(book).set(undefined);
    this.#changed();
  }

  /** 离开了这一页，框跟着收：填过的留着，空的不必留。 */
  leaveNew(book: BookId): void {
    const { value } = this.creating(book);
    if (!value) return;
    const { wanted, asked } = value;
    if (!isBlank(value)) this.leave(book, { wanted, asked });
    this.closeNew(book, true);
  }

  #unstartedOf(book: BookId): Held<readonly Written[]> {
    let one = this.#unstarted.get(book);
    if (!one) {
      const route = { page: "documents", book } as const;
      one = new Held<readonly Written[]>(this.app, { route }, (all) => [
        "“新建”文档里填好、没有开始写的",
        all,
      ]);
      this.#unstarted.set(book, one);
    }
    return one;
  }

  unstarted(book: BookId): readonly Written[] {
    return this.#unstartedOf(book).value ?? [];
  }

  /** “新建”没有开始成，或者填到一半离开了这一页：照填的留着。 */
  leave(book: BookId, written: Written): void {
    this.#unstartedOf(book).set([...this.unstarted(book), written]);
    this.#changed();
  }

  /** 只清掉真正发出去的字：框里后来又打了别的，留着。 */
  sent(document: DocumentId, text: string): void {
    if (this.typed(document).trim() !== text) return;
    this.#typed.get(document)?.stored();
    this.#changed();
  }

  #waiting(book: BookId): Held<readonly Pending[]> {
    let one = this.#pending.get(book);
    if (!one) {
      const route = { page: "documents", book } as const;
      one = new Held<readonly Pending[]>(this.app, { route }, (all) => [
        "叫 AI 写、还没查清开始了没有的那句话",
        all.map(({ task }) => task),
      ]);
      this.#pending.set(book, one);
    }
    return one;
  }

  pending(book: BookId): readonly Pending[] {
    return this.#waiting(book).value ?? [];
  }

  /**
   * 叫写过这一种、有没有开始还没查清：这时再叫写一篇，可能写两遍、花两份钱。换过书库的查不清了，不拦着。
   */
  unsure(book: BookId, what: DocumentKind): boolean {
    const library = libraryOf(this.app);
    return this.pending(book).some(
      (one) => one.writes === what && one.library === library,
    );
  }

  waitFor(book: BookId, one: Pending): void {
    this.#waiting(book).set([...this.pending(book), one]);
    this.#changed();
  }

  /** 查清了：开始了，或者没有开始、话还给编辑了。 */
  settled(book: BookId, task: TaskId): void {
    const rest = this.pending(book).filter((one) => one.task !== task);
    if (rest.length > 0) this.#waiting(book).set(rest);
    else this.#waiting(book).stored();
    this.#changed();
  }

  versionName(document: DocumentId): string {
    return this.#names.get(document)?.value ?? "";
  }

  nameVersion(book: BookId, document: DocumentId, name: string): void {
    let one = this.#names.get(document);
    if (!one) {
      one = new Held<string>(
        this.app,
        this.#at({ book, document, rail: "versions" }),
        (name) => (name.trim() ? ["给这一版起的名字", name] : undefined),
      );
      this.#names.set(document, one);
    }
    one.set(name || undefined);
    this.#changed();
  }

  /** 存成版了：名字还是交的那个就清掉，途中又改过的留着。 */
  versionNamed(document: DocumentId, name: string): void {
    if (this.versionName(document).trim() !== name) return;
    this.#names.get(document)?.stored();
    this.#changed();
  }

  typedScores(document: DocumentId): TypedScores {
    return this.#scores.get(document)?.value ?? {};
  }

  /** 编辑在“定几分”里打的字。清空了就是不填了。 */
  typeScore(
    book: BookId,
    document: DocumentId,
    { key, name }: { key: string; name: string },
    text: string,
  ): void {
    let one = this.#scores.get(document);
    if (!one) {
      one = new Held<TypedScores>(
        this.app,
        this.#at({ book, document }),
        (all) => [
          `报告里“${Object.values(all)
            .map(({ name }) => name)
            .join("”“")}”填的分`,
          all,
        ],
      );
      this.#scores.set(document, one);
    }
    const { [key]: _, ...rest } = this.typedScores(document);
    const all = text ? { ...rest, [key]: { name, text } } : rest;
    one.set(Object.keys(all).length > 0 ? all : undefined);
    this.#changed();
  }

  /** 分定下了：框里还是交的那个就清掉，途中又改过的留着。 */
  scored(document: DocumentId, key: string, text: string): void {
    const { [key]: typed, ...rest } = this.typedScores(document);
    if (typed?.text !== text) return;
    const one = this.#scores.get(document)!;
    if (Object.keys(rest).length > 0) one.set(rest);
    else one.stored();
    this.#changed();
  }

  messages(document: DocumentId): readonly Message[] {
    return this.#messages.get(document) ?? [];
  }

  say(document: DocumentId, message: Message): void {
    this.#messages.set(document, [...this.messages(document), message]);
    this.#changed();
  }

  answered(message: Message): boolean {
    return this.#answered.has(message);
  }

  /** 这句追问答过了。已经答过的返回假：连点两下只算一次。 */
  answer(message: Message): boolean {
    if (this.#answered.has(message)) return false;
    this.#answered.add(message);
    this.#changed();
    return true;
  }

  busy(document: DocumentId): boolean {
    return this.#busy.has(document);
  }

  /** 占住这一篇。已经占着返回假。 */
  take(document: DocumentId): boolean {
    if (this.#busy.has(document)) return false;
    this.#busy.add(document);
    this.#changed();
    return true;
  }

  free(document: DocumentId): void {
    this.#busy.delete(document);
    this.#changed();
  }

  #changed(): void {
    this.tick.set(this.tick.value + 1);
  }
}

const desks = new WeakMap<App, Desk>();

export function deskOf(app: App): Desk {
  let one = desks.get(app);
  if (!one) desks.set(app, (one = new Desk(app)));
  return one;
}
