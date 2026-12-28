// 一本书的文档页手里的东西，放在页面之外：开着哪一篇、没发出去的话、和 AI 说过的、手改的字。
// 切页、换书、这一页被放掉再装，都还在。

import type { BookId } from "../../generated/BookId";
import type { Channel } from "../../generated/Channel";
import type { DocumentId } from "../../generated/DocumentId";
import type { DocumentKind } from "../../generated/DocumentKind";
import type { TaskId } from "../../generated/TaskId";
import type { App } from "../../shell/app";
import { Store } from "../../shell/store";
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

/** 追问里能点的一样。按钮上的字由画的时候照清单现写，写着的是哪一版，做的就是哪一版。 */
export type Choice =
  | { do: "revise"; document: DocumentId }
  /** 把框换成“另写一篇”。 */
  | { do: "write" }
  /** 只是打开旧版看。 */
  | { do: "open"; document: DocumentId; version: number };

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
  readonly #typed = new Map<DocumentId, string>();
  /** 框里要做的是另写一篇。没有的就是改开着的这一篇。 */
  readonly #drafts = new Map<DocumentId, Wanted>();
  /** “新建”里填好了、没有开始写的，各书各记。不放进哪一篇的框里：那里可能有别的话，也可能没有框。 */
  readonly #unstarted = new Map<BookId, readonly Written[]>();
  readonly #messages = new Map<DocumentId, Message[]>();
  /** 正在发的那几篇。连点、连着说两句，第二下不收。 */
  readonly #busy = new Set<DocumentId>();
  readonly #current = new Map<BookId, DocumentId>();
  /** 要看的那一篇不在了，顶上来摆着的那一篇。 */
  readonly #stead = new Map<BookId, DocumentId>();
  /** 点过了的追问。 */
  readonly #answered = new WeakSet<Message>();

  constructor(app: App) {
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
    return this.#typed.get(document) ?? "";
  }

  type(document: DocumentId, text: string): void {
    this.#typed.set(document, text);
    this.#changed();
  }

  draft(document: DocumentId): Wanted | undefined {
    return this.#drafts.get(document);
  }

  /** 框旁边改成写这样一篇；空着是改回开着的这一篇。 */
  aim(document: DocumentId, draft?: Wanted): void {
    if (draft) this.#drafts.set(document, draft);
    else this.#drafts.delete(document);
    this.#changed();
  }

  /** 没开始成的放回框里，不用重打、重选。编辑已经又写了别的，就不去动它。 */
  back(document: DocumentId, text: string, draft?: Wanted): void {
    if (this.typed(document) || this.draft(document)) return;
    this.#typed.set(document, text);
    this.aim(document, draft);
  }

  unstarted(book: BookId): readonly Written[] {
    return this.#unstarted.get(book) ?? [];
  }

  /** “新建”没有开始成，或者填到一半离开了这一页：照填的留着。 */
  leave(book: BookId, written: Written): void {
    this.#unstarted.set(book, [...this.unstarted(book), written]);
    this.#changed();
  }

  /** 留着的头一份，拿去重新摆出来。 */
  resume(book: BookId): Written | undefined {
    const [first, ...rest] = this.unstarted(book);
    if (!first) return undefined;
    this.#unstarted.set(book, rest);
    this.#changed();
    return first;
  }

  /** 只清掉真正发出去的字：框里后来又打了别的，留着。 */
  sent(document: DocumentId, text: string): void {
    if (this.typed(document).trim() === text) this.type(document, "");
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
